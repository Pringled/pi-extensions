import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall, startPi, until } from "../../../test/harness.mts";

const extensions = ["packages/pi-tasklist/extensions/tasklist.ts"];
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
	// Right after the todo call its result shows the list, then the next requests carry it until it's done
	assert.doesNotMatch(seen[0], /Your todo list/);
	assert.match(seen[1], /Your todo list.*◐ Add the parser \(in progress\).*○ Write tests/);
	assert.doesNotMatch(seen[2], /Your todo list/);
	// A finished list goes once Pi has replied
	assert.equal(pi.ui.widget("tasklist"), undefined);
	await pi.dispose();
});

test("going back in the tree brings back the list as it was at that point, and clicks unfold done items or fold the list", async () => {
	const pi = await startPi({
		extensions,
		replies: [write(["Add the parser", "in_progress"], ["Write tests", "pending"]), fauxAssistantMessage("Started."), write(["Add the parser", "completed"], ["Write tests", "in_progress"]), fauxAssistantMessage("Halfway.")],
	});
	await pi.session.prompt("start");
	await pi.session.prompt("go on");
	assert.deepEqual(pi.ui.widget("tasklist"), ["● Tasks ━━━━━━━━──────── 1/2", "  ├─ ✓ 1 done", "  └─ ◐ Write tests"]);
	// Clicking the done count shows them
	pi.ui.widgets.get("tasklist").handleMouse({ type: "click", button: "left", x: 0, y: 1 });
	assert.deepEqual(pi.ui.widget("tasklist"), ["● Tasks ━━━━━━━━──────── 1/2", "  ├─ ✓ Add the parser", "  └─ ◐ Write tests"]);
	// and clicking a done item folds them back
	pi.ui.widgets.get("tasklist").handleMouse({ type: "click", button: "left", x: 0, y: 1 });
	assert.deepEqual(pi.ui.widget("tasklist"), ["● Tasks ━━━━━━━━──────── 1/2", "  ├─ ✓ 1 done", "  └─ ◐ Write tests"]);
	const started = (pi.session.sessionManager.getEntries() as any[]).find((e) => e.type === "message" && e.message.role === "assistant" && JSON.stringify(e.message.content).includes("Started."));
	await pi.session.navigateTree(started.id);
	assert.deepEqual(pi.ui.widget("tasklist"), ["● Tasks ──────────────── 0/2", "  ├─ ◐ Add the parser", "  └─ ○ Write tests"]);
	// A click folds it into one line with the item in progress
	pi.ui.widgets.get("tasklist").handleMouse({ type: "click", button: "left", x: 0, y: 0 });
	assert.deepEqual(pi.ui.widget("tasklist"), ["● Tasks ──────────────── 0/2 · ◐ Add the parser"]);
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
