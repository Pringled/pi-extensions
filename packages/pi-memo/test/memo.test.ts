import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall, startPi, until } from "../../../test/harness.mts";
import { memoryDir } from "../extensions/memo.ts";

const extensions = ["packages/pi-memo/extensions/memo.ts"];

test("after a turn, the check saves what it finds, and Pi sees it in the index from the next prompt on", async () => {
	const seen: string[] = [];
	const look = (reply: ReturnType<typeof fauxAssistantMessage>) => (context: any) => (seen.push(JSON.stringify(context)), reply);
	const memory = { name: "tabs.md", title: "Tabs", hook: "Indent with tabs, the team switched", content: "Indent with tabs. Why: the team switched." };
	const pi = await startPi({ extensions, replies: [] });
	pi.faux.setResponses([
		look(fauxAssistantMessage("Sure, tabs from now on.")),
		look(fauxAssistantMessage(JSON.stringify({ memories: [memory] }))),
		look(fauxAssistantMessage("Done.")),
		look(fauxAssistantMessage('{"memories": []}')),
	]);
	await pi.session.prompt("always indent with tabs");
	assert.match(seen[0], /MEMORY\.md:\\n\(empty\)/);
	// The check sees only the user's message, the turn's last reply and the index, not the session
	assert.match(seen[1], /User's message:\\nalways indent with tabs\\n\\nErrors during the turn:\\n\(none\)\\n\\nAgent's reply at the end of the turn:\\nSure, tabs from now on\./);
	// In the TUI the check runs after Pi goes idle, so the memory lands a moment later
	await until(() => existsSync(join(memoryDir(pi.cwd), "MEMORY.md")));
	await pi.session.prompt("write a function");
	assert.match(seen[2], /MEMORY\.md:\\n- Indent with tabs, the team switched \(tabs\.md\)/);
	assert.equal(readFileSync(join(memoryDir(pi.cwd), "tabs.md"), "utf8"), "Indent with tabs. Why: the team switched.\n");
	await pi.dispose();
});

test("each project keeps its own memory, shared by the folders and worktrees of its git repository", async () => {
	const pi = await startPi({ extensions });
	const repo = join(pi.cwd, "repo");
	mkdirSync(join(repo, "src"), { recursive: true });
	execFileSync("git", ["init", "-q"], { cwd: repo });
	execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init"], { cwd: repo });
	execFileSync("git", ["worktree", "add", "-q", join(pi.cwd, "worktree")], { cwd: repo });
	assert.equal(memoryDir(join(repo, "src")), memoryDir(repo));
	assert.equal(memoryDir(join(pi.cwd, "worktree")), memoryDir(repo));
	assert.notEqual(memoryDir(repo), memoryDir(pi.cwd));
	await pi.dispose();
});

test("a long index shows Pi only its newest lines", async () => {
	const seen: string[] = [];
	const pi = await startPi({ extensions });
	mkdirSync(memoryDir(pi.cwd), { recursive: true });
	writeFileSync(join(memoryDir(pi.cwd), "MEMORY.md"), Array.from({ length: 205 }, (_, i) => `- rule ${i} (rule-${i}.md)`).join("\n"));
	pi.faux.setResponses([(context: any) => (seen.push(JSON.stringify(context)), fauxAssistantMessage("Done.")), fauxAssistantMessage('{"memories": []}')]);
	await pi.session.prompt("hi");
	assert.match(seen[0], /\(5 older lines in MEMORY\.md\)\\n- rule 5 \(/);
	assert.doesNotMatch(seen[0], /rule 4 \(/);
	await pi.dispose();
});

test("a memory Pi writes itself when asked to remember gets the same note, without its frontmatter", async () => {
	const pi = await startPi({ extensions });
	const file = join(memoryDir(pi.cwd), "python-runner.md");
	mkdirSync(memoryDir(pi.cwd), { recursive: true });
	pi.faux.setResponses([
		fauxAssistantMessage(fauxToolCall("write", { path: file, content: "---\nname: python-runner\n---\nRun Python through uv run, never bare python. The dependencies live in uv's environment." })),
		fauxAssistantMessage(fauxToolCall("write", { path: join(pi.cwd, "notes.md"), content: "Not a memory." })),
		fauxAssistantMessage("Noted."),
		fauxAssistantMessage('{"memories": []}'),
	]);
	await pi.session.prompt("remember to run Python with uv run");
	assert.deepEqual(pi.ui.notes.map((note) => note.message), ["Remembered: Run Python through uv run, never bare python."]);
	await pi.dispose();
});
