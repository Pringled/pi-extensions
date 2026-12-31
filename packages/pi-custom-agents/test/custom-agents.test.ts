import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { fauxAssistantMessage, fauxToolCall, plain, startPi, theme, until } from "../../../test/harness.mts";
import { parseSteps, type Progress, runSteps } from "../extensions/steps.ts";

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
if (prompt.includes("Stop cleanly.") || prompt.includes("Ignore stop.")) {
  const delay = prompt.includes("Ignore stop.") ? 3500 : 200;
  process.on("SIGTERM", () => setTimeout(() => { writeFileSync("after-stop.txt", "saved"); process.exit(0); }, delay));
  writeFileSync("ready.txt", "ready");
  await new Promise(() => setInterval(() => {}, 1000));
}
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
		assert.match(pi.ui.widget("subagents")![0], new RegExp(`^▸ ${label.replace("agent ", "")} +\\ds$`));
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
		assert.match(shown(false)[0], new RegExp(`^  ${label.replace("agent ", "")}  done in \\ds$`));
		// The command that opens its session only shows with ctrl+o
		assert.ok(!shown(false).join("\n").includes("pi --session"));
		assert.equal(shown(true).at(-1), `  pi --session ${id}`);
		assert.deepEqual(pi.ui.widget("subagents"), []);
		await pi.dispose();
	});
}

for (const [line, label] of [["/agent explore", "agent explore"], ["/agent --fork try it", 'agent "try it"']]) {
	test(`${line} starts from a copy of this conversation, which has to be saved`, async () => {
		const pi = await startPi({ extensions });
		await pi.command(line);
		assert.deepEqual(pi.ui.notes.at(-1), { message: `${label} starts from this conversation, which isn't saved`, type: "warning" });
		const file = join(pi.cwd, "session.jsonl");
		(pi.session.sessionManager as any).getSessionFile = () => file;
		const args = async (n: number) => {
			await pi.command(line);
			const message: any = await until(() => pi.session.messages.filter((m: any) => m.customType === "subagent")[n]);
			return JSON.parse(message.details.text);
		};
		// Pi hasn't written a new conversation's file yet, so there's nothing to copy
		assert.ok(!(await args(0)).includes("--fork"));
		writeFileSync(file, "");
		const forked = await args(1);
		assert.equal(forked[forked.indexOf("--fork") + 1], file);
		await pi.dispose();
	});
}

test("agent reports fit narrow terminals, including their session command", async (t) => {
	const pi = await startPi({ extensions });
	t.after(() => pi.dispose());
	const message = { details: { id: "some-session-id", label: "agent review", text: "A report with several words.", failed: false, time: "1s" } };
	const renderer = pi.runner.getMessageRenderer("subagent")!(message as any, { expanded: true } as any, theme)!;
	for (const width of [6, 8, 11]) for (const line of renderer.render(width)) assert.ok(visibleWidth(line) <= width);
});

test("an already cancelled agent tool call doesn't start work", async (t) => {
	const pi = await startPi({ extensions });
	t.after(() => pi.dispose());
	const controller = new AbortController();
	controller.abort();
	const file = join(pi.cwd, "cancelled.txt");
	const tool = pi.runner.getToolDefinition("agent")!;
	const result: any = await tool.execute("cancelled", { prompt: `Write ${file}.` }, controller.signal, undefined, pi.runner.createCommandContext() as any);
	assert.equal(existsSync(file), false);
	assert.match(result.content[0].text, /stopped/);
});

test("a model flag without a model is reported instead of starting an agent", async () => {
	const pi = await startPi({ extensions });
	for (const args of ["--model", "--fork --model", "--model --fork review"]) {
		await pi.command(`/agent ${args}`);
		assert.match(pi.ui.notes.at(-1)?.message ?? "", /--model needs a model/);
		assert.deepEqual(pi.ui.widget("subagents"), []);
	}
	await pi.dispose();
});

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

for (const [setting, value, type] of [["worktree", '"true"', "boolean"], ["auto", '"true"', "boolean"], ["model", "42", "string"]]) {
	test(`an agent file rejects a non-${type} ${setting} setting`, async (t) => {
		const file = join(getAgentDir(), "agents", `bad-${setting}.md`);
		writeFileSync(file, `---\n${setting}: ${value}\n---\nWork.\n`);
		t.after(() => rmSync(file, { force: true }));
		const pi = await startPi({ extensions });
		await pi.command(`/agent bad-${setting}`);
		assert.match(pi.ui.notes.at(-1)?.message ?? "", new RegExp(`${setting} needs a ${type}`));
		await pi.dispose();
	});
}

test("an agent file rejects an unknown conversation context", async (t) => {
	const file = join(getAgentDir(), "agents", "bad-context.md");
	writeFileSync(file, "---\ncontext: frok\n---\nWork.\n");
	t.after(() => rmSync(file, { force: true }));
	const pi = await startPi({ extensions });
	await pi.command("/agent bad-context");
	assert.match(pi.ui.notes.at(-1)?.message ?? "", /context must be fork/);
	// The same setting may name an earlier step when the file is used inside a workflow.
	const groups = parseSteps(["plan", "build"], "# plan\nPlan.", (name) => name === "build" ? { prompt: "Build.", context: "plan" } : undefined);
	assert.equal(groups[1][0].context, "plan");
	await pi.dispose();
});

test("clicking an agent's line shows what it's doing, and clicking its title closes it again; several agents share a line that unfolds", async (t) => {
	const pi = await startPi({ extensions });
	await pi.command("/agent review");
	await pi.command("/agent fix the tests");
	const click = (component: any, y: number) => component.handleMouse({ type: "click", button: "left", x: 0, y });
	await until(() => pi.ui.widget("subagents")!.length);
	assert.match(pi.ui.widget("subagents")!.join("\n"), /^▸ 2 agents  review +\ds\n$/);
	click(pi.ui.widgets.get("subagents"), 0);
	assert.match(pi.ui.widget("subagents")!.join("\n"), /^▾ 2 agents +\ds\n {2}▸ review +\ds\n {2}▸ "fix the tests" +\ds\n$/);
	click(pi.ui.widgets.get("subagents"), 1);
	// One that hangs stands out
	const later = Date.now() + 5 * 60_000;
	const clock = t.mock.method(Date, "now", () => later);
	assert.match(pi.ui.widget("subagents")!.join("\n"), /"fix the tests" +5m\ds · quiet for [45] min\n$/);
	clock.mock.restore();
	const view = await until(() => pi.ui.open && plain(pi.ui.open.component.render(60)));
	assert.match(view[1], /^ ● review +running · \ds$/);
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
test("a long report shows a line per point until a click or ctrl+o, and one that failed or waits stays whole", async () => {
	const pi = await startPi({ extensions });
	const text = `## Bugs\n\n- \`cart.py:88\`: ${"a coupon counts twice ".repeat(6)}\n- Short one\n  - with a detail\n\n\`\`\`py\n# not a heading\n\`\`\`\n\nSome text.\n\n## Design\n\n1. Rename it\n\n## Rest\n\n| a |\n| - |\n| b |`;
	const show = (details: object, expanded = false) => {
		const row: any = pi.runner.getMessageRenderer("subagent")!({ details: { id: "s1", label: "review", text, failed: false, time: "3s", ...details } } as any, { expanded } as any, theme);
		return { row, lines: () => plain(row.render(60)) };
	};
	const { row, lines } = show({});
	const short = lines();
	assert.match(short[2], /^ {2}\S cart\.py:88: a coupon counts twice .* (a|coupon|counts|twice) …$/);
	assert.deepEqual([short[1], ...short.slice(3, -1)].map((line) => line.replace(/^ *(##|[-•]) /, "").trim()), ["Bugs", "Short one …", "Some text.", "Design", "1. Rename it"]);
	assert.match(short.at(-1)!, /^ {2}⋯ \d+ lines hidden$/);
	const click = (y: number) => row.handleMouse({ type: "click", button: "left", x: 4, y });
	click(3);
	assert.match(lines().join("\n"), /with a detail[^]*Rest/);
	// Only its first line folds it again, so text in it can be clicked
	assert.equal(click(3), undefined);
	click(0);
	assert.deepEqual(lines(), short);
	for (const details of [{ failed: true }, { saved: {} }, { text: "All good.\n\n- one\n- two" }]) assert.ok(!show(details).lines().join("\n").includes("hidden"));
	assert.ok(!show({}, true).lines().join("\n").includes("hidden"));
	await pi.dispose();
});

const run = async (line: string) => {
	const pi = await startPi({ extensions });
	const lines = new Set<string>();
	await pi.command(line);
	const message: any = await until(() => {
		for (const shown of pi.ui.widget("subagents") ?? []) if (shown) lines.add(shown.replace(/ +\ds$/, ""));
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
	// One of the two that run side by side can end a moment before the other
	assert.ok(lines.includes("▸ suite the $& diff  read · read src/auth.ts"), lines.join("\n"));
	const steps = [...new Set(lines.map((line) => line.replace(/ · .*/, "")))];
	assert.deepEqual(steps.filter((line) => !/  (bugs|design)$/.test(line)), ["▸ suite the $& diff  read", "▸ suite the $& diff  bugs, design", "▸ suite the $& diff  verify"]);

	const { sessions, text } = message.details;
	assert.deepEqual(sessions.map((s: any) => s.name), ["read", "bugs", "design", "verify"]);
	assert.deepEqual(rows.slice(-4), sessions.map((s: any) => `  pi --session ${s.id} · ${s.name}`));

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
const play = async (steps: unknown, answer: (name: string) => string, progress?: Progress) => {
	const started: { name: string; prompt: string; session?: string }[] = [];
	const result = await runSteps(parseSteps(steps, "", (name) => ({ prompt: `Do ${name}.` })), async ({ name }, prompt, session) => {
		started.push({ name, prompt, session });
		return { id: `id-${name}`, text: answer(name), failed: answer(name) === "broke" };
	}, progress);
	return { started, result };
};

test("a pause still happens when a step beside it failed and then passed", async () => {
	const steps = [{ parallel: [{ name: "b", pause: true }, "c"] }, "d"];
	const { result } = await play(steps, (name) => (name === "c" ? "broke" : name));
	const again = await play(steps, (name) => name, result.progress);
	assert.deepEqual([again.started.map((s) => s.name), again.result.state], [["c"], "paused"]);
});

test("tools limits what an agent can use, and settings that can't work are an error", async () => {
	agent("reader", "---\ntools: [read, bash]\n---\nRead.\n");
	agent("typo", "---\ntools: raed\n---\nRead.\n");
	const args = JSON.parse((await run("/agent reader")).message.details.text);
	assert.equal(args[args.indexOf("--tools") + 1], "read,bash");
	agent("thinker", "---\ntools: []\n---\nThink.\n");
	assert.ok(JSON.parse((await run("/agent thinker")).message.details.text).includes("--no-tools"));
	const pi = await startPi({ extensions });
	await pi.command("/agent typo");
	assert.deepEqual(pi.ui.notes.at(-1), { message: "agent typo can't start: there's no tool called raed", type: "error" });
	await pi.dispose();
});

/** A session in a git repo, with git for it and a way to wait for the nth report */
const startInRepo = async () => {
	const pi = await startPi({ extensions });
	const git = (...args: string[]) => execFileSync("git", args, { cwd: pi.cwd, encoding: "utf8" }).trim();
	git("init", "-q");
	git("config", "user.name", "t");
	git("config", "user.email", "t@example.com");
	git("commit", "-q", "--allow-empty", "-m", "first");
	const report = async (n: number) => (await until(() => pi.session.messages.filter((m: any) => m.customType === "subagent")[n])) as any;
	return { pi, git, report };
};

test("a step with worktree changes a copy of the repo, including uncommitted changes, and leaves them on a branch", async () => {
	agent("try", "---\nsteps: [{ parallel: [{ name: one, worktree: true }, { name: two, worktree: true }] }]\n---\n# one\nWrite one.txt.\nSay done.\n# two\nWrite two.txt.\nSay done.\n");
	// Outside a repo there's nothing to copy
	assert.match((await run("/agent try")).message.details.text, /git couldn't make a copy of the repo/);

	const { pi, git, report } = await startInRepo();
	writeFileSync(join(pi.cwd, "a.txt"), "old");
	writeFileSync(join(pi.cwd, ".gitignore"), "ignored.txt");
	git("add", ".");
	git("commit", "-qm", "second");
	for (const file of ["a.txt", "new.txt", "ignored.txt"]) writeFileSync(join(pi.cwd, file), "uncommitted");
	await pi.command("/agent try");
	const { text, failed } = (await report(0)).details;
	assert.equal(failed, false);
	const branches = [...text.matchAll(/are on the branch (\S+):/g)].map((match) => match[1]);
	assert.equal(branches.length, 2);
	assert.match(branches[0], /^agent\/try-one-[0-9a-f]{8}$/);
	assert.equal(git("diff", "--name-only", `${branches[0]}~1`, branches[0]), "one.txt");
	assert.equal(git("show", `${branches[0]}:a.txt`), "uncommitted");
	assert.equal(git("ls-tree", "--name-only", branches[0]), ".gitignore\na.txt\nnew.txt\none.txt");
	// Your own files, stashes and worktrees are as they were
	assert.equal(git("status", "--porcelain"), "M a.txt\n?? new.txt");
	assert.equal(readFileSync(join(pi.cwd, "a.txt"), "utf8"), "uncommitted");
	assert.equal(git("stash", "list"), "");
	assert.equal(git("worktree", "list").split("\n").length, 1);
	// Git would refuse a merge here, since the branch has your uncommitted changes too
	git("cherry-pick", /git cherry-pick (\S+)/.exec(text)![1]);
	assert.equal(git("show", "--name-only", "--format="), "one.txt");
	assert.equal(git("status", "--porcelain"), "M a.txt\n?? new.txt");
	await pi.dispose();
});

test("a run stops after a step with pause, and goes on from there with what the user says", async () => {
	agent("ticket", "---\nworktree: true\nsteps: [{ name: plan, tools: read, pause: true }, { name: build, context: plan }, look]\n---\n# plan\nWrite plan.txt.\nSay the plan for $ARGUMENTS.\n# build\nWrite build.txt.\n# look\nLook.\n");
	const { pi, git, report } = await startInRepo();
	await pi.command("/agent --continue");
	assert.equal(pi.ui.notes.at(-1)!.message, "No agent is waiting to continue");

	await pi.command("/agent ticket T-1");
	const first = await report(0);
	assert.match(first.content, /^agent ticket T-1 paused for the user/);
	assert.match(first.details.text, /^the plan for T-1\n\nIts changes are on the branch agent\/ticket-/);
	assert.match(first.content, /don't switch branches or stash here/);
	assert.equal(git("worktree", "list").split("\n").length, 1);

	await pi.command("/agent --continue leave out the docs");
	const { text, sessions, failed, saved } = (await report(1)).details;
	assert.deepEqual([failed, saved, sessions.map((s: any) => s.name)], [false, undefined, ["plan", "build", "look"]]);
	const look = JSON.parse(text.split("\n\nIts changes")[0]).at(-1);
	assert.match(look, /Report from the plan step:\n\nthe plan for T-1\n\nThe user read the reports so far and says:\n\nleave out the docs\n\nReport from the build step:/);
	// build carried on in plan's session, in the same folder, where plan's file still was
	const build = JSON.parse(look.split("Report from the build step:\n\n")[1].split("\n\nYou're working")[0]);
	assert.equal(build[build.indexOf("--fork") + 1], sessions[0].id);
	// but with all tools again, and not only plan's
	assert.equal(build[build.indexOf("--tools") + 1], "read,bash,edit,write");
	// look also quotes build's prompt as JSON, where Windows paths have double backslashes, so its own folder comes last
	const folder = (prompt: string) => [...prompt.matchAll(/in (\S+)\. Only/g)].at(-1)![1];
	assert.equal(folder(build.at(-1)), folder(look));
	const branch = /on the branch (\S+):/.exec(text)![1];
	assert.equal(git("ls-tree", "--name-only", branch), "build.txt\nplan.txt");

	await pi.command("/agent --continue");
	assert.equal(pi.ui.notes.at(-1)!.message, "No agent is waiting to continue");
	await pi.dispose();
});

test("an agent with auto can be started by Pi, which lets it go on once the user has answered", async () => {
	agent("ticket", "---\ndescription: Works on a ticket\nauto: true\nsteps: [{ name: plan, pause: true }, look]\n---\n# plan\nSay the plan.\n# look\nLook at $ARGUMENTS\n");
	const call = (args: any) => fauxAssistantMessage(fauxToolCall("run_agent", args), { stopReason: "toolUse" });
	const ok = fauxAssistantMessage("ok");
	const go = { agent: "ticket", continue: true, message: "the plan misses the docs" };
	const pi = await startPi({ extensions, replies: [call({ agent: "ticket", message: "T-1:\n- the API\n- the docs" }), ok, call(go), ok, call(go), ok, ok, call({ agent: "review" }), ok] });
	const report = (n: number): any => until(() => pi.session.messages.filter((m: any) => m.customType === "subagent")[n]);
	const results = () => pi.session.messages.filter((m: any) => m.role === "toolResult").map((m: any) => m.content[0].text);
	await pi.session.prompt("pick up T-1");
	assert.match(results()[0], /^agent ticket T-1: - the API - the docs is running\./);
	assert.match((await report(0)).content, /^agent ticket T-1:\s- the API\s- the docs paused for the user/);
	// Pi answers the report itself, and can't go on before the user did
	await until(() => results().length === 2 && !pi.session.isStreaming);
	assert.match(results()[1], /The user hasn't answered/);
	await pi.session.prompt("go on");
	assert.match(JSON.parse((await report(1)).details.text).at(-1), /The agent that works with the user checked the reports so far and says[^:]+:\n\nthe plan misses the docs/);
	// The task keeps its lines
	assert.match(JSON.parse((await report(1)).details.text).at(-1), /Look at T-1:\n- the API\n- the docs/);
	await until(() => !pi.session.isStreaming);
	// An agent without auto stays yours to start
	await pi.session.prompt("review it");
	assert.match(results().at(-1), /no agent called review that you can start/);
	await pi.dispose();
	renameSync(join(getAgentDir(), "agents", "ticket.md"), join(getAgentDir(), "ticket.md"));
	const without = await startPi({ extensions });
	assert.ok(!without.session.getActiveToolNames().includes("run_agent"));
	await without.dispose();
});

test("a run that failed tries again from the step that failed, with the file as it is now", async () => {
	const file = (b: string) => `---\nsteps: [a, { parallel: [b, c] }, d]\n---\n# a\nSay a.\n# b\n${b}\n# c\nSay c.\n# d\nD.\n`;
	agent("flaky", file("Break."));
	const { pi, report } = await startInRepo();
	await pi.command("/agent flaky");
	const first = (await report(0)).details;
	assert.equal(first.failed, true);
	assert.match(first.text, /^\*\*a\*\*\n\na\n\n\*\*c\*\*\n\nc\n\n\*\*b\*\* \(failed\)/);
	agent("flaky", file("Say b."));
	await pi.command("/agent --continue");
	const second = (await report(1)).details;
	assert.equal(second.failed, false);
	assert.deepEqual(second.sessions.map((s: any) => s.name), ["a", "c", "b", "d"]);
	await pi.dispose();
});

test("a step is done when its check passes, and otherwise carries on with the output, a few times at most", async () => {
	agent("green", "---\ncheck: echo one more >> tries.txt; echo not yet; test $(wc -l < tries.txt) -ge 2\n---\nGo.\n");
	agent("red", "---\ncheck: echo no; exit 3\n---\nGo.\n");
	const { pi, report } = await startInRepo();
	await pi.command("/agent green");
	const green = (await report(0)).details;
	assert.equal(green.failed, false);
	assert.match(green.text, /has to pass before you're done, but it fails:\\n\\nnot yet\\n\(exit 1\)[^]*passes\.$/);
	// The second round is in the same session
	const args = JSON.parse(green.text.split("\n\n`echo")[0]);
	assert.deepEqual([green.sessions.length, args[args.indexOf("--session-id") + 1]], [1, green.sessions[0].id]);
	await pi.command("/agent red");
	const red = (await report(1)).details;
	assert.equal(red.failed, true);
	assert.match(red.text, /still fails:\n\nno\n\(exit 3\)$/);
	await pi.dispose();
});

test("skills puts a skill's instructions in the prompt, and a skill that doesn't exist is an error", async () => {
	const dir = join(getAgentDir(), "skills", "tidy");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "SKILL.md"), "---\nname: tidy\ndescription: Tidies up\n---\nTidy with care.\n");
	agent("cleaner", "---\nskills: tidy\n---\nClean.\n");
	agent("lost", "---\nskills: [tidy, tydi]\n---\nClean.\n");
	const prompt = JSON.parse((await run("/agent cleaner")).message.details.text).at(-1);
	assert.equal(prompt, `Clean.\n\nFollow this skill for it. The full instructions are here, so don't read its file again:\n\n<skill name="tidy" location="${join(dir, "SKILL.md")}">\nReferences are relative to ${dir}.\n\nTidy with care.\n</skill>`);
	const pi = await startPi({ extensions });
	await pi.command("/agent lost");
	assert.deepEqual(pi.ui.notes.at(-1), { message: "agent lost can't start: there's no skill called tydi", type: "error" });
	// One that disappears during the run fails its step, without losing the report before it
	agent("late", "---\nsteps: [a, { name: b, skills: tidy }]\n---\n# a\nSay a.\n# b\nB.\n");
	await pi.command("/agent late");
	renameSync(join(dir, "SKILL.md"), join(dir, "gone.md"));
	const { text, failed } = ((await until(() => pi.session.messages.find((m: any) => m.customType === "subagent"))) as any).details;
	assert.equal(failed, true);
	assert.match(text, /^\*\*a\*\*\n\na\n\n\*\*b\*\* \(failed\)\n\nIt stopped with an error: ENOENT/);
	await pi.dispose();
});

for (const [name, prompt, files] of [
	["stopclean", "Stop cleanly.", "after-stop.txt\nready.txt"],
	["ignoresstop", "Ignore stop.", "ready.txt"],
] as const) {
	test(`${name} exits before its worktree is saved`, { skip: process.platform === "win32" }, async (t) => {
		agent(name, `---\nworktree: true\n---\n${prompt}\n`);
		const { pi, git } = await startInRepo();
		t.after(() => pi.dispose());
		await pi.command(`/agent ${name}`);
		await until(() => {
			const roots = git("worktree", "list", "--porcelain").split("\n").filter((line) => line.startsWith("worktree ")).map((line) => line.slice(9));
			return roots.some((root) => root !== pi.cwd && existsSync(join(root, "ready.txt")));
		});
		await pi.session.reload();
		const branch = git("branch", "--list", `agent/${name}-*`).trim();
		assert.equal(git("ls-tree", "--name-only", branch), files);
	});
}

test("a reload stops running agents without an error, and they can go on after it", async (t) => {
	const errors: unknown[] = [];
	const onError = (error: unknown) => errors.push(error);
	process.on("unhandledRejection", onError);
	t.after(() => process.off("unhandledRejection", onError));
	agent("slow", "---\nworktree: true\nsteps: [one, two]\n---\n# one\nWrite half.txt.\n# two\nWrite rest.txt.\n");
	const { pi, git, report } = await startInRepo();
	// A hook of the repo that fails doesn't keep the work from being saved
	writeFileSync(join(pi.cwd, ".git", "hooks", "prepare-commit-msg"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
	await pi.command("/agent slow");
	await until(() => {
		try {
			return git("worktree", "list").split("\n").length === 2;
		} catch {
			return false; // git can fail while the worktree is still being made
		}
	});
	await new Promise((resolve) => setTimeout(resolve, 250));
	await pi.session.reload();
	assert.equal(git("worktree", "list").split("\n").length, 1);
	assert.match(git("branch", "--list", "agent/*"), /agent\/slow-/);
	await new Promise((resolve) => setTimeout(resolve, 100));
	assert.deepEqual(errors, []);
	assert.match(pi.ui.notes.at(-1)!.message, /^agent slow was still working when Pi stopped\./);
	await pi.command("/agent --continue");
	const { text, failed } = (await report(0)).details;
	assert.equal(failed, false);
	assert.match(text, /half\.txt[^]*rest\.txt/);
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
	[[{ name: "a", check: true }], "# a\nA.", /step a needs a command for check/],
	[[{ name: "a", model: 42 }], "# a\nA.", /step a needs a string for model/],
	[[{ name: "a", pause: "false" }, "b"], "# a\nA.\n# b\nB.", /step a needs a boolean for pause/],
	[[{ name: "a", worktree: "false" }], "# a\nA.", /step a needs a boolean for worktree/],
	[["a", { name: "b", pause: true }], "# a\nA.\n# b\nB.", /step b has pause, but no step comes after it/],
] as const) {
	test(`steps with a mistake say what's wrong: ${error.source}`, () => {
		assert.throws(() => parseSteps(steps, body, () => undefined), error);
	});
}
