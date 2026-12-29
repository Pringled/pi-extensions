import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { fauxAssistantMessage, fauxToolCall, plain, startPi, until } from "../../../test/harness.mts";

const extensions = ["packages/pi-context-bar/extensions/context-bar.ts"];

test("the footer shows the model, branch, context and other extensions' statuses", async () => {
	const pi = await startPi({ extensions, replies: [fauxAssistantMessage("hi")] });
	pi.ui.footerData.getExtensionStatuses = () => new Map([["b-ext", "second"], ["a-ext", "first\n  status"]]);
	await pi.session.prompt("hello");
	const [line] = plain(pi.ui.footer.render(200));
	assert.match(line, /^faux\/faux-1 │ ⎇ main │ Context ━+ \d+k?\/128k \(<?\d+%\) │ first status │ second$/);
	// A text from another extension that can be clicked, when there's room
	let opened = 0;
	(globalThis as any)[Symbol.for("pi-context-bar.item")]("artifacts", "3 artifacts", () => opened++);
	const [wide] = plain(pi.ui.footer.render(200));
	assert.match(wide, /\) │ 3 artifacts │ first status/);
	for (const x of [wide.indexOf("3 art"), wide.indexOf("first")]) pi.ui.footer.handleMouse({ type: "click", button: "left", x });
	assert.equal(opened, 1);
	// It goes in a narrower window, and doesn't come back when other parts go too
	const widths = Array.from({ length: 100 }, (_, i) => 120 - i).filter((width) => /artifacts/.test(plain(pi.ui.footer.render(width))[0]));
	assert.equal(widths.length, 120 - widths.at(-1)! + 1);
	assert.match(plain(pi.ui.footer.render(widths.at(-1)! - 1))[0], /main │ ━+ .*\)$/);
	await pi.dispose();
});

test("redrawing the footer reuses the session stats and still shows live changes", async (t) => {
	const pi = await startPi({ extensions });
	t.after(pi.dispose);
	const manager = pi.session.sessionManager;
	manager.newSession();
	const branch = t.mock.method(manager, "getBranch");
	const usage = t.mock.method(pi.session, "getContextUsage");
	const render = (width = 200) => plain(pi.ui.footer.render(width))[0];
	const first = render();
	assert.ok(branch.mock.callCount() > 0);
	assert.equal(usage.mock.callCount(), 1);
	branch.mock.resetCalls();
	for (let i = 0; i < 100; i++) assert.equal(render(), first);
	assert.ok(visibleWidth(render(35)) <= 35);
	pi.ui.footerData.getGitBranch = () => "feature";
	pi.ui.footerData.getExtensionStatuses = () => new Map([["job", "running"]]);
	assert.match(render(), /⎇ feature .*running$/);
	assert.equal(branch.mock.callCount(), 0);
	assert.equal(usage.mock.callCount(), 1);

	// A different session can also have an empty branch.
	manager.newSession();
	render();
	assert.equal(usage.mock.callCount(), 2);

	// Change the model and then its window without appending a session entry.
	const model = { ...pi.session.model!, id: "other" };
	t.mock.getter(pi.session, "model", () => model);
	assert.match(render(), /faux\/other/);
	assert.equal(usage.mock.callCount(), 3);
	model.contextWindow = 64000;
	assert.match(render(), /0\/64k/);
});

test("the footer follows the current branch through new messages, a rewind and compaction", async (t) => {
	const pi = await startPi({ extensions });
	t.after(pi.dispose);
	const model = pi.session.model!;
	await pi.session.setModel({ ...model, cost: { ...model.cost, input: 1 } });
	const manager = pi.session.sessionManager;
	const render = () => plain(pi.ui.footer.render(200))[0];
	const message = structuredClone(fauxAssistantMessage("hello"));
	message.usage.input = message.usage.totalTokens = 100;
	message.usage.cost.total = 1;
	const first = manager.appendMessage(message);
	const initial = render();
	assert.match(initial, /100\/128k .*\$1\.000/);
	manager.appendMessage({
		role: "toolResult", toolCallId: "call", toolName: "read", isError: false,
		content: [{ type: "text", text: "tool output" }], timestamp: Date.now(),
	});
	assert.notEqual(render(), initial);
	manager.appendMessage(message);
	assert.match(render(), /\$2\.000/);
	manager.branch(first);
	assert.equal(render(), initial);
	manager.appendCompaction("summary", first, 100);
	assert.match(render(), /\?\/128k/);
	manager.appendMessage(message);
	assert.match(render(), /100\/128k .*\$2\.000/);
});

test("switching between API, local and Codex models changes the footer and refreshes usage", async (t) => {
	const pi = await startPi({ extensions });
	const originalFetch = globalThis.fetch;
	t.after(() => { globalThis.fetch = originalFetch; });
	const token = `x.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "account" } })).toString("base64url")}.x`;
	pi.session.modelRuntime.checkAuth = async () => ({ source: "test", type: "api_key" });
	pi.session.modelRuntime.getAuth = async () => ({ auth: { apiKey: token } });
	let fail = false;
	let weekly = 8;
	let calls = 0;
	// What shows in ever narrower windows
	const steps = () => {
		const branch = pi.ui.footerData.getGitBranch;
		pi.ui.footerData.getGitBranch = () => "fix/nested-repo-ignore";
		const lines = Array.from({ length: 136 }, (_, i) => plain(pi.ui.footer.render(160 - i))[0].replace(/━+/, "━").replace(/reset \w+/g, "reset"));
		pi.ui.footerData.getGitBranch = branch;
		return [...new Set(lines)];
	};
	globalThis.fetch = async (input, init) => {
		assert.equal(input, "https://chatgpt.com/backend-api/wham/usage");
		assert.equal((init?.headers as Record<string, string>)["ChatGPT-Account-Id"], "account");
		calls++;
		if (fail) throw new Error("offline");
		return Response.json({ rate_limit: {
			primary_window: { used_percent: 2, limit_window_seconds: 18000, reset_at: Math.floor(Date.now() / 1000) + 3600 },
			secondary_window: { used_percent: weekly, limit_window_seconds: 604800, reset_at: Math.floor(Date.now() / 1000) + 86400 },
		} });
	};
	const message = fauxAssistantMessage("hello");
	message.usage.cost.total = 1.25;
	pi.session.sessionManager.appendMessage(message);
	const model = pi.session.model!;
	const priced = { ...model, cost: { ...model.cost, input: 1, output: 1 } };
	await pi.session.setModel(priced);
	assert.match(plain(pi.ui.footer.render(200))[0], /\$1\.250/);
	await pi.session.setModel({ ...priced, provider: "openai-codex" });
	await until(() => plain(pi.ui.footer.render(200))[0].includes("5h 2%"));
	assert.match(plain(pi.ui.footer.render(200))[0], /5h 2% reset \d+h\d+m │ 7d 8% reset \d+d\d+h$/);
	assert.deepEqual(steps(), [
		"openai-codex/faux-1 │ ⎇ fix/nested-repo-ignore │ Context ━ 2/128k (<1%) │ 5h 2% reset │ 7d 8% reset",
		"openai-codex/faux-1 │ ⎇ fix/nes…o-ignore │ Context ━ 2/128k (<1%) │ 5h 2% reset │ 7d 8% reset",
		"openai-codex/faux-1 │ ⎇ fix/nes…o-ignore │ ━ 2/128k (<1%) │ 5h 2% reset │ 7d 8% reset",
		"openai-codex/faux-1 │ ⎇ fix/nes…o-ignore │ ━ 2/128k (<1%) │ 5h 2% reset │ 7d 8%",
		"openai-codex/faux-1 │ ⎇ fix/nes…o-ignore │ ━ 2/128k (<1%) │ 5h 2% │ 7d 8%",
		"openai-codex/faux-1 │ ⎇ fix/nes…o-ignore │ ━ 2/128k (<1%) │ 5h 2%",
		"openai-codex/faux-1 │ ⎇ fix/nes…o-ignore │ ━ <1% │ 5h 2%",
		"openai-codex/faux-1 │ ⎇ fix/nes…o-ignore │ ctx <1% │ 5h 2%",
		"openai-codex/faux-1 │ ⎇ fix/nes…o-ignore │ ctx <1%",
		"openai-codex/faux-1 │ ctx <1%",
		"faux-1 │ ctx <1%",
	]);
	assert.doesNotMatch(plain(pi.ui.footer.render(200))[0], /\$/);
	const codexMessage = structuredClone(fauxAssistantMessage("subscription reply"));
	codexMessage.provider = "openai-codex";
	codexMessage.usage.cost.total = 5;
	pi.session.sessionManager.appendMessage(codexMessage);
	await pi.session.setModel(priced);
	assert.match(plain(pi.ui.footer.render(200))[0], /\$1\.250/);
	await pi.session.setModel(model);
	assert.doesNotMatch(plain(pi.ui.footer.render(200))[0], /\$|5h /);
	// A limit that's nearly reached stays, and its reset goes only before the provider
	weekly = 85;
	await pi.session.setModel({ ...priced, provider: "openai-codex" });
	await until(() => plain(pi.ui.footer.render(200))[0].includes("7d 85%"));
	assert.deepEqual(steps().slice(-3), ["openai-codex/faux-1 │ ctx <1% │ 7d 85% reset", "openai-codex/faux-1 │ ctx <1% │ 7d 85%", "faux-1 │ ctx <1% │ 7d 85%"]);
	await pi.session.setModel(model);
	fail = true;
	await pi.session.setModel({ ...priced, provider: "openai-codex" });
	await until(() => calls === 3);
	await until(() => plain(pi.ui.footer.render(200))[0].includes("Codex usage unavailable"));
	await pi.dispose();
});

test("a delayed Codex response cannot overwrite a newer model's footer", async (t) => {
	const pi = await startPi({ extensions });
	const originalFetch = globalThis.fetch;
	t.after(() => { globalThis.fetch = originalFetch; });
	const token = `x.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "account" } })).toString("base64url")}.x`;
	pi.session.modelRuntime.checkAuth = async () => ({ source: "test", type: "api_key" });
	pi.session.modelRuntime.getAuth = async () => ({ auth: { apiKey: token } });
	let finish!: (response: Response) => void;
	globalThis.fetch = () => new Promise((resolve) => { finish = resolve; });
	const model = pi.session.model!;
	await pi.session.setModel({ ...model, provider: "openai-codex" });
	await until(() => finish);
	await pi.session.setModel(model);
	finish(Response.json({ rate_limit: { primary_window: { used_percent: 5, limit_window_seconds: 18000, reset_at: Date.now() / 1000 + 1000 } } }));
	await new Promise((resolve) => setImmediate(resolve));
	await pi.session.setModel({ ...model, provider: "openai-codex" });
	assert.match(plain(pi.ui.footer.render(200))[0], /Codex usage unavailable/);
	await pi.dispose();
});

test("in a narrower terminal the bar shrinks, then details go, but never the model and the context percentage", async () => {
	const pi = await startPi({ extensions });
	pi.ui.footerData.getExtensionStatuses = () => new Map([["a-ext", "a long status that will not fit"]]);
	for (const [width, shown] of [
		[200, /^faux\/faux-1 │ ⎇ main │ Context ━{16} 0\/128k \(0%\) │ a long status that will not fit$/],
		[50, /^faux\/faux-1 │ ⎇ main │ Context ━{5,15} 0\/128k \(0%\)$/],
		[42, /^faux\/faux-1 │ ⎇ main │ ━{5,16} 0\/128k \(0%\)$/],
		[29, /^faux\/faux-1 │ ⎇ main │ ctx 0%$/],
		[15, /^faux-1 │ ctx 0%$/],
	] as const) {
		const [line] = plain(pi.ui.footer.render(width));
		assert.match(line, shown);
		assert.ok(visibleWidth(line) <= width);
	}
	await pi.dispose();
});

test("a click on the context shows what fills it, adding up to what the model counted", async () => {
	const pi = await startPi({
		extensions,
		replies: [
			fauxAssistantMessage(fauxToolCall("bash", { command: 'cd "/some where" && seq 1 3000' }), { stopReason: "toolUse" }),
			fauxAssistantMessage(fauxToolCall("write", { path: "notes/a.txt", content: "word ".repeat(400) }), { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		],
	});
	const click = (x: number) => pi.ui.footer.handleMouse({ type: "click", button: "left", x, y: 0 });
	const contextAt = () => plain(pi.ui.footer.render(120))[0].indexOf("Context");
	// Before the first message there's no count yet
	click(contextAt());
	assert.match(plain(pi.ui.open!.component.render(100)).join("\n"), /about [1-9][\s\S]*Instructions +[\d.]+k? +100%/);
	click(contextAt());
	await pi.session.prompt("count");
	const x = contextAt();
	assert.equal(click(0), undefined);
	click(x);
	const { component } = pi.ui.open!;
	const show = (width = 100) => plain(component.render(width));
	const tokens = (text: string) => Number.parseFloat(text) * (text.endsWith("k") ? 1000 : 1);
	const sizes = show().flatMap((line) => /● .*? {2,}([\d.]+k?) /.exec(line)?.[1] ?? []).map(tokens);
	const total = tokens(/Context {2}([\d.]+k?) of/.exec(show()[0])![1]);
	assert.ok(sizes.length > 3 && Math.abs(sizes.reduce((sum, size) => sum + size, 0) - total) < 500, `${sizes} of ${total}`);
	assert.match(show().join("\n"), /Files changed .*\n/);

	const row = show().findIndex((line) => line.includes("Commands"));
	component.handleMouse({ type: "click", button: "left", x: 5, y: row });
	assert.match(show()[row + 1], /\$ seq 1 3000/);
	for (let width = 12; width < 160; width++) {
		for (const line of component.render(width)) assert.ok(visibleWidth(line) <= width, `${width}: ${line}`);
		assert.match(show(width)[0], /^╭.*╮$/);
	}
	// A second click on the bar closes the card
	click(x);
	assert.equal(pi.ui.open, undefined);
	await pi.dispose();
});
