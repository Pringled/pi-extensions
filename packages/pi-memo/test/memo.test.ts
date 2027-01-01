import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall, plain, startPi, theme, until } from "../../../test/harness.mts";
import { memoryDir } from "../extensions/memo.ts";

const extensions = ["packages/pi-memo/extensions/memo.ts"];

test("after a turn, the check saves what it finds, and Pi sees it in the index once the session compacts, so the prompt cache holds until then", async () => {
	const seen: string[] = [];
	const look = (reply: ReturnType<typeof fauxAssistantMessage>) => (context: any) => (seen.push(JSON.stringify(context)), reply);
	const memory = { name: "tabs.md", title: "Tabs", hook: "Indent with tabs, the team switched", content: "Indent with tabs. Why: the team switched." };
	// Keeping almost nothing recent lets this short session compact
	const pi = await startPi({ extensions, replies: [], settings: { compaction: { keepRecentTokens: 1 } } });
	pi.faux.setResponses([
		look(fauxAssistantMessage("Sure, tabs from now on.")),
		look(fauxAssistantMessage(JSON.stringify({ memories: [memory] }))),
		look(fauxAssistantMessage("Done.")),
		look(fauxAssistantMessage('{"memories": []}')),
		look(fauxAssistantMessage("Summary of the work so far.")),
		look(fauxAssistantMessage("Summary of the turn.")),
		look(fauxAssistantMessage("Done again.")),
		look(fauxAssistantMessage('{"memories": []}')),
	]);
	await pi.session.prompt("always indent with tabs");
	assert.match(seen[0], /MEMORY\.md:\\n\(empty\)/);
	// The check sees only the user's message, the turn's last reply and the index, not the session
	assert.match(seen[1], /User's message:\\nalways indent with tabs\\n\\nErrors during the turn:\\n\(none\)\\n\\nAgent's reply at the end of the turn:\\nSure, tabs from now on\./);
	// In the TUI the check runs after Pi goes idle, so the memory lands a moment later
	await until(() => existsSync(join(memoryDir(pi.cwd), "MEMORY.md")));
	await pi.session.prompt("write a function");
	// The system prompt Pi sends hasn't changed, so the provider can reuse its cache of the whole conversation
	const system = (i: number) => JSON.parse(seen[i]).messages.filter((m: any) => m.role === "system");
	assert.equal(system(2).length, 1);
	assert.match(system(2)[0].sections.memory, /MEMORY\.md:\n\(empty\)/);
	// Compaction starts the cache over anyway, so the index is read again
	await pi.session.compact();
	await pi.session.prompt("write another function");
	assert.match(system(6).at(-1).sections.memory, /MEMORY\.md:\n- Indent with tabs, the team switched \(tabs\.md\)/);
	assert.equal(readFileSync(join(memoryDir(pi.cwd), "tabs.md"), "utf8"), "Indent with tabs. Why: the team switched.\n");
	await pi.dispose();
});

test("a compaction in the middle of a run keeps the index, so the next run doesn't miss the cache again", async () => {
	const seen: any[] = [];
	const main = [fauxAssistantMessage("Sure, tabs from now on."), fauxAssistantMessage([fauxToolCall("read", { path: "big.txt" })]), fauxAssistantMessage("Read it."), fauxAssistantMessage("Done.")];
	const memory = { name: "tabs", title: "Tabs", hook: "Indent with tabs", content: "Indent with tabs." };
	const reply = (context: any) => {
		const text = JSON.stringify(context);
		if (text.includes("User's message:")) return fauxAssistantMessage(JSON.stringify({ memories: text.includes("always indent") ? [memory] : [] }));
		if (!context.messages.some((m: any) => m.sections)) return fauxAssistantMessage("Summary.");
		seen.push(context.messages.filter((m: any) => m.sections));
		return main.shift()!;
	};
	// Pi compacts once the context passes about 8k tokens, which only reading the big file does
	const pi = await startPi({ extensions, settings: { compaction: { keepRecentTokens: 1, reserveTokens: 120_000 } } });
	pi.faux.setResponses(Array(20).fill(reply));
	writeFileSync(join(pi.cwd, "big.txt"), "word word word word word word word word word word\n".repeat(800));
	await pi.session.prompt("always indent with tabs");
	await until(() => existsSync(join(memoryDir(pi.cwd), "tabs.md")));
	await pi.session.prompt("read big.txt");
	await pi.session.prompt("thanks");
	// The run after the compaction sends the same system prompt, without the memory saved since
	assert.equal(seen.length, 4);
	assert.equal(seen[3].length, 1);
	assert.match(seen[3][0].sections.memory, /MEMORY\.md:\n\(empty\)/);
	await pi.dispose();
});

test("the check sees the memories in full, so it can merge one into another and drop the one it replaces", async () => {
	const seen: string[] = [];
	const pi = await startPi({ extensions });
	const dir = memoryDir(pi.cwd);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "MEMORY.md"), "- Log in with katee-login (katee.md)\n- Kubectl needs the Katee account (kubectl.md)\n");
	writeFileSync(join(dir, "katee.md"), "Run katee-login first.\n");
	writeFileSync(join(dir, "kubectl.md"), "Kubectl only works as the Katee account.\n");
	const merged = { name: "katee", title: "Katee login", hook: "Kubectl needs katee-login; refresh vault first", content: "Run katee-login first; kubectl only works as the Katee account. Refresh vault when it fails." };
	pi.faux.setResponses([fauxAssistantMessage("Done."), (context: any) => (seen.push(JSON.stringify(context)), fauxAssistantMessage(JSON.stringify({ memories: [merged], forget: ["kubectl", "katee", "MEMORY"] })))]);
	await pi.session.prompt("katee-login fails with a vault 403");
	await until(() => !existsSync(join(dir, "kubectl.md")));
	assert.match(seen[0], /Memories:\\n- Log in with katee-login \(katee\.md\)\\n  Run katee-login first\./);
	assert.equal(readFileSync(join(dir, "MEMORY.md"), "utf8"), "- Kubectl needs katee-login; refresh vault first (katee.md)\n");
	assert.equal(readFileSync(join(dir, "katee.md"), "utf8"), `${merged.content}\n`);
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

test("a heads-up note isn't checked for memories, since the user didn't say it", async () => {
	let requests = 0;
	const pi = await startPi({ extensions });
	pi.faux.setResponses([() => (requests++, fauxAssistantMessage("Good catch.")), () => (requests++, fauxAssistantMessage('{"memories": []}'))]);
	await pi.session.prompt("✦ heads-up: The tests were never run.");
	assert.equal(requests, 1);
	await pi.dispose();
});

test("shutdown waits for an older memory check even after a newer one finishes", async () => {
	let finish!: (reply: ReturnType<typeof fauxAssistantMessage>) => void;
	let started = false;
	const pi = await startPi({ extensions, replies: [
		fauxAssistantMessage("First."),
		() => { started = true; return new Promise((resolve) => { finish = resolve; }); },
		fauxAssistantMessage("Second."),
		fauxAssistantMessage('{"memories": [{"name": "second", "hook": "Second rule", "content": "Second rule."}]}'),
	] });
	await pi.session.prompt("first");
	await until(() => started);
	await pi.session.prompt("second");
	await until(() => existsSync(join(memoryDir(pi.cwd), "second.md")));
	let stopped = false;
	const shutdown = pi.runner.emit({ type: "session_shutdown", reason: "quit" }).then(() => { stopped = true; });
	await new Promise<void>((resolve) => setImmediate(resolve));
	const stoppedEarly = stopped;
	finish(fauxAssistantMessage('{"memories": [{"name": "first", "hook": "First rule", "content": "First rule."}]}'));
	await shutdown;
	assert.equal(stoppedEarly, false);
	assert.ok(existsSync(join(memoryDir(pi.cwd), "first.md")));
	await pi.dispose();
});

test("a delayed memory check doesn't add a notice to a new session", async (t) => {
	let finish!: (reply: ReturnType<typeof fauxAssistantMessage>) => void;
	let started = false;
	const pi = await startPi({ extensions, replies: [fauxAssistantMessage("Done."), () => {
		started = true;
		return new Promise((resolve) => { finish = resolve; });
	}] });
	t.after(() => pi.dispose());
	await pi.session.prompt("remember this");
	await until(() => started);
	pi.session.sessionManager.newSession();
	await pi.runner.emit({ type: "session_start", reason: "new" });
	finish(fauxAssistantMessage('{"memories": [{"name": "delayed", "hook": "A rule", "content": "A rule."}]}'));
	await until(() => existsSync(join(memoryDir(pi.cwd), "delayed.md")));
	assert.ok(!pi.session.sessionManager.getBranch().some((entry: any) => entry.customType === "remembered"));
});

test("waiting for another session's memory lock doesn't block the event loop", async (t) => {
	let finish!: (reply: ReturnType<typeof fauxAssistantMessage>) => void;
	let started = false;
	const pi = await startPi({ extensions, replies: [fauxAssistantMessage("Done."), () => {
		started = true;
		return new Promise((resolve) => { finish = resolve; });
	}] });
	t.after(() => pi.dispose());
	await pi.session.prompt("remember this");
	await until(() => started);
	const dir = memoryDir(pi.cwd);
	const lock = join(dir, ".lock");
	mkdirSync(lock, { recursive: true });
	const released = new Promise<boolean>((resolve) => setTimeout(() => {
		const alreadySaved = existsSync(join(dir, "rule.md"));
		rmSync(lock, { recursive: true, force: true });
		resolve(alreadySaved);
	}, 20));
	finish(fauxAssistantMessage('{"memories": [{"name": "rule", "hook": "A rule", "content": "A rule."}]}'));
	assert.equal(await released, false);
	await until(() => existsSync(join(dir, "rule.md")));
	assert.equal(readFileSync(join(dir, "MEMORY.md"), "utf8"), "- A rule (rule.md)\n");
});

test("memories aren't changed when the index can't be locked", async (t) => {
	let finish!: (reply: ReturnType<typeof fauxAssistantMessage>) => void;
	let started = false;
	const pi = await startPi({ extensions, replies: [fauxAssistantMessage("Done."), () => {
		started = true;
		return new Promise((resolve) => { finish = resolve; });
	}] });
	const dir = memoryDir(pi.cwd);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, ".lock"), "not a directory");
	writeFileSync(join(dir, "MEMORY.md"), "- An old rule (old.md)\n");
	writeFileSync(join(dir, "old.md"), "Old rule.\n");
	await pi.session.prompt("remember this");
	await until(() => started);
	let now = Date.now();
	t.mock.method(Date, "now", () => (now += 10_000));
	finish(fauxAssistantMessage('{"memories": [{"name": "rule", "hook": "A rule", "content": "A rule."}], "forget": ["old"]}'));
	await pi.runner.emit({ type: "session_shutdown", reason: "quit" });
	assert.equal(existsSync(join(dir, "rule.md")), false);
	assert.equal(readFileSync(join(dir, "old.md"), "utf8"), "Old rule.\n");
	assert.equal(readFileSync(join(dir, "MEMORY.md"), "utf8"), "- An old rule (old.md)\n");
	await pi.dispose();
});

test("a memory saved while Pi works on your next message shows under that reply", async () => {
	let answer = (_: any) => {};
	const pi = await startPi({ extensions });
	const check = new Promise<any>((resolve) => (answer = resolve));
	pi.faux.setResponses([
		fauxAssistantMessage("Sure."),
		() => check,
		async () => {
			answer(fauxAssistantMessage('{"memories": [{"name": "short", "title": "Short replies", "hook": "one sentence", "type": "feedback", "content": "Reply in one sentence."}]}'));
			await new Promise((resolve) => setTimeout(resolve, 200));
			return fauxAssistantMessage("Next done.");
		},
		fauxAssistantMessage('{"memories": []}'),
	]);
	await pi.session.prompt("always reply in one sentence");
	await pi.session.prompt("next");
	const branch: any[] = pi.session.sessionManager.getBranch();
	const place = branch.findIndex((entry) => entry.customType === "remembered");
	assert.ok(place > branch.findIndex((entry) => JSON.stringify(entry).includes("Next done.")));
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
	const entries: any[] = pi.session.sessionManager.getBranch().filter((entry: any) => entry.customType === "remembered");
	const row = pi.session.extensionRunner.getEntryRenderer("remembered")!(entries[0], { expanded: false } as any, theme)!;
	assert.deepEqual([entries.length, plain(row.render(80))], [1, ["  Remembered  Run Python through uv run, never bare python."]]);
	await pi.dispose();
});
