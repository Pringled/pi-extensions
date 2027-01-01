import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

// Without the repo's hooks, since one that fails would keep the work from being saved
const gitWith = async (env: Record<string, string>, cwd: string, ...args: string[]) =>
	(await promisify(execFile)("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd, env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024 })).stdout.trim();
const git = (cwd: string, ...args: string[]) => gitWith({}, cwd, ...args);

const UNCOMMITTED = "Uncommitted changes";

// One at a time, since git locks its index while it reads the uncommitted changes
let queue: Promise<unknown> = Promise.resolve();

/** What's needed to open a copy again where it was, since the agents' sessions belong to its folder */
export const CHANGES_ON = "Its changes are on the branch";

export interface SavedCopy {
	root: string;
	base: string;
	/** Where its changes are saved, which only exists once there are any */
	branch: string;
}

/** A copy of the repo, with your uncommitted changes and new files but without the ones git ignores, or one from before opened again. */
export function openWorktree(cwd: string, saved?: SavedCopy) {
	const opened = queue.then(async () => {
		const folder = await git(cwd, "rev-parse", "--show-prefix");
		let { root, base } = saved ?? { root: "", base: "" };
		if (!saved) {
			const head = await git(cwd, "rev-parse", "HEAD");
			root = await realpath(await mkdtemp(join(tmpdir(), "pi-agent-")));
			// A commit with the uncommitted changes, made with a copy of git's index so that what you've staged stays as it is
			const index = { GIT_INDEX_FILE: `${root}.index` };
			await copyFile(resolve(cwd, await git(cwd, "rev-parse", "--git-path", "index")), index.GIT_INDEX_FILE);
			await gitWith(index, cwd, "add", "-A");
			const tree = await gitWith(index, cwd, "write-tree");
			await rm(index.GIT_INDEX_FILE);
			base = tree === (await git(cwd, "rev-parse", "HEAD^{tree}")) ? head : await git(cwd, "commit-tree", tree, "-p", head, "-m", UNCOMMITTED);
			await git(cwd, "worktree", "add", "--detach", root, base);
		} else if (!existsSync(root)) {
			// A copy that couldn't be saved is still there, and otherwise it starts from its branch
			const from = await git(cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${saved.branch}`).catch(() => base);
			await git(cwd, "worktree", "add", "--detach", root, from);
		}
		// The folder you're in may only have files that git ignores
		await mkdir(join(root, folder), { recursive: true });
		return {
			cwd: join(root, folder),
			/** Saves what changed as a branch and removes the copy. Says what was saved, or where the copy still is. */
			async close(branch: string): Promise<{ text: string; saved: SavedCopy }> {
				let text: string;
				try {
					await git(root, "add", "-A");
					if (await git(root, "status", "--porcelain")) await git(root, "-c", "commit.gpgsign=false", "commit", "-m", `Changes by ${branch}`);
					const changes = await git(root, "diff", "--stat", base, "HEAD");
					if (changes) {
						// Git doesn't move a branch that you've checked out meanwhile
						await git(root, "branch", "-f", branch, "HEAD").catch(async () => {
							branch += `-${await git(root, "rev-parse", "--short", "HEAD")}`;
							await git(root, "branch", "-f", branch, "HEAD");
						});
					}
					await git(cwd, "worktree", "remove", "--force", root);
					text = changes ? `${CHANGES_ON} ${branch}:\n\n${changes}` : "It didn't change any files.";
					// Git refuses to merge a branch that has your uncommitted changes while you still have them
					if (changes && (await git(cwd, "log", "-1", "--format=%s", base)) === UNCOMMITTED) text += `\n\nThe branch starts with the changes you hadn't committed. To get only the agent's: git cherry-pick ${base.slice(0, 10)}..${branch}`;
				} catch (error) {
					text = `Its changes couldn't be saved to a branch, so they're still in ${root}: ${(error as Error).message.trim()}`;
				}
				return { text, saved: { root, base, branch } };
			},
		};
	}).catch((error: Error) => {
		throw new Error(`git couldn't make a copy of the repo: ${error.message.trim()}`);
	});
	queue = opened.catch(() => {});
	return opened;
}
