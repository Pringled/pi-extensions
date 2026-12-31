import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall, plain, startPi, theme, until } from "../../../test/harness.mts";

const extensions = ["packages/pi-heads-up/extensions/heads-up.ts"];
/** The lines of the heads-up in the conversation, if there is one. */
function headsUp(pi: Awaited<ReturnType<typeof startPi>>) {
	const entry: any = pi.session.sessionManager.getBranch().find((e: any) => e.customType === "heads-up");
	return entry && plain(pi.session.extensionRunner.getEntryRenderer("heads-up")!(entry, { expanded: false } as any, theme)!.render(100));
}
const threeCalls = fauxAssistantMessage([1, 2, 3].map((n) => fauxToolCall("bash", { command: `echo ${n}` })));

for (const [reply, shown] of [["The tests weren't run.", ["  Heads-up    The tests weren't run."]], ["NONE", undefined]] as const) {
	test(`after real work, a heads-up reply of "${reply}" ${shown ? "shows under the reply" : "shows nothing"}`, async () => {
		const pi = await startPi({ extensions, replies: [threeCalls, fauxAssistantMessage("All done."), fauxAssistantMessage(reply)] });
		await pi.session.prompt("do it");
		await until(() => pi.faux.getPendingResponseCount() === 0);
		if (shown) assert.deepEqual(await until(() => headsUp(pi)), shown);
		else {
			await new Promise((r) => setTimeout(r, 50));
			assert.equal(headsUp(pi), undefined);
		}
		await pi.dispose();
	});
}

test("a heads-up strips terminal control sequences from the model's reply", async () => {
	const pi = await startPi({ extensions, replies: [threeCalls, fauxAssistantMessage("Done."), fauxAssistantMessage("Check \x1b[2Jtests.")] });
	await pi.session.prompt("do it");
	const entry: any = await until(() => pi.session.sessionManager.getBranch().find((e: any) => e.customType === "heads-up"));
	assert.equal(entry.data, "Check tests.");
	await pi.dispose();
});

test("a heads-up fits a narrow terminal without losing its message", async () => {
	const pi = await startPi({ extensions });
	const row = pi.runner.getEntryRenderer("heads-up")!({ data: "\x1b[2JTests failed" } as any, { expanded: false } as any, theme)!;
	assert.ok(!row.render(12).join("").includes("\x1b[2J"));
	const lines = plain(row.render(12));
	assert.ok(lines.every((line) => line.length <= 12));
	assert.match(lines.join(" "), /Tests failed/);
	await pi.dispose();
});

test("the second look starts from the messages pi last sent, so it reuses their prompt cache", async () => {
	const seen: any[][] = [];
	const look = (reply: ReturnType<typeof fauxAssistantMessage>) => (context: any) => (seen.push(context.messages), reply);
	const pi = await startPi({
		extensions: ["test/fold.ts", ...extensions],
		replies: [threeCalls, look(fauxAssistantMessage("All done.")), look(fauxAssistantMessage("NONE"))],
	});
	await pi.session.prompt("do it");
	await until(() => pi.faux.getPendingResponseCount() === 0);
	assert.equal(seen.length, 2);
	// The folded messages pi sent, then its reply and the question
	assert.deepEqual(seen[1].slice(0, -2), seen[0]);
	await pi.dispose();
});

test("a session change cancels a second look still in flight", async () => {
	let signal: AbortSignal | undefined;
	let finish!: (reply: ReturnType<typeof fauxAssistantMessage>) => void;
	const pi = await startPi({
		extensions,
		replies: [threeCalls, fauxAssistantMessage("All done."), (_context, options) => {
			signal = options?.signal;
			return new Promise((resolve) => { finish = resolve; });
		}],
	});
	await pi.session.prompt("do it");
	await until(() => signal);
	await pi.runner.emit({ type: "session_start", reason: "new" });
	assert.equal(signal!.aborted, true);
	finish(fauxAssistantMessage("This belongs to the old session."));
	await pi.dispose();
});

test("a quick question doesn't get a second look", async () => {
	const pi = await startPi({ extensions, replies: [fauxAssistantMessage("Yes."), fauxAssistantMessage("unused")] });
	await pi.session.prompt("quick question");
	await new Promise((r) => setTimeout(r, 50));
	assert.equal(pi.faux.getPendingResponseCount(), 1);
	await pi.dispose();
});

test('with "send" on, the note goes to Pi as a message, and its answer to the note gets no second look', async () => {
	const pi = await startPi({
		extensions,
		settings: { headsUp: { send: true } },
		replies: [threeCalls, fauxAssistantMessage("All done."), fauxAssistantMessage("The tests weren't run."), threeCalls, fauxAssistantMessage("Ran them, they pass."), fauxAssistantMessage("unused")],
	});
	await pi.session.prompt("do it");
	await until(() => pi.faux.getPendingResponseCount() === 1);
	await new Promise((r) => setTimeout(r, 50));
	const prompts = pi.session.messages.filter((m: any) => m.role === "user").map((m: any) => JSON.stringify(m.content));
	assert.match(prompts[1], /✦ heads-up: The tests weren't run\./);
	assert.equal(pi.faux.getPendingResponseCount(), 1);
	assert.equal(headsUp(pi), undefined);
	await pi.dispose();
});
