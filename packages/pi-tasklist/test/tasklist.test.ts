import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall, plain, startPi, until } from "../../../test/harness.mts";

const extensions = ["packages/pi-tasklist/extensions/tasklist.ts"];
// The list without the size switch at the end of its heading
const tasks = (pi: any) => (pi.ui.widget("tasklist") as string[] | undefined)?.map((line) => line.replace(/ +(?:− {3}≡ {3})?□$/, ""));
const write = (...todos: [string, string][]) => fauxAssistantMessage(fauxToolCall("todo", { todos: todos.map(([content, status]) => ({ content, status })) }));

test("Pi sees its open todos on every request until they're done, and the list shows above the input", async () => {
	const seen: string[] = [];
	const reply = (message: ReturnType<typeof fauxAssistantMessage>) => (context: any) => {
		seen.push(JSON.stringify(context.messages.at(-1).content));
		return message;
	};
	const pi = await startPi({
		extensions,
		replies: [
			write(["Add the parser", "in_progress"], ["Write tests", "pending"]),
			reply(fauxAssistantMessage(fauxToolCall("bash", { command: "echo parser" }))),
			reply(write(["Add the parser", "completed"], ["Write tests", "completed"])),
			reply(fauxAssistantMessage("Done.")),
		],
	});
	await pi.session.prompt("add a parser with tests");
	// A todo result is one line, and every request carries the list until it's done
	assert.match(seen[0], /Saved: 0 of 2 done\..*Your todo list.*◐ Add the parser \(in progress\).*○ Write tests/);
	assert.match(seen[1], /Your todo list.*◐ Add the parser \(in progress\).*○ Write tests/);
	assert.doesNotMatch(seen[2], /Your todo list/);
	// A finished list goes once Pi has replied
	assert.equal(pi.ui.widget("tasklist"), undefined);
	await pi.dispose();
});

test("after the first list, Pi changes items by number, removes and adds items, and sees only the last few finished ones", async () => {
	const seen: string[] = [];
	const todo = (args: any) => (context: any) => (seen.push(JSON.stringify(context.messages.at(-1).content)), fauxAssistantMessage(fauxToolCall("todo", args)));
	const pi = await startPi({
		extensions,
		replies: [
			write(...Array.from({ length: 8 }, (_, i): [string, string] => [`Step ${i + 1}`, "pending"])),
			todo({ update: [{ item: 1, status: "completed", result: "fine" }, { item: 2, status: "in_progress" }], remove: [8], add: ["Step 9"] }),
			todo({ update: [{ item: 12, status: "completed" }] }),
			todo({ update: [2, 3, 4, 5, 6, 7].map((item) => ({ item, status: "completed" })) }),
			(context: any) => (seen.push(JSON.stringify(context.messages.at(-1).content)), fauxAssistantMessage("Done for now.")),
		],
	});
	await pi.session.prompt("work through the steps");
	// The update changed items 1 and 2, took 8 off and added 9 at the end
	assert.match(seen[1], /1\. ✓ Step 1 → fine\\n2\. ◐ Step 2 \(in progress\)\\n3\. ○ Step 3.*7\. ○ Step 7\\n8\. ○ Step 9/);
	// A wrong number changes nothing
	assert.match(seen[2], /There's no item 12: the list has 8\. Nothing was changed\./);
	// Of seven finished items Pi sees the last five, with their numbers
	assert.match(seen[3], /2 earlier finished items not shown\\n3\. ✓ Step 3.*7\. ✓ Step 7\\n8\. ○ Step 9/);
	assert.doesNotMatch(seen[3], /Step 1|Step 2/);
	await pi.dispose();
});

test("going back in the tree brings back the list as it was at that point, a long list shows only the next few items, and clicks unfold them or fold the list", async () => {
	const pending = ["Write tests", "Add docs", "Benchmark", "Profile", "Release"].map((item): [string, string] => [item, "pending"]);
	const pi = await startPi({
		extensions,
		replies: [write(["Add the parser", "in_progress"], ...pending), fauxAssistantMessage("Started."), write(["Add the parser", "completed"], ["Write tests", "in_progress"], ...pending.slice(1)), fauxAssistantMessage("Going.")],
	});
	const click = (x: number, y: number) => pi.ui.widgets.get("tasklist").handleMouse({ type: "click", button: "left", x, y });
	await pi.session.prompt("start");
	await pi.session.prompt("go on");
	// Pending items past the first three fold into a count, and the heading ends in the size switch at the terminal's edge
	assert.match(pi.ui.widget("tasklist")![0], /^● Tasks ━━━─+ 1\/6 {50,}− {3}≡ {3}□$/);
	assert.equal(pi.ui.widget("tasklist")![0].length, 99);
	assert.deepEqual(tasks(pi), ["● Tasks ━━━───────────── 1/6", "  ├ ✓ 1 done", "  ├ ◐ Write tests", "  ├ ○ Add docs", "  ├ ○ Benchmark", "  ├ ○ Profile", "  └ ○ 1 more"]);
	// "✓ 1 done" unfolds the done items in place, and a click on one folds them back
	click(0, 1);
	assert.equal(tasks(pi)![1], "  ├ ✓ Add the parser");
	click(0, 1);
	assert.equal(tasks(pi)![1], "  ├ ✓ 1 done");
	const started = (pi.session.sessionManager.getEntries() as any[]).find((e) => e.type === "message" && e.message.role === "assistant" && JSON.stringify(e.message.content).includes("Started."));
	await pi.session.navigateTree(started.id);
	assert.deepEqual(tasks(pi), ["● Tasks ──────────────── 0/6", "  ├ ◐ Add the parser", "  ├ ○ Write tests", "  ├ ○ Add docs", "  ├ ○ Benchmark", "  └ ○ 2 more"]);
	// and so does "○ 2 more"
	click(0, 5);
	assert.deepEqual(tasks(pi)!.slice(5), ["  ├ ○ Profile", "  └ ○ Release"]);
	click(0, 6);
	assert.equal(tasks(pi)![5], "  └ ○ 2 more");
	// A click on any other item does nothing. − folds the list into one line with the item in progress, and ≡ shows it again
	assert.equal(click(0, 1), undefined);
	click(90, 0);
	assert.deepEqual(tasks(pi), ["● Tasks ──────────────── 0/6 · ◐ Add the parser"]);
	click(94, 0);
	assert.equal(tasks(pi)!.length, 6);
	// and □ opens the card, whose own − closes it into the folded list
	click(98, 0);
	const card = await until(() => pi.ui.open?.component);
	card.render(100);
	card.handleMouse({ type: "click", button: "left", x: 87, y: 0 });
	assert.deepEqual(await until(() => tasks(pi)), ["● Tasks ──────────────── 0/6 · ◐ Add the parser"]);
	await pi.dispose();
});

test("a list Pi leaves alone for two of the user's prompts goes away, and doesn't come back when the session is reloaded", async () => {
	const seen: string[] = [];
	const reply = (text: string) => (context: any) => (seen.push(JSON.stringify(context.messages.at(-1).content)), fauxAssistantMessage(text));
	const pi = await startPi({
		extensions,
		replies: [write(["Add the parser", "in_progress"]), fauxAssistantMessage("Started."), ...["Still on it.", "Halfway.", "Nearly."].map(reply), fauxAssistantMessage("4."), fauxAssistantMessage("Python 3.12."), fauxAssistantMessage("Hi.")],
	});
	await pi.session.prompt("start");
	// Runs that a background job or a goal starts aren't the user's prompts, and their messages carry the list too
	for (let i = 0; i < 3; i++) await pi.session.sendCustomMessage({ customType: "background-job", content: "bg1: still running", display: true }, { triggerTurn: true });
	await until(() => seen.length === 3 && !pi.session.isStreaming);
	assert.ok(pi.ui.widget("tasklist"));
	assert.match(seen[2], /bg1: still running.*Your todo list.*◐ Add the parser/);
	await pi.session.prompt("what's 2 + 2?");
	await pi.session.prompt("which python is this?");
	assert.ok(pi.ui.widget("tasklist"));
	await pi.session.prompt("hi");
	assert.equal(pi.ui.widget("tasklist"), undefined);
	await pi.session.reload();
	assert.equal(pi.ui.widget("tasklist"), undefined);
	await pi.dispose();
});

test("finished items keep their result and Pi keeps a summary, which Pi sees on every request and the switch's □ shows on a card", async () => {
	const seen: string[] = [];
	const todos: Record<string, string>[] = [
		{ content: "Corpus IDF", status: "completed", result: "+1.1 NanoBEIR, nothing above 1M docs" },
		{ content: "Recipe B", status: "in_progress" },
		{ content: "Length penalty curve", status: "pending" },
	];
	const pi = await startPi({
		extensions,
		replies: [
			fauxAssistantMessage(fauxToolCall("todo", { todos, summary: "Best: corpus IDF, +1.1 NanoBEIR. Next: recipe B." })),
			fauxAssistantMessage(fauxToolCall("todo", { todos })),
			fauxAssistantMessage("Working on recipe B."),
			(context: any) => (seen.push(JSON.stringify(context.messages.at(-1).content)), fauxAssistantMessage("Started recipe B.")),
		],
	});
	await pi.session.prompt("improve shimmer");
	await pi.session.prompt("go on");
	// A call without a summary keeps the last one
	assert.match(seen[0], /✓ Corpus IDF → \+1\.1 NanoBEIR, nothing above 1M docs.*Your summary: Best: corpus IDF, \+1\.1 NanoBEIR\. Next: recipe B\./);

	// A click on "✓ 1 done" opens the card
	pi.ui.widgets.get("tasklist").handleMouse({ type: "click", button: "left", x: 98, y: 0 });
	const view = await until(() => pi.ui.open?.component);
	assert.equal(pi.ui.widget("tasklist"), undefined);
	const wide = plain(view.render(100)).map((line: string) => line.trimEnd());
	assert.deepEqual(wide, [
		"╭─ ● Tasks ━━━━━─────────── 1/3 ────────────────────────────────────────────────────── −   ≡   □  ─╮",
		"│                                                                                                  │",
		"│  ✓ Corpus IDF                                    │ Summary                                       │",
		"│      +1.1 NanoBEIR, nothing above 1M docs        │ Best: corpus IDF, +1.1 NanoBEIR. Next:        │",
		"│  ◐ Recipe B                                      │ recipe B.                                     │",
		"│  ○ Length penalty curve                          │                                               │",
		"│                                                                                                  │",
		"╰──────────────────────────────────────────────────────────────────────────────────────────────────╯",
	]);
	// Narrow, the summary goes above the list
	assert.deepEqual(plain(view.render(70)).slice(2, 5).map((line: string) => line.trimEnd()), [
		"│  Summary                                                           │",
		"│  Best: corpus IDF, +1.1 NanoBEIR. Next: recipe B.                  │",
		"│                                                                    │",
	]);
	view.handleInput("\x1b");
	await until(() => !pi.ui.open);
	// and the list is back above the input
	await until(() => pi.ui.widget("tasklist"));
	await pi.dispose();
});

test("on the card, a long goal fills the rows beside the list and ends in an ellipsis", async (t) => {
	const condition = Array.from({ length: 100 }, (_, i) => `idea${i}`).join(" ");
	(globalThis as any)[Symbol.for("pi-goal-loop.goal")] = () => ({ condition, usage: "1m" });
	t.after(() => delete (globalThis as any)[Symbol.for("pi-goal-loop.goal")]);
	const pi = await startPi({ extensions, replies: [write(...Array.from({ length: 12 }, (_, i): [string, string] => [`Step ${i}`, i ? "pending" : "in_progress"]))] });
	await pi.session.prompt("go");
	pi.ui.widgets.get("tasklist").handleMouse({ type: "click", button: "left", x: 98, y: 0 });
	const view = await until(() => pi.ui.open?.component);
	const right = plain(view.render(100)).slice(2, 14).map((line: string) => line.split("│")[2].trim());
	// 12 rows: the heading, 10 lines of the goal and its usage
	assert.equal(right[0], "Goal");
	assert.ok(right[10].startsWith("idea") && right[10].endsWith("…"), right[10]);
	assert.equal(right[11], "1m");
	assert.ok(right.slice(1, 11).join(" ").length > 400);
	// A short goal is shown whole
	(globalThis as any)[Symbol.for("pi-goal-loop.goal")] = () => ({ condition: "make it faster", usage: "1m" });
	assert.deepEqual(plain(view.render(100)).slice(2, 5).map((line: string) => line.split("│")[2].trim()), ["Goal", "make it faster", "1m"]);
	view.handleInput("\x1b");
	await until(() => pi.ui.widget("tasklist"));
	await pi.dispose();
});

test("while pi-goal-loop has a goal set, Pi is asked for a list, the user's questions don't make it stale, and finished items stay, also when a new list or a restart leaves them out", async (t) => {
	(globalThis as any)[Symbol.for("pi-goal-loop.active")] = () => true;
	t.after(() => delete (globalThis as any)[Symbol.for("pi-goal-loop.active")]);
	const seen: string[] = [];
	const reply = (message: ReturnType<typeof fauxAssistantMessage>) => (context: any) => (seen.push(JSON.stringify(context.messages.at(-1).content)), message);
	const pi = await startPi({
		extensions,
		replies: [
			reply(fauxAssistantMessage(fauxToolCall("todo", { todos: [{ content: "Try a regex", status: "completed", result: "2x faster" }] }))),
			fauxAssistantMessage("Done with that."),
			...["Still 2x.", "Yes.", "Next up."].map((text) => reply(fauxAssistantMessage(text))),
			fauxAssistantMessage(fauxToolCall("todo", { todos: [{ content: "Try a C extension", status: "in_progress" }] })),
			fauxAssistantMessage("Started on C."),
		],
	});
	await pi.session.prompt("make it faster");
	assert.match(seen[0], /A goal is set and you have no todo list/);
	for (const question of ["progress?", "anything else?", "go on"]) await pi.session.prompt(question);
	assert.match(seen.at(-1)!, /Everything on it is done but the goal isn't met yet.*✓ Try a regex → 2x faster/);
	assert.deepEqual(tasks(pi), ["● Tasks ━━━━━━━━━━━━━━━━ 1/1"]);
	// After a restart pi-goal-loop may not have restored its goal yet, so the finished list reads it from the session
	const active = (globalThis as any)[Symbol.for("pi-goal-loop.active")];
	delete (globalThis as any)[Symbol.for("pi-goal-loop.active")];
	pi.session.sessionManager.appendCustomEntry("goal", { condition: "make it faster" });
	await pi.session.reload();
	assert.deepEqual(tasks(pi), ["● Tasks ━━━━━━━━━━━━━━━━ 1/1"]);
	(globalThis as any)[Symbol.for("pi-goal-loop.active")] = active;
	await pi.session.prompt("try the next idea");
	assert.deepEqual(tasks(pi), ["● Tasks ━━━━━━━━──────── 1/2", "  ├ ✓ 1 done", "  └ ◐ Try a C extension"]);
	await pi.dispose();
});

test("with pi-goal-loop, a goal gets a list, Pi is sent back with its finished items kept, and once the goal is met the list goes at the next prompt", async () => {
	const seen: string[] = [];
	const reply = (message: ReturnType<typeof fauxAssistantMessage>) => (context: any) => (seen.push(JSON.stringify(context.messages.at(-1).content)), message);
	const pi = await startPi({
		extensions: [...extensions, "packages/pi-goal-loop/extensions/goal-loop.ts"],
		replies: [
			reply(fauxAssistantMessage(fauxToolCall("todo", { todos: [{ content: "Try a regex", status: "completed", result: "2x faster" }], summary: "Regex 2x." }))),
			fauxAssistantMessage("Regex is 2x faster."),
			fauxAssistantMessage("NOT MET: a C extension wasn't tried."),
			reply(fauxAssistantMessage(fauxToolCall("todo", { todos: [{ content: "Try a C extension", status: "completed", result: "10x faster" }] }))),
			fauxAssistantMessage("C is 10x faster."),
			fauxAssistantMessage("MET: both were tried."),
			fauxAssistantMessage("Hi."),
		],
	});
	await pi.command("/goal both a regex and a C extension were tried");
	await until(() => pi.session.messages.some((m: any) => m.customType === "goal" && String(m.content).startsWith("Goal met")) && !pi.session.isStreaming);
	assert.match(seen[0], /Goal: both a regex.*A goal is set and you have no todo list/);
	assert.match(seen[1], /Goal not met yet.*Everything on it is done but the goal isn't met yet.*✓ Try a regex → 2x faster.*Your summary: Regex 2x\./);
	assert.deepEqual(tasks(pi), ["● Tasks ━━━━━━━━━━━━━━━━ 2/2"]);
	await pi.session.prompt("hi");
	assert.equal(pi.ui.widget("tasklist"), undefined);
	await pi.dispose();
});

test("the lines above the input keep one order however they update, with the task list nearest the input", async () => {
	const pi = await startPi({
		extensions: [...extensions, "packages/pi-goal-loop/extensions/goal-loop.ts", "packages/pi-background/extensions/background.ts"],
		replies: [write(["Add the parser", "in_progress"]), fauxAssistantMessage("Started."), fauxAssistantMessage("STUCK: it needs your test data.")],
	});
	// The goal line is set again after the list, on every reply and when it pauses, and the list moves back under it
	await pi.command("/goal the parser works");
	await until(() => pi.ui.widget("goal")?.[0]?.includes("paused"));
	const shown = () => [...pi.ui.widgets.keys()].filter((key) => pi.ui.widget(key)?.length);
	assert.deepEqual(shown(), ["goal", "tasklist"]);
	// and folding the list survives the lines being set again
	pi.ui.widgets.get("tasklist").handleMouse({ type: "click", button: "left", x: 90, y: 0 });
	await pi.command("/goal");
	assert.equal(tasks(pi)!.length, 1);
	await pi.dispose();
});
