import assert from "node:assert/strict";
import { test } from "node:test";
import { AssistantMessageComponent, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, plain, startPi } from "../../../test/harness.mts";
import { fade, shimmer } from "../extensions/look.ts";

const extensions = ["look.ts", "chrome.ts", "markdown.ts"].map((file) => `packages/pi-polish/extensions/${file}`);
// What Pi's editor draws at this width, with the padding that the extension asks for
const editor: any = () => ({
	paddingX: 0,
	getText: () => "hi",
	render(this: any, width: number) {
		return ["─".repeat(width), `${" ".repeat(this.paddingX)}hi`.padEnd(width), "─".repeat(width)];
	},
});

test("messages, replies and the input get their markers", async () => {
	const pi = await startPi({ extensions, editor });
	assert.deepEqual(plain(new UserMessageComponent("fix it\nnow").render(12)), ["", "❯ fix it", "  now"]);
	const reply = new AssistantMessageComponent(fauxAssistantMessage("**Fixed:**\n\n- one\n\n> Thanks!") as any);
	assert.deepEqual(plain(reply.render(40)).filter(Boolean), ["● Fixed:", "  • one", "  ▎ Thanks!"]);
	assert.deepEqual(plain(pi.ui.editor({}, {}, {}).render(12)), ["────────────", "❯ hi", ""]);
	await pi.dispose();
});

test("after a run, a line says how long it took, until the next run starts", async () => {
	const pi = await startPi({ extensions, replies: [fauxAssistantMessage("hi"), fauxAssistantMessage("again")] });
	await pi.session.prompt("hello");
	assert.equal(pi.ui.working, undefined);
	assert.match(pi.ui.widget("pi-polish-turn")![0], /^ +\ds · \d{1,2}:\d{2}/);
	await pi.session.prompt("again");
	assert.equal(pi.ui.widget("pi-polish-turn")!.length, 2);
	await pi.dispose();
});

test("the light and the fade use the theme's colors, and are left out without truecolor", async () => {
	const pi = await startPi({ extensions });
	const inMode = (mode: string) => Object.create(pi.ui.theme, { getColorMode: { value: () => mode } });
	const colors = (text: string) => new Set(text.match(/\x1b\[38;[\d;]+m/g)).size;
	const most = (mode: string) => Math.max(...shimmer(inMode(mode), "Thinking…", ["*"]).map(colors));
	assert.deepEqual([most("truecolor") > 1, most("256color") > 1], [true, false]);
	assert.deepEqual(["truecolor", "256color"].map((mode) => colors(fade(inMode(mode), "────────", pi.ui.theme.colors.accent, pi.ui.theme.colors.borderMuted, 0, 1)) > 1), [true, false]);
	await pi.dispose();
});
