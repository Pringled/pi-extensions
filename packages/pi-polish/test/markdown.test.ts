import assert from "node:assert/strict";
import { test } from "node:test";
import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { getCapabilities, getOsc8LinkAtColumn, Markdown, setCapabilities } from "@earendil-works/pi-tui";
import { plain, startPi } from "../../../test/harness.mts";
import { patch } from "../extensions/look.ts";

const TABLE = "| Model | Mean score | Notes |\n|---|---|---|\n| blink-8M | 46.71 | fast |\n| potion-base-32M | 40.35 | a larger static model |";
const render = (md: string, width: number) => plain(new Markdown(md, 0, 0, getMarkdownTheme()).render(width));

for (const [width, expected] of [
	[60, [
		"╭─────────────────┬────────────┬───────────────────────╮",
		"│ Model           │ Mean score │ Notes                 │",
		"├─────────────────┼────────────┼───────────────────────┤",
		"│ blink-8M        │      46.71 │ fast                  │",
		"│ potion-base-32M │      40.35 │ a larger static model │",
		"╰─────────────────┴────────────┴───────────────────────╯",
	]],
	// Too wide on one line: text cells wrap first, then headers, at the bottom so they sit on the rule; numbers stay whole
	[30, [
		"╭─────────┬───────┬────────╮",
		"│         │  Mean │        │",
		"│ Model   │ score │ Notes  │",
		"├─────────┼───────┼────────┤",
		"│ blink-  │ 46.71 │ fast   │",
		"│ 8M      │       │        │",
		"├─────────┼───────┼────────┤",
		"│ potion- │ 40.35 │ a      │",
		"│ base-   │       │ larger │",
		"│ 32M     │       │ static │",
		"│         │       │ model  │",
		"╰─────────┴───────┴────────╯",
	]],
] as const) {
	test(`a table is drawn in a muted rounded grid, its numbers right-aligned and whole, at ${width} columns`, async () => {
		const pi = await startPi({ extensions: ["packages/pi-polish/extensions/markdown.ts"] });
		assert.deepEqual(render(TABLE, width), expected);
		await pi.dispose();
	});
}

test("a hyphenated URL stays hidden and clickable across wrapped table rows", async (t) => {
	const pi = await startPi({ extensions: ["packages/pi-polish/extensions/markdown.ts"] });
	t.after(() => pi.dispose());
	const caps = getCapabilities();
	t.after(() => setCapabilities(caps));
	setCapabilities({ ...caps, hyperlinks: true });
	const url = "https://example.org/long-project-name/another-long-name";
	const md = new Markdown(`| Project |\n|---|\n| [model-with-dashes](${url}) |`, 0, 0, getMarkdownTheme());
	assert.deepEqual(plain(md.render(60)).slice(3, -1), ["│ model-with-dashes │"]);
	const rows = md.render(14).slice(3, -1);
	assert.deepEqual(plain(rows), ["│ model-     │", "│ with-      │", "│ dashes     │"]);
	for (const row of rows) {
		assert.equal(getOsc8LinkAtColumn(row, 2), url);
		assert.ok(!getOsc8LinkAtColumn(row, 13));
	}
});

test("a table too wide to fit keeps Pi's own fallback, a missing number still aligns right; ### headings lose their hashes and code its fences", async () => {
	const pi = await startPi({ extensions: ["packages/pi-polish/extensions/markdown.ts"] });
	assert.equal(render(TABLE, 20)[0], "┌────────┬────┬────┐");
	// A missing value such as "–" doesn't stop a column of numbers aligning right
	assert.deepEqual(render("| Run | Loss |\n|---|---|\n| a | 0.48 |\n| b | – |", 40).filter((l) => l.startsWith("│ ")).slice(1), ["│ a   │ 0.48 │", "│ b   │    – │"]);
	// Sizes, times, ratios and small numbers count as numbers, and an alignment the table asks for goes first
	assert.deepEqual(render("| A | B | C | D |\n|---|---|:--|:-:|\n| 12.4 MB | 1.2e-5 | 42 | 1 |\n| 2.3× | 8/10 | 7 | 100 |\n| 9 µs | 2m 5s | 1 | 5 |", 60).slice(3, -1), ["│ 12.4 MB │ 1.2e-5 │ 42 │  1  │", "│    2.3× │   8/10 │ 7  │ 100 │", "│    9 µs │  2m 5s │ 1  │  5  │"]);
	assert.deepEqual(render("### What changed\n\n```python\nx = 1\n```\n\nDone.", 40), ["What changed", "", "  x = 1", "", "Done."]);
	const { hyperlinks } = getCapabilities();
	setCapabilities({ ...getCapabilities(), hyperlinks: false });
	assert.deepEqual(render("[`a.md`](a.md) and [b](b.md)", 40), ["a.md and b (b.md)"]);
	setCapabilities({ ...getCapabilities(), hyperlinks });
	// A long line of code goes on under its own indent
	assert.deepEqual(render("```\nif x:\n    print one two three four\n```", 20), ["  if x:", "      print one two", "      three four"]);
	await pi.dispose();
});

test("code in a reply has the colors it has in an edit, except for shell commands", async () => {
	const pi = await startPi({ extensions: ["packages/pi-polish/extensions/tools.ts", "packages/pi-polish/extensions/markdown.ts"] });
	const draw = (lang: string, code: string) => new Markdown(`\`\`\`${lang}\n${code}\n\`\`\``, 0, 0, getMarkdownTheme()).render(40).join("\n");
	for (const lang of ["python", "py"]) assert.match(draw(lang, "x = y.lower()"), /\x1b\[38;2;230;230;160mlower/);
	assert.ok(draw("bash", "git fetch").includes(getMarkdownTheme().highlightCode!("git fetch", "bash")[0]));
	// The redraw after a start comes a moment later
	await new Promise((done) => setTimeout(done, 5));
	await pi.dispose();
});

test("after a reload, the new version of a replaced method takes the place of the last one", () => {
	class Row {
		draw() {
			return "row";
		}
	}
	for (const mark of ["●", "❯"]) patch(Row.prototype, "draw", (original) => function (this: any) {
		return `${mark} ${original.call(this)}`;
	});
	assert.equal(new Row().draw(), "❯ row");
});
