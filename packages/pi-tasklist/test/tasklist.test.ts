import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall, plain, startPi, until } from "../../../test/harness.mts";

const extensions = ["packages/pi-tasklist/extensions/tasklist.ts"];
// The list without the empty line below it
const tasks = (pi: any) => (pi.ui.widget("tasklist") as string[] | undefined)?.slice(0, -1);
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
			write(["Add the login page", "in_progress"], ["Write tests", "pending"]),
			reply(fauxAssistantMessage(fauxToolCall("bash", { command: "echo login" }))),
			reply(write(["Add the login page", "completed"], ["Write tests", "completed"])),
			reply(fauxAssistantMessage("Done.")),
		],
	});
	await pi.session.prompt("add a login page with tests");
	// A todo result is one line, and every request carries the list until it's done
	assert.match(seen[0], /Saved: 0 of 2 done\..*Your todo list.*● Add the login page \(in progress\).*○ Write tests/);
	assert.match(seen[1], /Your todo list.*● Add the login page \(in progress\).*○ Write tests/);
	assert.doesNotMatch(seen[2], /Your todo list/);
	// A finished list goes once Pi has replied
	assert.equal(pi.ui.widget("tasklist"), undefined);
	await pi.dispose();
});

test("a todo call on its own is told to come with the next tool call instead, and one that does isn't", async () => {
	const results: string[][] = [];
	const reply = (message: ReturnType<typeof fauxAssistantMessage>) => (context: any) => {
		results.push(context.messages.filter((m: any) => m.role === "toolResult" && m.toolName === "todo").map((m: any) => m.content[0].text));
		return message;
	};
	const pi = await startPi({
		extensions,
		replies: [
			write(["Add the login page", "in_progress"], ["Write tests", "pending"]),
			reply(fauxAssistantMessage([fauxToolCall("todo", { update: [{ item: 1, status: "completed" }, { item: 2, status: "in_progress" }] }), fauxToolCall("bash", { command: "echo tests" })])),
			reply(fauxAssistantMessage("Done.")),
		],
	});
	await pi.session.prompt("add a login page with tests");
	assert.match(results[0][0], /^Saved: 0 of 2 done\. Next time, send the update in the same response as your next tool call/);
	assert.equal(results[1][1], "Saved: 1 of 2 done.");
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
	assert.match(seen[1], /1\. ✓ Step 1 → fine\\n2\. ● Step 2 \(in progress\)\\n3\. ○ Step 3.*7\. ○ Step 7\\n8\. ○ Step 9/);
	// A wrong number changes nothing
	assert.match(seen[2], /There's no item 12: the list has 8\. Nothing was changed\./);
	// Of seven finished items Pi sees the last five, with their numbers
	assert.match(seen[3], /2 earlier finished items not shown\\n3\. ✓ Step 3.*7\. ✓ Step 7\\n8\. ○ Step 9/);
	assert.doesNotMatch(seen[3], /Step 1|Step 2/);
	await pi.dispose();
});

test("an update can clear an item's outdated result", async () => {
	const pi = await startPi({ extensions, replies: [
		fauxAssistantMessage(fauxToolCall("todo", { todos: [{ content: "Check the build", status: "in_progress", result: "failed before retry" }] })),
		fauxAssistantMessage(fauxToolCall("todo", { update: [{ item: 1, result: "" }] })),
		fauxAssistantMessage("Retrying."),
	] });
	await pi.session.prompt("retry the build");
	const result: any = pi.session.messages.filter((m: any) => m.role === "toolResult" && m.toolName === "todo").at(-1);
	assert.equal(result.details.todos[0].result, "");
	await pi.dispose();
});

test("going back in the tree brings back the list as it was at that point, a long list shows only the next few items, and clicks unfold them or fold the list", async () => {
	const pending = ["Write tests", "Add docs", "Benchmark", "Profile", "Release"].map((item): [string, string] => [item, "pending"]);
	const pi = await startPi({
		extensions,
		replies: [write(["Add the login page", "in_progress"], ...pending), fauxAssistantMessage("Started."), write(["Add the login page", "completed"], ["Write tests", "in_progress"], ...pending.slice(1)), fauxAssistantMessage("Going.")],
	});
	const click = (x: number, y: number) => pi.ui.widgets.get("tasklist").handleMouse({ type: "click", button: "left", x, y });
	await pi.session.prompt("start");
	await pi.session.prompt("go on");
	// Done items are only in the count, and a single item isn't folded into "1 more"
	assert.deepEqual(tasks(pi), ["▾ Tasks  1 of 6 done", "  ├ ● Write tests", "  ├ ○ Add docs", "  ├ ○ Benchmark", "  ├ ○ Profile", "  └ ○ Release"]);
	// A click on the count unfolds the done items in place, and a click on one of those folds them back
	click(9, 0);
	assert.equal(tasks(pi)![1], "  ├ ✓ Add the login page");
	click(0, 1);
	assert.equal(tasks(pi)![1], "  ├ ● Write tests");
	const started = (pi.session.sessionManager.getEntries() as any[]).find((e) => e.type === "message" && e.message.role === "assistant" && JSON.stringify(e.message.content).includes("Started."));
	await pi.session.navigateTree(started.id);
	assert.deepEqual(tasks(pi), ["▾ Tasks  0 of 6 done", "  ├ ● Add the login page", "  ├ ○ Write tests", "  ├ ○ Add docs", "  ├ ○ Benchmark", "  └ ○ 2 more"]);
	// and so does "○ 2 more"
	click(0, 5);
	assert.deepEqual(tasks(pi)!.slice(5), ["  ├ ○ Profile", "  └ ○ Release"]);
	click(0, 6);
	assert.equal(tasks(pi)![5], "  └ ○ 2 more");
	// A click on any other item does nothing. ▾ folds the list into one line with the item in progress, and ▸ shows it again
	assert.equal(click(0, 1), undefined);
	click(0, 0);
	assert.deepEqual(tasks(pi), ["▸ Tasks  0/6  ● Add the login page"]);
	click(0, 0);
	assert.equal(tasks(pi)!.length, 6);
	// and the title opens the card, which goes back to the list as it was
	click(4, 0);
	const card = await until(() => pi.ui.open?.component);
	card.handleMouse({ type: "click", button: "left", x: 5, y: 0 });
	assert.equal((await until(() => tasks(pi))).length, 6);
	await pi.dispose();
});

test("the task card fits a short terminal and pages through its items", async (t) => {
	const pi = await startPi({ extensions, replies: [write(...Array.from({ length: 8 }, (_, i): [string, string] => [`Step ${i + 1}`, "pending"])), fauxAssistantMessage("Started.")] });
	await pi.session.prompt("start");
	pi.ui.tui.terminal.rows = 7;
	const showing = pi.command("/tasks");
	t.after(async () => { pi.ui.open?.component.handleInput("\x1b"); await showing; await pi.dispose(); });
	const card = await until(() => pi.ui.open?.component);
	assert.ok(card.render(60).length <= 7);
	for (let i = 0; i < 3; i++) { card.handleInput("\x1b[6~"); card.render(60); }
	assert.ok(plain(card.render(60)).some((line) => line.includes("Step 8")));
	card.handleInput("\x1b");
	await showing;
});

test("a list Pi leaves alone for two of the user's prompts goes away, and doesn't come back when the session is reloaded", async () => {
	const seen: string[] = [];
	const reply = (text: string) => (context: any) => (seen.push(JSON.stringify(context.messages.at(-1).content)), fauxAssistantMessage(text));
	const pi = await startPi({
		extensions,
		replies: [write(["Add the login page", "in_progress"]), fauxAssistantMessage("Started."), ...["Still on it.", "Halfway.", "Nearly."].map(reply), fauxAssistantMessage("4."), fauxAssistantMessage("Python 3.12."), fauxAssistantMessage("Hi.")],
	});
	await pi.session.prompt("start");
	// Runs that a background job or a goal starts aren't the user's prompts, and their messages carry the list too
	for (let i = 0; i < 3; i++) await pi.session.sendCustomMessage({ customType: "background-job", content: "bg1: still running", display: true }, { triggerTurn: true });
	await until(() => seen.length === 3 && !pi.session.isStreaming);
	assert.ok(pi.ui.widget("tasklist"));
	assert.match(seen[2], /bg1: still running.*Your todo list.*● Add the login page/);
	await pi.session.prompt("what's 2 + 2?");
	await pi.session.prompt("which python is this?");
	assert.ok(pi.ui.widget("tasklist"));
	await pi.session.prompt("hi");
	assert.equal(pi.ui.widget("tasklist"), undefined);
	await pi.session.reload();
	assert.equal(pi.ui.widget("tasklist"), undefined);
	await pi.dispose();
});

test("finished items keep their result, which Pi sees on every request and a click on the title shows on a card", async () => {
	const seen: string[] = [];
	const todos: Record<string, string>[] = [
		{ content: "Set up the project", status: "completed", result: "builds in 40s" },
		{ content: "Add the login page", status: "in_progress" },
		{ content: "Write the docs", status: "pending" },
	];
	const pi = await startPi({
		extensions,
		replies: [
			fauxAssistantMessage(fauxToolCall("todo", { todos })),
			fauxAssistantMessage(fauxToolCall("todo", { todos })),
			fauxAssistantMessage("Working on the login page."),
			(context: any) => (seen.push(JSON.stringify(context.messages.at(-1).content)), fauxAssistantMessage("Started the login page.")),
		],
	});
	await pi.session.prompt("build the app");
	await pi.session.prompt("go on");
	assert.match(seen[0], /✓ Set up the project → builds in 40s/);

	pi.ui.widgets.get("tasklist").handleMouse({ type: "click", button: "left", x: 4, y: 0 });
	const view = await until(() => pi.ui.open?.component);
	assert.equal(pi.ui.widget("tasklist"), undefined);
	const wide = plain(view.render(100)).map((line: string) => line.trimEnd());
	// Without a goal beside it, the list and its results take the whole width, with no second column
	const rows = wide.slice(2, 6).map((line: string) => line.slice(1).trim());
	assert.deepEqual(rows.map((line: string) => line.replace(/\s*│$/, "")), ["✓ Set up the project", "builds in 40s", "● Add the login page", "○ Write the docs"]);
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
	pi.ui.widgets.get("tasklist").handleMouse({ type: "click", button: "left", x: 4, y: 0 });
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
	assert.deepEqual(tasks(pi), ["✓ Tasks  1 of 1 done"]);
	// After a restart pi-goal-loop may not have restored its goal yet, so the finished list reads it from the session
	const active = (globalThis as any)[Symbol.for("pi-goal-loop.active")];
	delete (globalThis as any)[Symbol.for("pi-goal-loop.active")];
	pi.session.sessionManager.appendCustomEntry("goal", { condition: "make it faster" });
	await pi.session.reload();
	assert.deepEqual(tasks(pi), ["✓ Tasks  1 of 1 done"]);
	(globalThis as any)[Symbol.for("pi-goal-loop.active")] = active;
	await pi.session.prompt("try the next idea");
	assert.deepEqual(tasks(pi), ["▾ Tasks  1 of 2 done", "  └ ● Try a C extension"]);
	await pi.dispose();
});

test("with pi-goal-loop, a goal gets a list, Pi is sent back with its finished items kept, and once the goal is met the list goes at the next prompt", async () => {
	const seen: string[] = [];
	const reply = (message: ReturnType<typeof fauxAssistantMessage>) => (context: any) => (seen.push(JSON.stringify(context.messages.at(-1).content)), message);
	const pi = await startPi({
		extensions: [...extensions, "packages/pi-goal-loop/extensions/goal-loop.ts"],
		replies: [
			reply(fauxAssistantMessage(fauxToolCall("todo", { todos: [{ content: "Try a regex", status: "completed", result: "2x faster" }] }))),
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
	assert.match(seen[1], /Goal not met yet.*Everything on it is done but the goal isn't met yet.*✓ Try a regex → 2x faster/);
	assert.deepEqual(tasks(pi), ["✓ Tasks  2 of 2 done"]);
	await pi.session.prompt("hi");
	assert.equal(pi.ui.widget("tasklist"), undefined);
	await pi.dispose();
});

test("the lines above the input keep one order however they update, with the task list nearest the input", async () => {
	const pi = await startPi({
		extensions: [...extensions, "packages/pi-goal-loop/extensions/goal-loop.ts", "packages/pi-background/extensions/background.ts"],
		replies: [write(["Add the login page", "in_progress"]), fauxAssistantMessage("Started."), fauxAssistantMessage("STUCK: it needs your test data.")],
	});
	// The goal line is set again after the list, on every reply and when it pauses, and the list moves back under it
	await pi.command("/goal the login page works");
	await until(() => pi.ui.widget("goal")?.[0]?.includes("paused"));
	const shown = () => [...pi.ui.widgets.keys()].filter((key) => pi.ui.widget(key)?.length);
	assert.deepEqual(shown(), ["goal", "tasklist"]);
	// and folding the list survives the lines being set again
	pi.ui.widgets.get("tasklist").handleMouse({ type: "click", button: "left", x: 0, y: 0 });
	await pi.command("/goal");
	assert.equal(tasks(pi)!.length, 1);
	await pi.dispose();
});
