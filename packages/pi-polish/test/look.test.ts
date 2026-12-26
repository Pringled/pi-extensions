import assert from "node:assert/strict";
import { test } from "node:test";
import { AssistantMessageComponent, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxToolCall, plain, startPi } from "../../../test/harness.mts";

const extensions = ["pi-polish/extensions/look.ts", "pi-polish/extensions/chrome.ts", "pi-polish/extensions/markdown.ts", "pi-tasklist/extensions/tasklist.ts", "pi-context-bar/extensions/context-bar.ts"].map((file) => `packages/${file}`);
const REPLY = "**Fixed:**\n\n- one\n\n> Thanks!\n\n| Name | Score |\n|---|---|\n| mean | 2.5 |";
// What Pi's editor draws at this width, with the padding that the extension asks for
const editor: any = () => ({
	paddingX: 0,
	getText: () => "hi",
	render(this: any, width: number) {
		const pad = " ".repeat(this.paddingX);
		return ["─".repeat(width), `${pad}hi`.padEnd(width), "─".repeat(width)];
	},
});

for (const [look, message, input] of [
	["line", ["", "▌ fix it", "▌ now"], ["────────────", "❯ hi", ""]],
	["box", ["▄▄▄▄▄▄▄▄▄▄▄▄", "  fix it", "  now", "▀▀▀▀▀▀▀▀▀▀▀▀"], ["╭──────────╮", "│ ❯ hi     │", "╰──────────╯"]],
	["panel", ["", "❯ fix it", "  now"], ["▄▄▄▄▄▄▄▄▄▄▄▄", " ❯ hi", "▀▀▀▀▀▀▀▀▀▀▀▀"]],
] as const) {
	test(`the ${look} look draws messages, replies, the input, tasks and the footer its own way`, async () => {
		const todos = [{ content: "Fix it", status: "completed" }, { content: "Test it", status: "in_progress" }];
		const pi = await startPi({ extensions, editor, settings: { polish: { look } }, replies: [fauxAssistantMessage(fauxToolCall("todo", { todos })), fauxAssistantMessage("ok")] });
		await pi.session.prompt("go");
		assert.deepEqual(plain(new UserMessageComponent("fix it\nnow").render(12)), message);
		assert.deepEqual(plain(pi.ui.editor({}, {}, {}).render(12)), input);
		const reply = plain(new AssistantMessageComponent(fauxAssistantMessage(REPLY) as any).render(40)).filter(Boolean);
		assert.deepEqual(reply, ["● Fixed:", "  • one", "  ▎ Thanks!", "  Name   Score", "  ────────────", "  mean     2.5"]);
		assert.deepEqual(pi.ui.widget("tasklist"), [`  Test it${" ".repeat(69)}━━━━━━━━━━━━ 1/2 tasks`.slice(-100)].map((l) => l.trimEnd()));
		assert.match(plain(pi.ui.footer.render(60))[0], /^ {2}\S.* · main +\d+% context$/);
		// Back to how it looks without a setting
		await pi.command("/look classic");
		assert.deepEqual(plain(new UserMessageComponent("fix it").render(12)), ["❯ fix it"]);
		await pi.dispose();
	});
}
