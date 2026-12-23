import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const git = async (cwd: string, ...args: string[]) => (await promisify(execFile)("git", args, { cwd, maxBuffer: 64 * 1024 * 1024 })).stdout.trim();

// One at a time, since git locks its index while it reads the uncommitted changes
let queue: Promise<unknown> = Promise.resolve();

/** A copy of the repo for one step, with your uncommitted changes to tracked files but without files git doesn't track. */
export function openWorktree(cwd: string) {
	const opened = queue.then(async () => {
		const folder = await git(cwd, "rev-parse", "--show-prefix");
		const head = await git(cwd, "rev-parse", "HEAD");
		// A commit with the uncommitted changes, which leaves your files and stashes alone
		const stash = await git(cwd, "stash", "create");
		const base = stash ? await git(cwd, "commit-tree", `${stash}^{tree}`, "-p", head, "-m", "Uncommitted changes") : head;
		const root = await realpath(await mkdtemp(join(tmpdir(), "pi-agent-")));
		await git(cwd, "worktree", "add", "--detach", root, base);
		// The folder you're in may only have files that git doesn't track
		await mkdir(join(root, folder), { recursive: true });
		return {
			cwd: join(root, folder),
			/** Saves what changed as a branch and removes the copy. Says what was saved, or where the copy still is. */
			async close(branch: string): Promise<string> {
				try {
					await git(root, "add", "-A");
					if (await git(root, "status", "--porcelain")) await git(root, "-c", "commit.gpgsign=false", "commit", "--no-verify", "-m", `Changes by ${branch}`);
					const changes = await git(root, "diff", "--stat", base, "HEAD");
					if (changes) await git(root, "branch", branch, "HEAD");
					await git(cwd, "worktree", "remove", "--force", root);
					return changes ? `Its changes are on the branch ${branch}:\n\n${changes}` : "It didn't change any files.";
				} catch (error) {
					return `Its changes couldn't be saved to a branch, so they're still in ${root}: ${(error as Error).message.trim()}`;
				}
			},
		};
	});
	queue = opened.catch(() => {});
	return opened;
}
