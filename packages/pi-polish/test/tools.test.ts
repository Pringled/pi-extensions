import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxToolCall, plain, shortenTimers, startPi, theme, until } from "../../../test/harness.mts";

const extensions = ["packages/pi-polish/extensions/tools.ts"];
type Pi = Awaited<ReturnType<typeof startPi>>;

/** How a tool row draws itself, as Pi would ask pi-polish for it. */
function row(pi: Pi, name: string, id: string, args: unknown, expanded = false) {
	const context = { toolCallId: id, args, expanded, invalidate() {}, executionStarted: true, argsComplete: true, isPartial: false, isError: false, cwd: pi.cwd, state: {}, showImages: false, lastComponent: undefined };
	return pi.runner.resolveToolRenderers(name, () => undefined)!.renderCall!(args, theme, context as any);
}
const click = (component: any) => component.handleMouse({ type: "click", button: "left", x: 0, y: 0 });

test("the summary row names what failed and the job it started, and opens a JSON answer as readable lines", async () => {
	const pi = await startPi({ extensions });
	await new Promise((resolve) => setTimeout(resolve, 0));
	const run = async (id: string, toolName: string, args: unknown, text: string, isError = false) => {
		await pi.runner.emit({ type: "tool_execution_start", toolCallId: id, toolName, args } as any);
		await pi.runner.emit({ type: "tool_execution_end", toolCallId: id, toolName, result: { content: [{ type: "text", text }] }, isError } as any);
	};
	await run("b1", "bash", { command: "false" }, "no", true);
	await run("m1", "mcp__code__find", { query: "q" }, JSON.stringify({ code: 'say("a")\n\tb' }));
	await run("j1", "bg_run", { command: "make" }, "Started bg7");
	const shown = (expanded: boolean) => plain(row(pi, "bash", "b1", { command: "false" }, expanded).render(120));
	const head = "● Ran 1 shell command, called 1 MCP tool, started bg7 · 1 failed";
	assert.deepEqual(shown(false), [head, "  $ false · no"]);
	assert.deepEqual(shown(true).slice(4, 9), ['  │   {', '  │     "code": "say("a")', '  │         b"', "  │   }", "  └ $ make"]);
	await run("m2", "mcp__code__find", { query: "q" }, '{"id": 9007199254740993}');
	assert.match(shown(true).join(), /: 9007199254740993\}/);
	await pi.dispose();
});

test("a running command shows its latest output after its name, which takes up to half the line", async () => {
	const pi = await startPi({ extensions });
	await new Promise((resolve) => setTimeout(resolve, 0));
	const command = "node train.js --epochs 20 --data data/orders.csv";
	await pi.runner.emit({ type: "tool_execution_start", toolCallId: "b1", toolName: "bash", args: { command } } as any);
	const below = (width: number) => plain(row(pi, "bash", "b1", { command }).render(width))[1];
	assert.equal(below(60), `  $ ${command}`);
	await pi.runner.emit({ type: "tool_execution_update", toolCallId: "b1", toolName: "bash", args: { command }, partialResult: { content: [{ type: "text", text: "epoch 1\nepoch 2\n" }] } } as any);
	assert.equal(below(120), `  $ ${command} · epoch 2`);
	assert.equal(below(60), "  $ node train.js --epochs 20… · epoch 2");
	await pi.dispose();
});

test("a shell command that only searches counts as a search, finding nothing isn't a failure, and a failure says why", async () => {
	const pi = await startPi({ extensions });
	await new Promise((resolve) => setTimeout(resolve, 0));
	const nothing = "(no output)\n\nCommand exited with code 1";
	for (const [command, text, ...expected] of [
		["rg -n 'a|b; c' src", nothing, "  Searched for 1 pattern"],
		["cd src && grep -rn x . 2>/dev/null | head -5", nothing, "  Searched for 1 pattern"],
		["rg x nowhere", "rg: nowhere: No such file\n\nCommand exited with code 2", "● Searched for 1 pattern · 1 failed", "  $ rg x nowhere · exited with code 2"],
		["rg x src && make", nothing, "● Ran rg x src && make · exited with code 1"],
		['rg "$(make)" src', nothing, '● Ran rg "$(make)" src · exited with code 1'],
		["pytest", "E   assert 1 == 2\nFAILED tests/a/test_b.py::test_c - assert 1 == 2\n1 failed\n\nCommand exited with code 1", "● Ran pytest · FAILED test_c - assert 1 == 2"],
	] as [string, string, ...string[]][]) {
		await pi.runner.emit({ type: "agent_start" });
		await pi.runner.emit({ type: "tool_execution_start", toolCallId: command, toolName: "bash", args: { command } } as any);
		await pi.runner.emit({ type: "tool_execution_end", toolCallId: command, toolName: "bash", result: { content: [{ type: "text", text }] }, isError: true } as any);
		assert.deepEqual(plain(row(pi, "bash", command, { command }).render(80)), expected);
	}
	await pi.dispose();
});

test("a lone command goes by its name, and test results show even when a pipe hides a failure", async () => {
	const pi = await startPi({ extensions });
	await new Promise((resolve) => setTimeout(resolve, 0));
	for (const [command, text, expected] of [
		["make", "built", "  Ran make"],
		["pytest | tail", "==== 1 failed, 11 passed in 2.1s ====", "  Ran pytest | tail · 1 failed, 11 passed"],
		["node --test", "ℹ pass 12\nℹ fail 0\nℹ todo 0", "  Ran node --test · 12 passed"],
		["ruff check", "Found 2 errors.", "  Ran ruff check · 2 errors"],
		[`echo ${"x".repeat(90)}`, "", `  Ran echo ${"x".repeat(34)}…`],
	]) {
		await pi.runner.emit({ type: "agent_start" });
		await pi.runner.emit({ type: "tool_execution_start", toolCallId: command, toolName: "bash", args: { command } } as any);
		await pi.runner.emit({ type: "tool_execution_end", toolCallId: command, toolName: "bash", result: { content: [{ type: "text", text }] }, isError: false } as any);
		assert.deepEqual(plain(row(pi, "bash", command, { command }).render(80)), [expected]);
	}
	await pi.dispose();
});

test("a failure goes quiet once the same command passes", async () => {
	const pi = await startPi({ extensions });
	await new Promise((resolve) => setTimeout(resolve, 0));
	await pi.runner.emit({ type: "agent_start" });
	const run = async (id: string, command: string, isError: boolean) => {
		await pi.runner.emit({ type: "tool_execution_start", toolCallId: id, toolName: "bash", args: { command } } as any);
		await pi.runner.emit({ type: "tool_execution_end", toolCallId: id, toolName: "bash", result: { content: [{ type: "text", text: isError ? "TypeError: x is undefined" : "fine" }] }, isError } as any);
	};
	const first = () => plain(row(pi, "bash", "a", { command: "pytest -q a.py" }).render(80));
	await run("a", "pytest -q a.py", true);
	assert.deepEqual(first(), ["● Ran pytest -q a.py · TypeError: x is undefined"]);
	await run("b", "pytest b.py", false);
	assert.equal(first()[0], "● Ran 2 shell commands · 1 failed");
	await run("c", "pytest a.py | tail", false);
	assert.deepEqual(first(), ["  Ran 3 shell commands · 1 failed"]);
	await pi.dispose();
});

test("with collapsePastToolCalls, the next message folds what an earlier turn did into one line that a click opens", async () => {
	for (const collapsePastToolCalls of [true, false]) {
		const pi = await startPi({ extensions, settings: { polish: { collapsePastToolCalls } } });
		const write = (id: string, path: string) => fauxToolCall("write", { path, content: "one\ntwo\n" }, { id });
		const calls = [fauxToolCall("bash", { command: "echo hi" }, { id: "b1" }), write("w1", "a.txt"), write("w2", "b.txt")];
		pi.faux.setResponses([fauxAssistantMessage(calls), fauxAssistantMessage("Done."), fauxAssistantMessage([write("w3", "c.txt")]), fauxAssistantMessage("Done.")]);
		const rows = () => [["b1", "bash"], ["w1", "write"], ["w2", "write"], ["w3", "write"]].map(([id, name]) => plain(row(pi, name, id, { path: `${id}.txt` }).render(80)));
		await pi.session.prompt("write two files");
		const before = rows().slice(0, 3);
		assert.deepEqual(before.map((lines) => lines.length), [1, 1, 1]);
		await pi.session.prompt("and another");
		if (collapsePastToolCalls) {
			assert.deepEqual(rows().slice(0, 3), [["▸ Wrote 2 files +4, ran 1 shell command"], [], []]);
			const first = row(pi, "bash", "b1", {});
			first.render(80);
			(first as any).handleMouse({ type: "click", button: "left", x: 0, y: 0, width: 80, height: 1 });
			assert.deepEqual(rows().slice(0, 3), [["▾ Wrote 2 files +4, ran 1 shell command", "", ...before[0]], before[1], before[2]]);
		} else assert.deepEqual(rows().slice(0, 3), before);
		assert.equal(rows()[3].length, 1);
		// Reopened, it's the same, and a message that steered the last run folds nothing
		pi.session.sessionManager.appendMessage({ role: "user", content: "go on", timestamp: 1 });
		const branch: any[] = pi.session.sessionManager.getBranch();
		pi.session.sessionManager.getBranch = () => branch.filter((_, i) => i !== branch.length - 2) as any;
		await pi.runner.emit({ type: "session_start", reason: "resume" } as any);
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.deepEqual([rows()[1].length, rows()[3][0].startsWith("▸")], [collapsePastToolCalls ? 0 : 1, false]);
		await pi.dispose();
	}
});

test("consecutive reads, commands and fetches fold into one summary row, which a click or ctrl+o opens", async () => {
	// pi-web-lookup's web_fetch joins the group too, and pi-tasklist's todo calls don't split it
	const server = createServer((_req, res) => res.writeHead(200, { "content-type": "text/plain" }).end("page"));
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
	const pi = await startPi({ extensions: [...extensions, "packages/pi-web-lookup/extensions/web-lookup.ts", "packages/pi-tasklist/extensions/tasklist.ts"] });
	writeFileSync(join(pi.cwd, "a.txt"), "alpha\n");
	writeFileSync(join(pi.cwd, "b.txt"), "beta\n");
	const calls = [
		fauxToolCall("read", { path: "a.txt" }, { id: "r1" }),
		fauxToolCall("read", { path: "b.txt" }, { id: "r2" }),
		fauxToolCall("todo", { todos: [{ content: "Look around", status: "in_progress" }] }, { id: "t1" }),
		fauxToolCall("bash", { command: "echo hi" }, { id: "b1" }),
		fauxToolCall("web_fetch", { url }, { id: "f1" }),
	];
	pi.faux.setResponses([fauxAssistantMessage(calls), fauxAssistantMessage("Done.")]);
	await pi.session.prompt("look around");
	const first = (expanded = false) => row(pi, "read", "r1", calls[0].arguments, expanded);

	assert.deepEqual(plain(first().render(80)), ["  Read 2 files, ran 1 shell command, fetched 1 page"]);
	assert.deepEqual(plain(row(pi, "read", "r2", calls[1].arguments).render(80)), []);
	assert.deepEqual(plain(row(pi, "bash", "b1", calls[3].arguments).render(80)), []);

	const tree = ["  Read 2 files, ran 1 shell command, fetched 1 page", "  ├ Read a.txt", "  │   alpha", "  ├ Read b.txt", "  │   beta", "  ├ $ echo hi", "  │   hi", `  └ Fetch ${url}`, "      page"];
	click(first());
	assert.deepEqual(plain(first().render(80)), tree);
	click(first());
	assert.deepEqual(plain(first().render(80)), ["  Read 2 files, ran 1 shell command, fetched 1 page"]);

	// ctrl+o opens every group, and a click still folds this one while it's on
	assert.deepEqual(plain(first(true).render(80)), tree);
	click(first(true));
	assert.deepEqual(plain(first(true).render(80)), ["  Read 2 files, ran 1 shell command, fetched 1 page"]);
	await pi.dispose();
	server.close();
});

test("a call that joins a finished group keeps its time counting", async (t) => {
	const pi = await startPi({ extensions });
	// pi-polish redraws once right after the start
	await new Promise((resolve) => setTimeout(resolve, 0));
	const emit = (type: string, toolCallId: string, toolName: string, args: unknown) => pi.runner.emit({ type, toolCallId, toolName, args, result: { content: [] }, isError: false } as any);
	await emit("tool_execution_start", "r1", "read", { path: "a.txt" });
	await emit("tool_execution_end", "r1", "read", { path: "a.txt" });
	await emit("tool_execution_start", "b1", "bash", { command: "make" });
	const later = Date.now() + 30_000;
	t.mock.method(Date, "now", () => later);
	assert.match(plain(row(pi, "read", "r1", { path: "a.txt" }).render(80))[0], / 30s$/);
	await emit("tool_execution_end", "b1", "bash", { command: "make" });
	await pi.dispose();
});

test("a call that's stopped with escape isn't a failure, and a failed edit says so", async () => {
	const pi = await startPi({ extensions, mode: "print" });
	const shows = (tool: string, text: string) => {
		const context = { toolCallId: "s1", args: { path: "a.py" }, expanded: false, isError: true, isPartial: false, executionStarted: true, cwd: pi.cwd, state: {}, invalidate() {} } as any;
		const renderers = pi.runner.resolveToolRenderers(tool, () => undefined)!;
		const header = renderers.renderCall!(context.args, theme, context);
		const body = renderers.renderResult!({ content: [{ type: "text", text }] } as any, { expanded: false, isPartial: false }, theme, context).render(60);
		return [...plain(header.render(60)), ...plain(body)].map((line) => line.trimEnd());
	};
	assert.deepEqual(shows("write", "Operation aborted"), ["  Stopped writing a.py"]);
	assert.deepEqual(shows("edit", "Text not found"), ["● Couldn't edit a.py", "  └ Text not found"]);
	await pi.dispose();
});

test("a shell command that's stopped with escape is dim", async () => {
	const pi = await startPi({ extensions });
	const command = "sleep 20";
	pi.faux.setResponses([fauxAssistantMessage(fauxToolCall("bash", { command }, { id: "b1" }))]);
	const run = pi.session.prompt("go");
	await new Promise((resolve) => setTimeout(resolve, 400));
	await pi.session.abort();
	await run;
	assert.deepEqual(plain(row(pi, "bash", "b1", { command }).render(80)), ["  Ran sleep 20 · stopped"]);
	await pi.dispose();
});

test("a click on the failed count opens only the calls that failed, and one on the rest of the line all of them", async () => {
	const calls = ["echo one", "echo oops; exit 1", "echo two"].map((command, i) => fauxToolCall("bash", { command }, { id: `b${i}` }));
	const pi = await startPi({ extensions, replies: [fauxAssistantMessage(calls), fauxAssistantMessage("Done.")] });
	await pi.session.prompt("run them");
	const first = () => row(pi, "bash", "b0", calls[0].arguments);
	const shows = () => plain(first().render(80)).filter((line) => /[├└].*\$ /.test(line)).map((line) => line.split("$ ")[1]);
	const head = "● Ran 3 shell commands · 1 failed";
	const clickAt = (x: number, y = 0) => (first() as any).handleMouse({ type: "click", button: "left", x, y });
	const [failed, rest] = [head.indexOf("1 failed"), 5];
	const all = ["echo one", "echo oops; exit 1", "echo two"];

	assert.deepEqual(plain(first().render(80)), [head, "  $ echo oops; exit 1 · exited with code 1"]);
	for (const [x, shown] of [[failed, [all[1]]], [rest, all], [failed, [all[1]]], [failed, []], [rest, all], [rest, []]] as const) {
		clickAt(x);
		assert.deepEqual(shows(), shown);
	}
	clickAt(rest, 1);
	assert.deepEqual(shows(), [all[1]]);
	clickAt(rest, 1);
	assert.deepEqual(shows(), []);
	// Only the latest turn says why
	pi.faux.setResponses([fauxAssistantMessage("Hi.")]);
	await pi.session.prompt("thanks");
	assert.deepEqual(plain(first().render(80)), [head]);
	await pi.dispose();
});

test("with pi-background, starting and checking jobs joins the summary row, and opening it shows each command", async () => {
	const pi = await startPi({ extensions: [...extensions, "packages/pi-background/extensions/background.ts"] });
	const calls = [
		fauxToolCall("bash", { command: "echo hi" }, { id: "b1" }),
		fauxToolCall("bg_run", { command: "echo trained", name: "train" }, { id: "j1" }),
		fauxToolCall("bg_status", { id: "bg1" }, { id: "s1" }),
	];
	pi.faux.setResponses([fauxAssistantMessage(calls), fauxAssistantMessage("Started.")]);
	await pi.session.prompt("train it");
	const first = () => plain(row(pi, "bash", "b1", calls[0].arguments).render(80));
	assert.deepEqual(first(), ['  Ran 1 shell command, started "train", checked 1 background job']);
	assert.deepEqual(plain(row(pi, "bg_run", "j1", calls[1].arguments).render(80)), []);
	click(row(pi, "bash", "b1", calls[0].arguments));
	assert.deepEqual(first().filter((line) => line.includes("$ ")), ["  ├ $ echo hi", "  ├ $ echo trained"]);
	await pi.dispose();
});

test("an edit shows what changed as a diff under the row", async () => {
	const pi = await startPi({ extensions });
	writeFileSync(join(pi.cwd, "app.py"), "print('hello')\nprint('done')\n");
	const args = { path: "app.py", edits: [{ oldText: "hello", newText: "bye" }] };
	pi.faux.setResponses([fauxAssistantMessage(fauxToolCall("edit", args, { id: "e1" })), fauxAssistantMessage("Edited.")]);
	await pi.session.prompt("edit it");
	const result = pi.session.messages.find((m: any) => m.role === "toolResult");
	const renderers = pi.runner.resolveToolRenderers("edit", () => undefined)!;
	const context = { toolCallId: "e1", args, expanded: false, isError: false, isPartial: false, executionStarted: true, state: {}, invalidate() {} };

	const header = renderers.renderCall!(args, theme, context as any);
	assert.deepEqual(plain(header.render(80)), ["  Editing app.py"]);
	const raw = renderers.renderResult!(result as any, { expanded: false, isPartial: false }, theme, context as any).render(80);
	const lines = plain(raw);
	assert.deepEqual(plain(header.render(80)), ["  Edited app.py  +1 -1"]);
	// Pi's mark for skipped lines isn't colored as code, unlike a line of code that is the same three dots
	const skipped = renderers.renderResult!({ content: [], details: { diff: "+1 x\n 2 ...\n   ..." } } as any, { expanded: true, isPartial: false }, theme, { ...context, state: {} } as any).render(80);
	assert.deepEqual(skipped.slice(1).map((line) => line.includes("\x1b[38;2;")), [true, false]);
	// A new file is plain code: its lines have no background
	const written = pi.runner.resolveToolRenderers("write", () => undefined)!.renderResult!({ content: [] } as any, { expanded: false, isPartial: false }, theme, { ...context, args: { path: "new.py", content: "x = 1\n" }, state: {} } as any).render(80);
	assert.deepEqual(plain(written).map((line) => line.trim()), ["1 + x = 1"]);
	assert.doesNotMatch(written[0], /\x1b\[48;/);
	// A long path loses the start of its folder, never the file's name or the counts, and keeps its own kind of slash
	const long = renderers.renderCall!({ path: String.raw`C:\some\long\folder\app.py` }, theme, context as any);
	assert.deepEqual(plain(long.render(38)), [String.raw`  Edited …\long\folder\app.py  +1 -1`]);
	assert.deepEqual(plain(long.render(24)), [String.raw`  Edited …\app.py  +1 -1`]);
	// Removed lines get a red background and added ones a green one
	const [removed, added] = [raw[0], raw[1]].map((line) => /\x1b\[48;2;(\d+);(\d+)/.exec(line)!.slice(1).map(Number));
	assert.ok(removed[0] > removed[1] + 20 && added[1] > added[0] + 20, `${removed} ${added}`);
	// Text that was only removed is marked as one piece, also when the character next to it appears twice
	const slice = renderers.renderResult!({ content: [], details: { diff: "-1 for v in values[1:]:\n+1 for v in values:" } } as any, { expanded: false, isPartial: false }, theme, { ...context, state: {} } as any).render(80);
	const band = /^\x1b\[48;[\d;]*m/.exec(slice[0])![0];
	const marked = [...slice[0].matchAll(/(\x1b\[48;[\d;]*m)(.*?)(?=\x1b\[48;)/g)].filter(([, bg]) => bg !== band);
	assert.deepEqual(plain(marked.map(([, , text]) => text)), ["[1:]"]);
	assert.deepEqual(lines.map((line) => line.trim()), ["1 - print('hello')", "1 + print('bye')"]);
	await pi.dispose();
});

test("an edit shows each place it changed under the function it's in, and says what is hidden until it's opened", async () => {
	const pi = await startPi({ extensions, mode: "print" });
	const numbered = (from: number, to: number, sign: string, name = "x") => Array.from({ length: to - from + 1 }, (_, i) => `${sign}${String(from + i).padStart(2)} ${name}${from + i}`);
	const shows = (tool: string, lines: string[], expanded = false, path = "a.py") => {
		const [args, details] = tool === "write" ? [{ path, content: lines.join("\n") }, {}] : [{ path }, { diff: lines.join("\n") }];
		const context = { toolCallId: "e1", args, expanded, isError: false, isPartial: false, executionStarted: true, cwd: pi.cwd, state: {}, invalidate() {} };
		const renderers = pi.runner.resolveToolRenderers(tool, () => undefined)!;
		const header = renderers.renderCall!(args, theme, context as any);
		const body = renderers.renderResult!({ content: [], details } as any, { expanded, isPartial: false }, theme, context as any).render(80);
		return [plain(header.render(80))[0].split(`${path}  `)[1], ...plain(body).map((line) => line.trim())];
	};

	const places = [
		"  1 import csv", "+ 2 import sys", "  2 ", "   ...",
		"  5 def load(path):", "  6     rows = read(path)", "- 7     return rows", "+ 8     return rows or []", "  8 ", "   ...",
		" 20     b = 2", " 21     c = 3", "+23     check(c)", " 22     d = 4", " 23     e = 5", " 24     f = 6", "+28     check(f)",
	];
	const shown = ["+4 -1", "1   import csv", "2 + import sys", "", "6   def load(path):", "7       rows = read(path)", "7 -     return rows", "8 +     return rows or []", ""];
	assert.deepEqual(shows("edit", places), [...shown, "22       c = 3", "23 +     check(c)", "24       d = 4", "", "26       f = 6", "28 +     check(f)"]);
	// A function that starts above the diff's own lines comes from the file, as long as that still matches. With one more
	// row, the code around the changes would hide the last one, so it's left out
	const file = ["import csv", "import sys", "", "", "", "def load(path):", "    rows = read(path)", "    return rows or []", "", ...Array(6).fill(""), "def report(", "    path,", "):", "    # Totals", "    a = 1", "    b = 2", "    c = 3", "    check(c)", "    d = 4", "    e = 5", "    f = 6", "", "    check(f)"];
	const matching = places.map((line) => ({ " 20     b = 2": " 20     b = 2", "+28     check(f)": "+27     check(f)" })[line] ?? line);
	file.splice(26, 1);
	writeFileSync(join(pi.cwd, "a.py"), file.join("\n"));
	assert.deepEqual(shows("edit", matching), [...shown.filter((line) => !line.includes("read(")), "16   def report(", "23 +     check(c)", "", "26       f = 6", "27 +     check(f)"]);
	writeFileSync(join(pi.cwd, "a.py"), "");
	// The code around a small change stops where its block does
	const branch = [" 1 def a(x):", " 2     if x:", " 3         b = 1", "-4         return b", "+4         return x", " 5     if y:", " 6         c = 2"];
	assert.deepEqual(shows("edit", branch).slice(1).map((line) => line.slice(0, 3).trim()), ["1", "2", "3", "4 -", "4 +"]);
	// Changes close together are one place, a new function names itself, and Markdown has headings
	assert.deepEqual(shows("edit", [" 1 a", "+ 2 b", " 2 ", "+ 4 c"]), ["+2", "1   a", "2 + b", "3", "4 + c"]);
	assert.deepEqual(shows("edit", [" 1 a", "+ 2 def b():", "+ 3     pass"]), ["+2", "2 + def b():", "3 +     pass"]);
	assert.deepEqual(shows("edit", ["+ 1 def b():", "+ 2     pass", "+ 3 ", "+ 4 c = 1"]), ["+4", "1 + def b():", "2 +     pass", "3 +", "4 + c = 1"]);
	// A function's name isn't repeated
	assert.deepEqual(shows("edit", ["- 1 def b():", "+ 1 def b(x):", "  2     a = 1", "  3     b = 2", "  4     c = 3", "+ 5     d = x"]).slice(3), ["", "4       c = 3", "5 +     d = x"]);
	assert.deepEqual(shows("edit", [" 1 # A", " 2 b", "- 3 c", "+ 3 d"], false, "a.md"), ["+1 -1", "1   # A", "3 - c", "3 + d"]);

	assert.deepEqual(shows("edit", ["  5     async save(x) {", "  6         a", "  7         b", "- 8         c", "+ 8         d"]).slice(1, 3), ["5       async save(x) {", "6           a"]);
	writeFileSync(join(pi.cwd, "a.md"), "## A\n```sh\n# new\n```\n");
	assert.deepEqual(shows("edit", [" 1 ## A", " 2 ```sh", "-3 # old", "+3 # new", " 4 ```"], false, "a.md").slice(1), ["1   ## A", "3 - # old", "3 + # new"]);
	// The end of a removed function keeps its name too
	assert.deepEqual(shows("edit", [...numbered(1, 12, "-"), "-13 function b() {", ...numbered(14, 18, "-", "    y"), "-19 }"]).slice(-5), ["⋯ 5 lines", "13 - function b() {", "⋯ 4 lines", "18 -     y18", "19 - }"]);

	assert.deepEqual(shows("edit", ["-1 ", "+1 "].map((sign, i) => `${sign}${"word ".repeat(13)}${i}`)).slice(1).map((line) => line.includes("…")), [false, false]);
	const json = ["-1 ", "+1 "].map((sign, i) => `${sign}{"k":"${"abc123".repeat(40)}${i}","z":1}`);
	assert.deepEqual(shows("edit", json).slice(1).map((line) => line.slice(-9)), ['30","z":1}', '31","z":1}'].map((end) => end.slice(-9)));

	// Every removed function is named, and lines left out are always marked
	const gone = ["a", "b", "c"].flatMap((name, i) => [`-${10 + i * 10} def ${name}():`, ...numbered(11 + i * 10, 18 + i * 10, "-", "    y")]);
	assert.deepEqual(shows("edit", gone).slice(1).filter((line) => /def|⋯/.test(line)), ["10 - def a():", "⋯ 4 lines", "20 - def b():", "⋯ 8 lines", "30 - def c():", "⋯ 6 lines"]);
	assert.deepEqual(shows("edit", ["+ 1 a", "  1 b", ...numbered(2, 30, "-")]).at(-1), "⋯ 20 lines");
	assert.equal(shows("edit", [...numbered(1, 9, "+"), "  1 b", ...numbered(2, 9, "-"), ...numbered(11, 30, "+")]).find((line) => /^⋯.*-/.test(line)), "⋯ 24 lines +18 -6");

	// A line added before a changed one doesn't hide which words changed
	const rows = pi.runner.resolveToolRenderers("edit", () => undefined)!.renderResult!({ content: [], details: { diff: "-1 def b(x):\n+1 @cached\n+2 def b(x, y):" } } as any, { expanded: false, isPartial: false }, theme, { args: {}, state: {} } as any).render(80);
	assert.deepEqual(rows.map((line) => new Set(line.match(/\x1b\[48;[\d;]*m/g)).size), [1, 1, 2]);

	// Nor does a changed indent stand out beside them
	const moved = pi.runner.resolveToolRenderers("edit", () => undefined)!.renderResult!({ content: [], details: { diff: "-1         f(x, 1)\n+1     f(x, 2)" } } as any, { expanded: false, isPartial: false }, theme, { args: {}, state: {} } as any).render(80);
	// The text in the second background color of a line, which marks its changed words
	const marked = (line: string) => {
		const parts = line.split(/(?=\x1b\[48;)/).map((part) => [/^\x1b\[48;[\d;]*m/.exec(part)?.[0], plain([part])[0]]);
		const [band] = parts.find(([color]) => color)!;
		return parts.filter(([color]) => color && color !== band).map(([, text]) => text);
	};
	assert.deepEqual(moved.map(marked), [["1"], ["2"]]);

	// A long line starts at its changed words, and wraps once it's opened
	const long = ["-1 ", "+1 "].map((sign, i) => `${sign}${"word ".repeat(30)}was ${i} here`);
	assert.deepEqual(shows("edit", long).slice(1).map((line) => /^1 . …word .* was \d here$/.test(line)), [true, true]);
	assert.deepEqual(shows("edit", long, true).slice(1).map((line) => line.includes("…")), Array(6).fill(false));

	// A long place shows its old and new start and the end of its new code, and later places are counted
	assert.equal(shows("edit", numbered(1, 15, "+")).length, 16);
	assert.deepEqual(shows("edit", [...numbered(1, 8, "-", "old"), ...numbered(1, 9, "+"), "+10 ", " 9 ", "10 ".padStart(4), " 11 ", "+14 y"]), [
		"+11 -8", "1 - old1", "2 - old2", "⋯ 6 lines", "1 + x1", "2 + x2", "3 + x3", "4 + x4", "5 + x5", "6 + x6", "7 + x7", "8 + x8", "9 + x9", "⋯ 1 more place +1",
	]);
	assert.deepEqual(shows("edit", numbered(1, 20, "-")).slice(-3), ["⋯ 9 lines", "19 - x19", "20 - x20"]);
	// The end keeps the name of its function
	const two = [...numbered(1, 12, "+"), "+13 def b():", ...numbered(14, 18, "+", "    y")];
	assert.deepEqual(shows("edit", two).slice(-6), ["7 + x7", "⋯ 5 lines", "13 + def b():", "⋯ 3 lines", "17 +     y17", "18 +     y18"]);
	assert.deepEqual([shows("edit", numbered(2, 30, "+"), true)[0], shows("edit", numbered(2, 30, "+"), true).length], ["+29", 30]);

	const body = numbered(1, 9, "").map((line) => line.trim());
	assert.deepEqual(shows("write", ["import os", "", "go()"]), ["+3", "1 + import os", "2 +", "3 + go()"]);
	assert.deepEqual(shows("write", ["import os", "", "@cached", "def run():", "", "    go()", ...body]), ["+15", "4 + def run():", "6 +     go()", "7 + 1 x1", "⋯ 12 lines hidden"]);
	// Or what's in it
	assert.deepEqual(shows("write", ["import os", "", "class A:", "    def b(self):", ...body, "    def c(self):"]).slice(1), ["3 + class A:", "4 +     def b(self):", "14 +     def c(self):", "⋯ 11 lines hidden"]);
	// A new text shows its headings, or its first lines, without numbers
	assert.deepEqual(shows("write", ["# A", "```sh", "# run", "```", ...body, "## B"], false, "a.md"), ["+14", "1   # A", "14   ## B", "⋯ 12 lines hidden"]);
	assert.deepEqual(shows("write", body, false, "a.txt"), ["+9", ...body.slice(0, 6).map((line, i) => `${i + 1}   ${line}`), "⋯ 3 lines hidden"]);
	assert.deepEqual(shows("write", ["# A", ...["B", "C", "D", "E"].map((name) => `### ${name}`), "text", "## F", "## G"], false, "a.md"), ["+8", "1   # A", "2   ### B", "3   ### C", "4   ### D", "7   ## F", "8   ## G", "⋯ 2 lines hidden"]);
	assert.deepEqual(shows("write", ["# A", "", "b"], false, "a.md"), ["+3", "1   # A", "3   b"]);
	const path = (expanded: boolean) => plain(row(pi, "write", "w1", { path: "/a/b/c/notes/new/ideas/d.md" }, expanded).render(80))[0].trim();
	assert.deepEqual([path(false), path(true)], ["Writing /…/notes/new/ideas/d.md", "Writing /a/b/c/notes/new/ideas/d.md"]);
	assert.deepEqual(shows("write", ["<!doctype html>", "<head>", "<title>A</title>", ...body, "<h1>B</h1>"], false, "a.html").slice(1), ["3 + <title>A</title>", "13 + <h1>B</h1>", "⋯ 11 lines hidden"]);
	assert.deepEqual(shows("write", ["class A {", "  on<K extends keyof B>(key: K): this {", ...body], false, "a.ts").slice(1, 3), ["1 + class A {", "2 +   on<K extends keyof B>(key: K): this {"]);
	const imports = ["#!/usr/bin/env python3", '"""Makes a plot.', "", 'From a file."""', "import csv", "from os import (", "    path,", ")", "", "# The input", "rows = 1", "a = 2", "b = 3", "c = 4"];
	assert.deepEqual(shows("write", imports), ["+14", "11 + rows = 1", "12 + a = 2", "13 + b = 3", "⋯ 11 lines hidden"]);
	const short = ["/*", "Makes a plot.", "*/", ...Array.from({ length: 8 }, (_, i) => `import "${i}";`), "run();"];
	assert.deepEqual(shows("write", short, false, "a.js"), ["+12", "12 + run();", "⋯ 11 lines hidden"]);
	assert.deepEqual(shows("write", ["", "type git", "", ...body]).slice(1, 3), ["2 + type git", "4 + 1 x1"]);
	await pi.dispose();
});

test("a file that's written over shows what changed, or what's in it when little is left of the old one", async () => {
	const old = ["import os", "", "def load(path):", "    rows = []", "    return rows", "", "def save(path):", "    pass"];
	const write = (path: string, lines: string[]) => fauxAssistantMessage(fauxToolCall("write", { path, content: lines.join("\n") }, { id: `${path}-${lines.length}` }));
	const other = Array.from({ length: 12 }, (_, i) => [`def f${i}():`, `    return ${i}`]).flat();
	const pi = await startPi({ extensions, replies: [write("a.py", old), write("a.py", old.map((line, i) => (i === 4 ? "    return rows or []" : line))), write("a.py", other), fauxAssistantMessage("ok")] });
	await pi.session.prompt("go");
	const shown = pi.session.messages.filter((m: any) => m.role === "toolResult").map((result: any) => {
		const args = (pi.session.messages.flatMap((m: any) => (m.role === "assistant" ? m.content : [])).find((c: any) => c.id === result.toolCallId) as any).arguments;
		const context = { toolCallId: result.toolCallId, args, expanded: false, isError: false, isPartial: false, executionStarted: true, cwd: pi.cwd, state: {}, invalidate() {} } as any;
		const renderers = pi.runner.resolveToolRenderers("write", () => undefined)!;
		const header = renderers.renderCall!(args, theme, context);
		const body = renderers.renderResult!(result, { expanded: false, isPartial: false }, theme, context).render(80);
		return [...plain(header.render(80)), ...plain(body)].map((line) => line.trim());
	});
	assert.deepEqual(shown[0].slice(0, 2), ["Wrote a.py  +8", "1 + import os"]);
	assert.deepEqual(shown[1], ["Rewrote a.py  +1 -1", "3   def load(path):", "4       rows = []", "5 -     return rows", "5 +     return rows or []"]);
	assert.deepEqual([shown[2][0], shown[2][1], shown[2].at(-1)], ["Rewrote a.py  +24 -8", "1 + def f0():", "⋯ 18 more lines"]);
	// What a file with secrets held before stays out of the session
	for (const [path, isKept] of [[".npmrc", false], ["home/.docker/config.json", false], ["auth.json", false], ["author.json", true]] as const) {
		mkdirSync(dirname(join(pi.cwd, path)), { recursive: true });
		writeFileSync(join(pi.cwd, path), "token=old");
		pi.faux.setResponses([write(path, ["token=new"]), fauxAssistantMessage("ok")]);
		await pi.session.prompt("go");
		assert.equal(JSON.stringify(pi.session.messages.filter((m: any) => m.role === "toolResult").at(-1)).includes("old"), isKept, path);
	}
	await pi.dispose();
});

test("code after a docstring that a diff leaves out is colored as code", async () => {
	const pi = await startPi({ extensions, mode: "print" });
	const colored = (diff: string) => {
		const context = { toolCallId: "e", args: { path: "a.py" }, expanded: true, isError: false, isPartial: false, executionStarted: true, cwd: pi.cwd, state: {}, invalidate() {} } as any;
		const lines = pi.runner.resolveToolRenderers("edit", () => undefined)!.renderResult!({ content: [], details: { diff } } as any, { expanded: true, isPartial: false }, theme, context).render(60);
		return lines.find((line) => line.includes("return"))!.match(/\x1b\[[\d;]*m(?=return)/)![0];
	};
	const code = colored(" 8     return 1\n+9 x = 1");
	assert.equal(colored(' 6     Ends here.\n 7     """\n 8     return 1\n+9 x = 1'), code);
	assert.equal(colored(' 2     """Starts here.\n   ...\n 8     return 1\n+9 x = 1'), code);
	assert.equal(colored(' 1 """\n 2 About.\n 3 """\n 8     return 1\n+9 x = 1'), code);
	await pi.dispose();
});

writeFileSync(join(getAgentDir(), "mine.json"), JSON.stringify({ type: "dark", colors: { "editor.foreground": "#010203" }, tokenColors: [{ scope: "string", settings: { foreground: "#abc" } }] }));

for (const [codeTheme, color] of [["nord", "163;190;140"], [join(getAgentDir(), "mine.json"), "170;187;204"], ["nope", undefined]] as const) {
	test(`edits use the code theme ${color ? basename(codeTheme) : "default when the picked one doesn't exist"}`, async () => {
		const pi = await startPi({ extensions, settings: { polish: { codeTheme } } });
		const context = { toolCallId: "e1", args: { path: "app.py", edits: [] }, expanded: false, isError: false, isPartial: false, executionStarted: true, state: {}, invalidate() {} };
		const result = { content: [], details: { diff: "+1 print('bye')" } };
		const lines = pi.runner.resolveToolRenderers("edit", () => undefined)!.renderResult!(result as any, { expanded: false, isPartial: false }, theme, context as any).render(80);
		if (color) assert.ok(lines[0].replace("'bye", "bye").includes(`\x1b[38;2;${color}mbye`), JSON.stringify(lines[0]));
		else assert.deepEqual(pi.ui.notes.at(-1), { message: 'pi-polish can\'t load the code theme "nope", so it uses the default', type: "warning" });
		// The redraw at startup comes a moment later
		await until(() => !pi.ui.widgets.has("pi-polish-redraw"));
		await pi.dispose();
	});
}

// Highlighted as one snippet, these two lines made one of Shiki's Go regexes run for minutes and froze Pi. A hang
// blocks the test runner too, so this one fails through CI's time limit rather than its own.
test("Go diffs that Shiki's regexes choke on still render", async () => {
	// No terminal needed to draw the diff, and without one pi-polish skips its startup redraw
	const pi = await startPi({ extensions, mode: "print" });
	const diffs = [
		// Removed and added lines that don't make valid code together
		["-1 type T struct {", '+1     r.AccessTokenClaims = &authn.Claims[authn.AccessTokenClaims]{Rest: authn.AccessTokenClaims{ServiceIdentity: "provisioning.grafana.app"}}'],
		// The same Go lines on both sides
		["-1 type T struct {", "+1 type U struct {", ' 2     a.SomeLongField = &pkg.GenericTypeName[pkg.TypeParameterName]{Inner: pkg.TypeParameterName{Name: "a.long.example.value"}}'],
	];
	const args = { path: "main.go", edits: [] };
	const context = { toolCallId: "e1", args, expanded: false, isError: false, isPartial: false, executionStarted: true, state: {}, invalidate() {} };
	const renderers = pi.runner.resolveToolRenderers("edit", () => undefined)!;
	const [first, second] = diffs.map((diff) =>
		plain(renderers.renderResult!({ content: [], details: { diff: diff.join("\n") } } as any, { expanded: true, isPartial: false }, theme, context as any).render(200))
			.map((line) => line.trim().replace(/\s+/g, " ")),
	);
	assert.equal(first[0], "1 - type T struct {");
	assert.match(first[1], /^1 \+ r\.AccessTokenClaims = &authn\.Claims/);
	assert.deepEqual(second.slice(0, 2), ["1 - type T struct {", "1 + type U struct {"]);
	assert.match(second[2], /^2 a\.SomeLongField = &pkg\.GenericTypeName/);
	await pi.dispose();
});

test("with pi-background, a command that can move to the background says so under its row", async (t) => {
	// pi-background offers the move after 3 seconds
	shortenTimers(t, 3000, 50);
	const pi = await startPi({
		extensions: [...extensions, "packages/pi-background/extensions/background.ts"],
		settings: { background: { key: "alt+b" } },
		replies: [fauxAssistantMessage(fauxToolCall("bash", { command: "sleep 30" }, { id: "s1" })), fauxAssistantMessage("ok")],
	});
	const prompt = pi.session.prompt("wait");
	await until(() => plain(row(pi, "bash", "s1", { command: "sleep 30" }).render(80)).length === 3);
	assert.deepEqual(plain(row(pi, "bash", "s1", { command: "sleep 30" }).render(80)).slice(1), ["  $ sleep 30", "  (alt+b to run in background)"]);
	// Only pi-polish shows the hint, not pi-background's jobs line too
	assert.deepEqual(pi.ui.widget("background-jobs"), []);
	assert.equal(pi.ui.input("\x1bb"), true);
	await prompt;
	await pi.dispose();
});
