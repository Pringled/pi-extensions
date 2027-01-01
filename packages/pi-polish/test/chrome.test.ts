import assert from "node:assert/strict";
import { test } from "node:test";
import { AssistantMessageComponent, CompactionSummaryMessageComponent, CustomMessageComponent, ToolExecutionComponent, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { Container, Text, TruncatedText, TuiAltScreen } from "@earendil-works/pi-tui";
import { fauxAssistantMessage, plain, startPi, theme, until } from "../../../test/harness.mts";
// Pi doesn't export the row that it draws an extension's entry in
import { CustomEntryComponent } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/components/custom-entry.js";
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
	assert.deepEqual(plain(new UserMessageComponent("fix it\nnow").render(12)), ["❯ fix it", "  now"]);
	const reply = new AssistantMessageComponent(fauxAssistantMessage("**Fixed:**\n\n- one\n\n> Thanks!") as any);
	assert.deepEqual(plain(reply.render(40)).filter(Boolean), ["● Fixed:", "  • one", "  ▎ Thanks!"]);
	const aborted = (text: string) => plain(new AssistantMessageComponent({ ...fauxAssistantMessage(text), content: text ? [{ type: "text", text }] : [], stopReason: "aborted", errorMessage: "Operation aborted" } as any).render(40)).filter(Boolean);
	assert.deepEqual([aborted("Half a"), aborted("")], [["● Half a", "  Stopped"], ["  Stopped"]]);
	// A tool row that was stopped says so itself
	const tool = new ToolExecutionComponent("bash", "t1", { command: "sleep 9" }, {}, undefined, { requestRender() {} } as any, pi.cwd);
	tool.updateResult({ content: [{ type: "text", text: "Command aborted" }], isError: true });
	assert.deepEqual(aborted(""), []);
	const compaction = new CompactionSummaryMessageComponent({ tokensBefore: 40416, summary: "All of it" } as any);
	assert.match(plain(compaction.render(60)).join("\n"), /^ {2}Compacted from 40.416 tokens · \S* to expand$/);
	compaction.setExpanded(true);
	assert.match(plain(compaction.render(60)).join("\n"), /\[compaction\][^]*All of it/);
	assert.deepEqual(plain(new TruncatedText("Steering: also this", 1, 0).render(30)), ["  Steering: also this"]);
	assert.deepEqual(plain(pi.ui.editor({}, {}, {}).render(12)), ["────────────", "❯ hi", ""]);
	await pi.dispose();
});

test("a job that ends joins the tool row above it, and a click still opens the right one", async () => {
	const pi = await startPi({ extensions });
	const tool = (name: string, lines: string[]) => new ToolExecutionComponent(name, name, {}, {}, { renderShell: "self", renderCall: () => new Text(lines.join("\n"), 0, 0) } as any, { requestRender() {} } as any, pi.cwd);
	const call = () => new AssistantMessageComponent(fauxAssistantMessage([{ type: "toolCall", id: "x", name: "x", arguments: {} }] as any) as any);
	const job = (text: string, error = false) => new CustomMessageComponent({ customType: "background-job", content: "", details: { error } } as any, (() => {
		let isOpen = false;
		return { invalidate() {}, render: () => (isOpen ? [text, "output"] : [text]), handleMouse: () => ((isOpen = true), { handled: true }) };
	}) as any);
	const chat = new Container();
	// Hidden rows and replies without text don't come in between, but a diff, other text and a failure do
	for (const row of [tool("a", ["run"]), tool("b", []), call(), job("bg1"), job("bg2"), job("bg3", true), tool("c", ["edit", "+ diff"]), job("bg4")]) chat.addChild(row);
	const shown = () => plain(chat.render(20)).map((line) => line.trim());
	assert.deepEqual(shown(), ["", "run", "bg1", "bg2", "", "bg3", "", "edit", "+ diff", "", "bg4"]);
	chat.handleMouse({ type: "click", button: "left", x: 0, y: 2, width: 20, height: 11 } as any);
	assert.deepEqual(shown().slice(0, 6), ["", "run", "bg1", "output", "", "bg2"]);
	await pi.dispose();
});

test("the lines above and below the input can fade, be Pi's own or go away", async () => {
	const own = "─".repeat(12);
	for (const [inputTop, inputBottom, expected, solid] of [["solid", "solid", [own, own], [true, true]], ["none", "fade", ["", own], [false, false]]] as const) {
		const pi = await startPi({ extensions, editor, settings: { polish: { inputTop, inputBottom } } });
		const lines: string[] = pi.ui.editor({}, {}, {}).render(12);
		assert.deepEqual([plain(lines)[0], plain(lines)[2]], expected);
		// Pi's own keeps its color
		assert.deepEqual([lines[0], lines[2]].map((line) => line === own), solid);
		await pi.dispose();
	}
});

test("scrolled up, the way back to the end sits in the line above the input, or where Pi puts it without one", async () => {
	const pi = await startPi({ extensions, editor });
	const scrollView = { followEnd: true, isFollowingEnd: false };
	const rect = { x: 0, y: 0, width: 50, height: 1 };
	const layout = { primaryScrollView: scrollView, root: { scrollView, rect, clip: rect, children: [] } };
	const draw = (screen: string[]) => {
		const tui: any = { scrollToEndIndicator: () => "PI" };
		return [plain((TuiAltScreen.prototype as any).compositeScrollToEndIndicator.call(tui, screen, layout, 50)), tui.scrollToEndIndicatorRect];
	};
	const [lines, at] = draw(["text", "─".repeat(50), "❯ hi", "─".repeat(50)]);
	assert.match(draw(["─".repeat(50), "❯ hi"])[0][0], /PI/);
	assert.deepEqual([lines[0], lines[2]], ["text", "❯ hi"]);
	assert.match(lines[1], /^─+ ↓ Jump to latest.* ─+$/);
	assert.equal(lines[1].slice(at.column, at.column + at.width), lines[1].match(/ ↓.* /)![0]);
	assert.match(draw(["text", "─".repeat(34)])[0][1], /^─+ ↓ Latest.* ─+$/);
	assert.match(draw(["text", "❯ hi"])[0][0], /PI/);
	await pi.dispose();
});

test("each run leaves a line under the reply that says how long it took, except when the request failed", async () => {
	const failed = fauxAssistantMessage("", { stopReason: "error", errorMessage: "bad request" });
	const pi = await startPi({ extensions, replies: [fauxAssistantMessage("hi"), failed, fauxAssistantMessage("again")] });
	for (const prompt of ["hello", "fail", "again"]) await pi.session.prompt(prompt);
	assert.equal(pi.ui.working, undefined);
	const branch: any[] = pi.session.sessionManager.getBranch();
	const times = branch.filter((entry) => entry.customType === "run-time");
	assert.equal(times.length, 2);
	assert.equal(branch.at(-1), times[1]);
	// Short runs take no lines, not even Pi's blank one, until ctrl+o
	const row = (data: string) => new CustomEntryComponent({ ...times[0], data }, pi.session.extensionRunner.getEntryRenderer("run-time")!);
	const short = row(times[0].data);
	assert.deepEqual(short.render(40), []);
	short.setExpanded(true);
	assert.match(plain(short.render(40)).join("\n"), /^\n {2}Worked for \ds · \d{1,2}:\d{2}/);
	short.setExpanded(false);
	assert.deepEqual(["29s · 9:15 AM", "30s · 9:15 AM", "1m 2s · 9:15 AM"].map((time) => row(time).render(40).length), [0, 2, 2]);
	// What other extensions add under a reply joins that line, or takes the empty line itself when the time is hidden
	const note = () => new CustomEntryComponent({ ...times[0], customType: "note" }, () => new Text("note", 0, 0));
	const message = fauxAssistantMessage("Hi") as any;
	const reply = new AssistantMessageComponent(message);
	for (const [time, blank] of [["30s", 0], ["5s", 1]] as const) {
		await pi.session.prompt("hi");
		row(`${time} · 9:15 AM`);
		// Pi updates the messages above too, such as on ctrl+o
		reply.updateContent(message);
		assert.deepEqual([note(), note()].map((line) => line.render(40).length), [1 + blank, 1]);
	}
	new UserMessageComponent("next");
	assert.equal(note().render(40).length, 2);
	await pi.dispose();
});

test("the indicator keeps naming a command that still runs when a call beside it is done", async () => {
	const pi = await startPi({ extensions });
	const emit = (type: string, toolCallId?: string, toolName?: string) => pi.runner.emit({ type, toolCallId, toolName } as any);
	// The test theme writes the color before each letter
	const shows = () => pi.ui.indicator!.replaceAll("accent", "");
	await emit("agent_start");
	await emit("tool_execution_start", "b1", "bash");
	await emit("tool_execution_start", "r1", "read");
	assert.match(shows(), /Reading/);
	await emit("tool_execution_end", "r1", "read");
	await until(() => !shows().includes("Reading"));
	assert.match(shows(), /Running/);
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
