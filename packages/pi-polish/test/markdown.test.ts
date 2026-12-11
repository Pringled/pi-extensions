import assert from "node:assert/strict";
import { test } from "node:test";
import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { Markdown } from "@earendil-works/pi-tui";
import { plain, startPi } from "../../../test/harness.mts";

const TABLE = "| Model | Mean score | Notes |\n|---|---|---|\n| blink-8M | 46.71 | fast |\n| potion-base-32M | 40.35 | a larger static model |";
const render = (md: string, width: number) => plain(new Markdown(md, 0, 0, getMarkdownTheme()).render(width));

for (const [width, expected] of [
	[60, [
		"╭─────────────────┬────────────┬───────────────────────╮",
		"│ Model           │ Mean score │ Notes                 │",
		"├─────────────────┼────────────┼───────────────────────┤",
		"│ blink-8M        │      46.71 │ fast                  │",
		"├─────────────────┼────────────┼───────────────────────┤",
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

test("a table too wide to fit keeps Pi's own fallback, a missing number still aligns right; ### headings lose their hashes and code its fences", async () => {
	const pi = await startPi({ extensions: ["packages/pi-polish/extensions/markdown.ts"] });
	assert.equal(render(TABLE, 20)[0], "┌────────┬────┬────┐");
	// A missing value such as "–" doesn't stop a column of numbers aligning right
	assert.deepEqual(render("| Run | Loss |\n|---|---|\n| a | 0.48 |\n| b | – |", 40).filter((l) => l.startsWith("│ ")).slice(1), ["│ a   │ 0.48 │", "│ b   │    – │"]);
	assert.deepEqual(render("### What changed\n\n```python\nx = 1\n```\n\nDone.", 40), ["What changed", "", "  x = 1", "", "Done."]);
	await pi.dispose();
});
