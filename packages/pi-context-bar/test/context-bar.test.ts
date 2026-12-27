import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { fauxAssistantMessage, plain, startPi, until } from "../../../test/harness.mts";

const extensions = ["packages/pi-context-bar/extensions/context-bar.ts"];

test("the footer shows the model, branch, context and other extensions' statuses", async () => {
	const pi = await startPi({ extensions, replies: [fauxAssistantMessage("hi")] });
	pi.ui.footerData.getExtensionStatuses = () => new Map([["b-ext", "second"], ["a-ext", "first\n  status"]]);
	await pi.session.prompt("hello");
	const [line] = plain(pi.ui.footer.render(200));
	assert.match(line, /^faux\/faux-1 │ ⎇ main │ Context ━+ \d+k?\/128k \(<?\d+%\) │ first status │ second$/);
	await pi.dispose();
});

test("switching between API, local and Codex models changes the footer and refreshes usage", async (t) => {
	const pi = await startPi({ extensions });
	const originalFetch = globalThis.fetch;
	t.after(() => { globalThis.fetch = originalFetch; });
	const token = `x.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "account" } })).toString("base64url")}.x`;
	pi.session.modelRuntime.checkAuth = async () => ({ source: "test", type: "api_key" });
	pi.session.modelRuntime.getAuth = async () => ({ auth: { apiKey: token } });
	let fail = false;
	let calls = 0;
	globalThis.fetch = async (input, init) => {
		assert.equal(input, "https://chatgpt.com/backend-api/wham/usage");
		assert.equal((init?.headers as Record<string, string>)["ChatGPT-Account-Id"], "account");
		calls++;
		if (fail) throw new Error("offline");
		return Response.json({ rate_limit: {
			primary_window: { used_percent: 2, limit_window_seconds: 18000, reset_at: Math.floor(Date.now() / 1000) + 3600 },
			secondary_window: { used_percent: 8, limit_window_seconds: 604800, reset_at: Math.floor(Date.now() / 1000) + 86400 },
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
	assert.match(plain(pi.ui.footer.render(200))[0], /5h 2% · reset .* │ 7d 8% · reset/);
	assert.doesNotMatch(plain(pi.ui.footer.render(200))[0], /\$/);
	const codexMessage = structuredClone(fauxAssistantMessage("subscription reply"));
	codexMessage.provider = "openai-codex";
	codexMessage.usage.cost.total = 5;
	pi.session.sessionManager.appendMessage(codexMessage);
	await pi.session.setModel(priced);
	assert.match(plain(pi.ui.footer.render(200))[0], /\$1\.250/);
	await pi.session.setModel(model);
	assert.doesNotMatch(plain(pi.ui.footer.render(200))[0], /\$|5h /);
	fail = true;
	await pi.session.setModel({ ...priced, provider: "openai-codex" });
	await until(() => calls === 2);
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
		[27, /^faux\/faux-1 │ ⎇ main │ (━+ )?0%$/],
		[12, /^faux-1 │ 0%$/],
	] as const) {
		const [line] = plain(pi.ui.footer.render(width));
		assert.match(line, shown);
		assert.ok(visibleWidth(line) <= width);
	}
	await pi.dispose();
});
