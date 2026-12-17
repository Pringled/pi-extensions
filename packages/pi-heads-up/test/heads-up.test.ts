import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall, startPi, until } from "../../../test/harness.mts";

const extensions = ["packages/pi-heads-up/extensions/heads-up.ts"];
const threeCalls = fauxAssistantMessage([1, 2, 3].map((n) => fauxToolCall("bash", { command: `echo ${n}` })));

for (const [reply, shown] of [["The tests weren't run.", ["", "✦ heads-up: The tests weren't run."]], ["NONE", undefined]] as const) {
	test(`after real work, a heads-up reply of "${reply}" ${shown ? "shows under the reply" : "shows nothing"}`, async () => {
		const pi = await startPi({ extensions, replies: [threeCalls, fauxAssistantMessage("All done."), fauxAssistantMessage(reply)] });
		await pi.session.prompt("do it");
		await until(() => pi.faux.getPendingResponseCount() === 0);
		if (shown) assert.deepEqual(await until(() => pi.ui.widget("heads-up")), shown);
		else {
			await new Promise((r) => setTimeout(r, 50));
			assert.equal(pi.ui.widget("heads-up"), undefined);
		}
		await pi.dispose();
	});
}

test("the second look starts from the messages pi last sent, so it reuses their prompt cache", async () => {
	const fold = join(mkdtempSync(join(tmpdir(), "fold-ext-")), "fold.ts");
	writeFileSync(fold, `export default (pi) => pi.on("context", async (event) => ({ messages: event.messages.slice(1) }));\n`);
	const seen: any[][] = [];
	const look = (reply: ReturnType<typeof fauxAssistantMessage>) => (context: any) => (seen.push(context.messages), reply);
	const pi = await startPi({
		extensions: [fold, "packages/pi-heads-up/extensions/heads-up.ts"],
		replies: [threeCalls, look(fauxAssistantMessage("All done.")), look(fauxAssistantMessage("NONE"))],
	});
	await pi.session.prompt("do it");
	await until(() => pi.faux.getPendingResponseCount() === 0);
	assert.equal(seen.length, 2);
	// The folded messages pi sent, then its reply and the question for the second look
	assert.deepEqual(seen[1].slice(0, -2), seen[0]);
	assert.equal(seen[1].at(-2).role, "assistant");
	assert.match(seen[1].at(-1).content[0].text, /^\[Heads-up mode\]/);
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
	assert.equal(pi.ui.widget("heads-up"), undefined);
	await pi.dispose();
});
