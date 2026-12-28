import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, join } from "node:path";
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

test("a click on the failed count opens only the calls that failed, and one on the rest of the line all of them", async () => {
	const calls = ["echo one", "echo oops; exit 1", "echo two"].map((command, i) => fauxToolCall("bash", { command }, { id: `b${i}` }));
	const pi = await startPi({ extensions, replies: [fauxAssistantMessage(calls), fauxAssistantMessage("Done.")] });
	await pi.session.prompt("run them");
	const first = () => row(pi, "bash", "b0", calls[0].arguments);
	const shows = () => plain(first().render(80)).filter((line) => line.includes("$ ")).map((line) => line.split("$ ")[1]);
	const head = "● Ran 3 shell commands · 1 failed";
	const clickAt = (x: number, y = 0) => (first() as any).handleMouse({ type: "click", button: "left", x, y });
	const [failed, rest] = [head.indexOf("1 failed"), 5];
	const all = ["echo one", "echo oops; exit 1", "echo two"];

	assert.deepEqual(plain(first().render(80)), [head]);
	for (const [x, shown] of [[failed, [all[1]]], [rest, all], [failed, [all[1]]], [failed, []], [rest, all], [rest, []]] as const) {
		clickAt(x);
		assert.deepEqual(shows(), shown);
	}
	clickAt(failed);
	clickAt(failed, 1);
	assert.deepEqual(shows(), []);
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
	assert.deepEqual(first(), ["  Ran 1 shell command, started 1 background job, checked 1 background job"]);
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
	assert.deepEqual(lines.map((line) => line.trim()), ["1 - print('hello')", "1 + print('bye')", "2   print('done')"]);
	await pi.dispose();
});

test("a long edit shows only its new code and a new file its first function, until they're opened", async () => {
	const pi = await startPi({ extensions, mode: "print" });
	const numbered = (from: number, to: number, sign: string) => Array.from({ length: to - from + 1 }, (_, i) => `${sign}${String(from + i).padStart(2)} x${from + i}`);
	const shows = (tool: string, lines: string[], expanded = false) => {
		const [args, details] = tool === "write" ? [{ path: "a.py", content: lines.join("\n") }, {}] : [{ path: "a.py" }, { diff: lines.join("\n") }];
		const context = { toolCallId: "e1", args, expanded, isError: false, isPartial: false, executionStarted: true, state: {}, invalidate() {} };
		return plain(pi.runner.resolveToolRenderers(tool, () => undefined)!.renderResult!({ content: [], details } as any, { expanded, isPartial: false }, theme, context as any).render(80)).map((line) => line.trim());
	};
	const places = [" 1 a", "+ 2 b", " 3 c", " 4 d", "   ...", " 20 e", "-21 f", "+21 g", " 22 "];

	// One unchanged line around each change and a mark between places, as long as that fits
	assert.deepEqual(shows("edit", [" 1 a", " 2 b", "- 3 c", "+ 3 d", " 4 e", " 5 f"]), ["2   b", "3 - c", "3 + d", "4   e"]);
	assert.deepEqual(shows("edit", places), ["1   a", "2 + b", "3   c", "⋯", "20   e", "21 - f", "21 + g"]);
	assert.deepEqual(shows("edit", [...places, "   ...", "+40 h", "+41 ", "+42 i"]), ["2 + b", "⋯", "21 - f", "21 + g", "⋯", "40 + h", "41 +", "42 + i"]);
	// A single line in between shows instead of a mark, and added blank lines stay
	assert.deepEqual(shows("edit", ["+ 1 a", "+ 2 ", "+ 3 b", "  4 same", "+ 5 c"]), ["1 + a", "2 +", "3 + b", "4   same", "5 + c"]);
	// Then the new code comes first, with as much of the old as fits
	assert.deepEqual(shows("edit", [...numbered(1, 6, "-"), ...numbered(1, 7, "+")]), ["1 - x1", "2 - x2", "⋯ 4 more removed lines", ...numbered(1, 7, "").map((line) => line.trim().replace(" ", " + "))]);
	assert.deepEqual(shows("edit", [...numbered(1, 6, "-"), ...numbered(1, 9, "+")]).slice(0, 2), ["⋯ 6 removed lines", "1 + x1"]);
	assert.deepEqual(shows("edit", ["- 1 old", " 1 a", ...numbered(2, 13, "+")]), ["2 + x2", "3 + x3", "4 + x4", "5 + x5", "⋯ 4 more lines, 1 removed", "10 + x10", "11 + x11", "12 + x12", "13 + x13"]);
	// A big removal shows, also next to a small addition
	assert.deepEqual(shows("edit", [...numbered(1, 12, "-"), "+ 1 new"]), ["1 - x1", "2 - x2", "3 - x3", "4 - x4", "⋯ 8 more removed lines", "1 + new"]);
	assert.deepEqual(shows("edit", numbered(1, 11, "-")).slice(3, 6), ["4 - x4", "⋯ 3 more lines", "8 - x8"]);
	assert.equal(shows("edit", numbered(2, 30, "+"), true).length, 29);

	const body = numbered(1, 9, "").map((line) => line.trim());
	assert.deepEqual(shows("write", ["import os", "", "go()"]), ["1 + import os", "2 +", "3 + go()"]);
	assert.deepEqual(shows("write", ["import os", "", "@cached", "def run():", "", "    go()", ...body]), ["3 + @cached", "4 + def run():", "6 +     go()", "⋯ 9 more lines"]);
	assert.deepEqual(shows("write", [...body, "def last():", "    go()", "    stop()"]).slice(0, 2), ["⋯ 9 earlier lines", "10 + def last():"]);
	assert.deepEqual(shows("write", ["", "type git", "", ...body]).slice(0, 2), ["2 + type git", "4 + 1 x1"]);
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
		plain(renderers.renderResult!({ content: [], details: { diff: diff.join("\n") } } as any, { expanded: false, isPartial: false }, theme, context as any).render(200))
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
