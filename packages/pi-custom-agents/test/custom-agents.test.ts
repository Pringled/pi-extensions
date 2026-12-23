import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, plain, startPi, theme, until } from "../../../test/harness.mts";
import { parseSteps, runSteps } from "../extensions/steps.ts";

const extensions = ["packages/pi-custom-agents/extensions/custom-agents.ts"];

// Agents run the Pi that's running, which in tests is this stand-in: it reads a file, then answers with its arguments and prompt
const fake = join(getAgentDir(), "fake-pi.mjs");
writeFileSync(
	fake,
	`import { writeFileSync } from "node:fs";
let prompt = "";
for await (const chunk of process.stdin) prompt += chunk;
const say = (event) => console.log(JSON.stringify(event));
if (prompt.includes("Break.")) process.exit(1);
const file = /^Write (.+)\\.$/m.exec(prompt);
if (file) writeFileSync(file[1], "new");
const text = /^Say ([^]+?)\\.$/m.exec(prompt)?.[1] ?? JSON.stringify([...process.argv.slice(2), prompt]);
say({ type: "tool_execution_start", toolName: "read", args: { path: "src/auth.ts" } });
setTimeout(() => say({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text }] } }), 400);
`,
);
process.argv[1] = fake;
mkdirSync(join(getAgentDir(), "agents"), { recursive: true });
writeFileSync(join(getAgentDir(), "agents", "explore.md"), "---\ncontext: fork\n---\nTry the other approach.\n");
writeFileSync(join(getAgentDir(), "agents", "review.md"), "---\ndescription: Reviews the branch\nmodel: openai/gpt-5\n---\nReview $ARGUMENTS for bugs.\n");

for (const [line, label, prompt, model] of [
	["/agent review the auth code", "agent review the auth code", "Review the auth code for bugs.", "openai/gpt-5"],
	["/agent  fix   the tests", 'agent "fix the tests"', "fix   the tests", "faux/faux-1"],
	["/agent --model sonnet:high review the auth code", "agent review the auth code", "Review the auth code for bugs.", "sonnet:high"],
]) {
	test(`${line} runs in the background and its report comes back`, async () => {
		const seen: string[] = [];
		const pi = await startPi({ extensions, replies: [(context: any) => (seen.push(JSON.stringify(context.messages.at(-1).content)), fauxAssistantMessage("I agree."))] });
		await pi.command(line);
		assert.match(pi.ui.widget("subagents")![0], new RegExp(`^▸ ${label} · 0:0\\d$`));
		const message: any = await until(() => pi.session.messages.find((m: any) => m.customType === "subagent"));
		const args = JSON.parse(message.content.split("\n\n")[1]);
		assert.equal(args[args.indexOf("--mode") + 1], "json");
		assert.equal(args.at(-1), prompt);
		assert.equal(args[args.indexOf("--model") + 1], model);
		const id = args[args.indexOf("--session-id") + 1];
		assert.match(message.content, new RegExp(`^${label} finished\\. Check its report[^\\n]*:[\\s\\S]*pi --session ${id}\\)$`));
		// Pi was idle, and answers the report without a new prompt
		await until(() => seen.length && !pi.session.isStreaming);
		assert.match(seen[0], /finished\. Check its report/);
		const shown = (expanded: boolean) => plain(pi.runner.getMessageRenderer("subagent")!(message, { expanded } as any, theme)!.render(100));
		assert.match(shown(false)[0], new RegExp(`^● ${label} · done in 0:0\\d$`));
		// The command that opens its session only shows with ctrl+o
		assert.ok(!shown(false).join("\n").includes("pi --session"));
		assert.equal(shown(true).at(-1), `    pi --session ${id}`);
		assert.deepEqual(pi.ui.widget("subagents"), []);
		await pi.dispose();
	});
}

for (const [line, label] of [["/agent explore", "agent explore"], ["/agent --fork try it", 'agent "try it"']]) {
	test(`${line} starts from a copy of this conversation, which has to be saved`, async () => {
		const pi = await startPi({ extensions });
		await pi.command(line);
		assert.deepEqual(pi.ui.notes.at(-1), { message: `${label} starts from this conversation, which isn't saved`, type: "warning" });
		(pi.session.sessionManager as any).getSessionFile = () => "/saved/session.jsonl";
		await pi.command(line);
		const message: any = await until(() => pi.session.messages.find((m: any) => m.customType === "subagent"));
		const args = JSON.parse(message.details.text);
		assert.equal(args[args.indexOf("--fork") + 1], "/saved/session.jsonl");
		await pi.dispose();
	});
}

test("an agent file with broken frontmatter says what's wrong without breaking the other agents", async () => {
	writeFileSync(join(getAgentDir(), "agents", "broken.md"), "---\ndescription: Shrink it: fast\n---\nShrink it.\n");
	const pi = await startPi({ extensions });
	const completions = await pi.runner.getCommand("agent")!.getArgumentCompletions!("");
	assert.deepEqual(completions!.map((item) => item.value).sort(), ["broken", "explore", "review"]);
	await pi.command("/agent broken");
	assert.match(pi.ui.notes.at(-1)!.message, /^broken\.md can't be read: /);
	assert.equal(pi.ui.notes.at(-1)!.type, "error");
	assert.deepEqual(pi.ui.widget("subagents"), []);
	await pi.dispose();
});

test("clicking an agent's line shows what it's doing, and clicking its title closes it again; several agents share a line that unfolds", async () => {
	const pi = await startPi({ extensions });
	await pi.command("/agent review");
	await pi.command("/agent fix the tests");
	const click = (component: any, y: number) => component.handleMouse({ type: "click", button: "left", x: 0, y });
	await until(() => pi.ui.widget("subagents")!.length);
	assert.match(pi.ui.widget("subagents")!.join("\n"), /^▸ 2 agents · 0:0\d · agent review$/);
	click(pi.ui.widgets.get("subagents"), 0);
	assert.match(pi.ui.widget("subagents")!.join("\n"), /^▾ 2 agents · 0:0\d\n {2}agent review · 0:0\d\n {2}agent "fix the tests" · 0:0\d$/);
	click(pi.ui.widgets.get("subagents"), 1);
	const view = await until(() => pi.ui.open && plain(pi.ui.open.component.render(60)));
	assert.match(view[1], /^ ● agent review +running · 0:0\d$/);
	await until(() => plain(pi.ui.open!.component.render(60)).includes("   read src/auth.ts"));
	click(pi.ui.open!.component, 1);
	assert.equal(pi.ui.open, undefined);
	await until(() => pi.session.messages.find((m: any) => m.customType === "subagent"));
	await pi.dispose();
});

test("Pi only gets the agent tool in runs a command or prompt template started", async () => {
	const offered: boolean[] = [];
	const reply = () => {
		offered.push(pi.session.getActiveToolNames().includes("agent"));
		return fauxAssistantMessage("ok");
	};
	const pi = await startPi({ extensions, replies: [reply, reply, reply, reply] });
	await pi.session.prompt("hello");
	await pi.session.prompt("/review the branch");
	await pi.session.prompt("hello again");
	await pi.session.prompt("run the workflow", { source: "extension" });
	assert.deepEqual(offered, [false, true, false, true]);
	await pi.dispose();
});

test("a template keeps the agent tool when Pi retries after an error", async () => {
	const offered: boolean[] = [];
	const reply = (...message: Parameters<typeof fauxAssistantMessage>) => () => {
		offered.push(pi.session.getActiveToolNames().includes("agent"));
		return fauxAssistantMessage(...message);
	};
	const pi = await startPi({
		extensions,
		settings: { retry: { enabled: true, maxRetries: 2, baseDelayMs: 1 } },
		replies: [reply("", { stopReason: "error", errorMessage: "overloaded_error" }), reply("ok"), reply("ok")],
	});
	await pi.session.prompt("/review the branch");
	await pi.session.prompt("hello");
	assert.deepEqual(offered, [true, true, false]);
	await pi.dispose();
});

const agent = (name: string, text: string) => {
	writeFileSync(join(getAgentDir(), "agents", `${name}.md`), text);
};
const run = async (line: string) => {
	const pi = await startPi({ extensions });
	const lines = new Set<string>();
	await pi.command(line);
	const message: any = await until(() => {
		for (const shown of pi.ui.widget("subagents") ?? []) lines.add(shown.replace(/ · \d:\d\d$/, ""));
		return pi.session.messages.find((m: any) => m.customType === "subagent");
	});
	const rows = plain(pi.runner.getMessageRenderer("subagent")!(message, { expanded: true } as any, theme)!.render(200));
	await pi.dispose();
	return { lines: [...lines], message, rows };
};

test("an agent's steps run in order or side by side, get the reports before them, and can continue from a step's session", async () => {
	agent("design", "---\nmodel: openai/other\n---\nCheck the design.\n");
	agent(
		"suite",
		`---
model: openai/gpt-5
steps:
  - read
  - parallel:
      - { name: bugs, context: read }
      - design
  - { name: verify, model: openai/big }
---
Never edit files.

# read
Read $ARGUMENTS.

# bugs
Look for bugs.

# verify
Check it:
\`\`\`\`md
\`\`\`sh
# not a section
\`\`\`
# nor this
\`\`\`\`
`,
	);
	const { lines, message, rows } = await run("/agent suite the $& diff");
	assert.deepEqual(lines, ["▸ agent suite the $& diff · read", "▸ agent suite the $& diff · bugs, design", "▸ agent suite the $& diff · verify"]);

	const { sessions, text } = message.details;
	assert.deepEqual(sessions.map((s: any) => s.name), ["read", "bugs", "design", "verify"]);
	assert.deepEqual(rows.slice(-4), sessions.map((s: any) => `    pi --session ${s.id} · ${s.name}`));

	// The last report holds the arguments of its own Pi, and in its prompt those of the steps before it
	const verify = JSON.parse(text);
	const option = (args: string[], name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
	const prompt: string = verify.at(-1);
	assert.ok(prompt.startsWith("Never edit files.\n\nCheck it:\n````md\n```sh\n# not a section\n```\n# nor this\n````\n\nthe $& diff\n\nReport from the read step:\n\n"));
	const [read, bugs, design] = prompt.split(/Report from the \w+ step:\n\n(?=\[)/).slice(1).map((report) => JSON.parse(report));
	assert.equal(option(verify, "--model"), "openai/big");
	assert.equal(option(read, "--model"), "openai/gpt-5");
	assert.equal(read.at(-1), "Never edit files.\n\nRead the $& diff.");
	// bugs carries on from read's session, which holds its report; design starts fresh, so it's given the report
	assert.equal(option(bugs, "--fork"), sessions[0].id);
	assert.equal(bugs.at(-1), "Never edit files.\n\nLook for bugs.\n\nthe $& diff");
	assert.equal(option(design, "--fork"), undefined);
	assert.equal(option(design, "--model"), "openai/other");
	assert.match(design.at(-1), /^Never edit files\.\n\nCheck the design\.\n\nthe \$& diff\n\nReport from the read step:/);
});

test("a step that fails ends the run, and the report says which one", async () => {
	agent("broken-step", "---\nsteps: [{ parallel: [fine, bad] }, never]\n---\n# fine\nWork.\n\n# bad\nBreak.\n\n# never\nNot reached.\n");
	const { message } = await run("/agent broken-step");
	assert.equal(message.details.failed, true);
	assert.match(message.details.text, /^\*\*fine\*\*\n\n\[[^]*\*\*bad\*\* \(failed\)\n\nThe agent failed \(exit 1\)/);
	assert.deepEqual(message.details.sessions.map((s: any) => s.name), ["fine", "bad"]);
});

/** Runs steps with stand-in agents that answer with answer(name), and keeps what each was started with */
const play = async (steps: unknown, answer: (name: string) => string) => {
	const started: { name: string; prompt: string; session?: { fork?: string; resume?: string } }[] = [];
	let running = 0;
	let most = 0;
	const result = await runSteps(parseSteps(steps, "", (name) => ({ prompt: `Do ${name}.` })), async (step, name, prompt, session) => {
		started.push({ name, prompt, session });
		most = Math.max(most, ++running);
		await new Promise((resolve) => setTimeout(resolve, 5));
		running--;
		return { id: `id-${name}`, text: answer(name), failed: answer(name) === "broke" };
	});
	return { started, most, result };
};

test("a step with each runs once per item of a list, a few at a time, and one that fails doesn't stop the rest", async () => {
	const list = "I found these:\n- `a.ts`\n- b.ts\n\n* c.ts: the $& one\n";
	const { started, most, result } = await play(["split", { name: "look", each: "split", max: 2 }, "merge"], (name) => (name === "split" ? list : name === "look 2/3" ? "broke" : `${name} ok`));
	assert.deepEqual(started.map((s) => s.name), ["split", "look 1/3", "look 2/3", "look 3/3", "merge"]);
	assert.equal(most, 2);
	assert.match(started[0].prompt, /^Do split\.\n\nAnother agent runs for each item you list\./);
	// Each gets its own item, and not the whole list
	assert.deepEqual(started.slice(1, 4).map((s) => s.prompt), ["a.ts", "b.ts", "c.ts: the $& one"].map((item) => `Do look.\n\n${item}`));
	assert.match(started[4].prompt, /Report from the look 1\/3 \(a\.ts\) step:\n\nlook 1\/3 ok\n\nReport from the look 2\/3 \(b\.ts\) step, which failed:/);
	assert.equal(result.failed, false);
	assert.equal(result.text, "merge ok\n\n1 of the 3 look agents failed.");
});

for (const [label, answer, ran, text, failed] of [
	["is empty", "Nothing here.\n\n**NONE**", ["split", "merge"], "merge", false],
	["is missing", "I looked at a.ts.", ["split"], "**look** (failed)\n\nIt didn't start: split didn't end with a list.", true],
	["is too long", "- x\n".repeat(51), ["split"], "**look** (failed)\n\nIt didn't start: split has 51 items, and 50 is the most.", true],
] as const) {
	test(`a step with each starts no agents when its list ${label}`, async () => {
		const { started, result } = await play(["split", { name: "look", each: "split" }, "merge"], (name) => (name === "split" ? answer : name));
		assert.deepEqual(started.map((s) => s.name), ran);
		assert.deepEqual([result.text, result.failed], [text, failed]);
	});
}

test("steps that discuss see what the others said each round, in their own session, and the next step gets their final views", async () => {
	const { started, result } = await play([{ discuss: ["pro", "con"], rounds: 2 }, "decide"], (name) => `${name} view`);
	assert.deepEqual(started.map((s) => s.name), ["pro 1/2", "con 1/2", "pro 2/2", "con 2/2", "decide"]);
	assert.match(started[0].prompt, /^Do pro\.\n\nYou're pro in a discussion of 2 rounds with con\./);
	assert.match(started[2].prompt, /^con said:\n\ncon 1\/2 view\n\nThis is the last round/);
	assert.deepEqual(started[2].session, { resume: "id-pro 1/2" });
	assert.equal(started[4].prompt, "Do decide.\n\nReport from the pro step:\n\npro 2/2 view\n\nReport from the con step:\n\ncon 2/2 view");
	assert.equal(result.text, "decide view");
});

test("tools limits what an agent can use, and settings that can't work are an error", async () => {
	agent("reader", "---\ntools: [read, bash]\n---\nRead.\n");
	agent("typo", "---\ntools: raed\n---\nRead.\n");
	const args = JSON.parse((await run("/agent reader")).message.details.text);
	assert.equal(args[args.indexOf("--tools") + 1], "read,bash");
	agent("thinker", "---\ntools: []\n---\nThink.\n");
	assert.ok(JSON.parse((await run("/agent thinker")).message.details.text).includes("--no-tools"));
	agent("talk", "---\nworktree: true\nsteps: [{ discuss: [a, b] }]\n---\n# a\nA.\n# b\nB.\n");
	const pi = await startPi({ extensions });
	await pi.command("/agent talk");
	assert.match(pi.ui.notes.at(-1)!.message, /worktree doesn't work with a discussion/);
	await pi.command("/agent typo");
	assert.deepEqual(pi.ui.notes.at(-1), { message: "agent typo can't start: there's no tool called raed", type: "error" });
	await pi.dispose();
});

/** Makes a folder into a repo, and returns git for it */
const initRepo = (cwd: string) => {
	const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
	git("init", "-q");
	git("config", "user.name", "t");
	git("config", "user.email", "t@example.com");
	return git;
};

test("a step with worktree changes a copy of the repo, including uncommitted changes, and leaves them on a branch", async () => {
	agent("try", "---\nsteps: [{ name: write, worktree: true, each: [one, two] }]\n---\n# write\nWrite $ITEM.txt.\nSay done.\n");
	const pi = await startPi({ extensions });
	const report = async (n: number) => (await until(() => pi.session.messages.filter((m: any) => m.customType === "subagent")[n]) as any).details;
	await pi.command("/agent try");
	assert.match((await report(0)).text, /git couldn't make a copy of the repo/);

	const git = initRepo(pi.cwd);
	writeFileSync(join(pi.cwd, "a.txt"), "old");
	git("add", ".");
	git("commit", "-qm", "first");
	writeFileSync(join(pi.cwd, "a.txt"), "uncommitted");
	await pi.command("/agent try");
	const { text, failed } = await report(1);
	assert.equal(failed, false);
	const branches = [...text.matchAll(/are on the branch (\S+):/g)].map((match) => match[1]);
	assert.equal(branches.length, 2);
	assert.match(branches[0], /^agent\/try-write-1-2-[0-9a-f]{8}$/);
	assert.equal(git("diff", "--name-only", `${branches[0]}~1`, branches[0]), "one.txt");
	assert.equal(git("show", `${branches[0]}:a.txt`), "uncommitted");
	// Your own files, stashes and worktrees are as they were
	assert.equal(git("status", "--porcelain"), "M a.txt");
	assert.equal(readFileSync(join(pi.cwd, "a.txt"), "utf8"), "uncommitted");
	assert.equal(git("stash", "list"), "");
	assert.equal(git("worktree", "list").split("\n").length, 1);
	await pi.dispose();
});

test("a reload stops running agents without an error, and saves what they changed", async (t) => {
	const errors: unknown[] = [];
	const onError = (error: unknown) => errors.push(error);
	process.on("unhandledRejection", onError);
	t.after(() => process.off("unhandledRejection", onError));
	agent("slow", "---\nworktree: true\n---\nWrite half.txt.\n");
	const pi = await startPi({ extensions });
	const git = initRepo(pi.cwd);
	git("commit", "-q", "--allow-empty", "-m", "first");
	await pi.command("/agent slow");
	await until(() => git("worktree", "list").split("\n").length === 2);
	await new Promise((resolve) => setTimeout(resolve, 250));
	await pi.session.reload();
	assert.equal(git("worktree", "list").split("\n").length, 1);
	assert.match(git("branch", "--list", "agent/*"), /agent\/slow-/);
	await new Promise((resolve) => setTimeout(resolve, 100));
	assert.deepEqual(errors, []);
	await pi.dispose();
});

for (const [steps, body, error] of [
	[["bugs"], "", /step bugs needs a "# bugs" section/],
	[["bugs"], "# bugs\nLook.\n# design\nCheck.", /no step uses its "# design" section/],
	[["bugs"], "# bugs\nLook.\n# bugs\nAgain.", /two "# bugs" sections/],
	[[{ name: "bugs", modle: "x" }], "# bugs\nLook.", /step bugs has an unknown setting: modle/],
	[[{ parallel: ["a", { name: "b", context: "a" }] }], "# a\nA.\n# b\nB.", /step b continues from a, which isn't a step before it/],
	[["a", "a"], "# a\nA.", /two steps called a/],
	[[{ parallel: [] }], "", /parallel needs a list/],
	[[{ parallel: ["a"], model: "x" }], "# a\nA.", /parallel takes no other settings/],
	["a", "# a\nA.", /steps needs a list/],
	[["a", { name: "b", each: "c" }], "# a\nA.\n# b\nB.", /step b runs for each item of c, which isn't a step before it/],
	[[{ name: "a", each: ["x"] }, { name: "b", context: "a" }], "# a\nA.\n# b\nB.", /step b can't continue from a, which runs more than once/],
	[[{ name: "a", max: 3 }], "# a\nA.", /step a needs a number of agents for max/],
	[[{ discuss: ["a"] }], "# a\nA.", /discuss needs at least two steps/],
	[[{ discuss: ["a", "b"], rounds: 99 }], "# a\nA.\n# b\nB.", /rounds needs a number from 1 to 10/],
	[[{ discuss: ["a", { name: "b", worktree: true }] }], "# a\nA.\n# b\nB.", /step b is in a discussion/],
] as const) {
	test(`steps with a mistake say what's wrong: ${error.source}`, () => {
		assert.throws(() => parseSteps(steps, body, () => undefined), error);
	});
}
