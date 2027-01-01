import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, plain, startPi, theme } from "../../../test/harness.mts";

const extensions = ["packages/pi-away/extensions/away.ts"];

test("/recap adds the model's recap to the conversation, and the model doesn't see it", async () => {
	let sent = "";
	const pi = await startPi({
		extensions,
		replies: [fauxAssistantMessage("Fixed `parse()`.\n\nNext: run the tests."), (context: any) => ((sent = JSON.stringify(context.messages)), fauxAssistantMessage("ok"))],
	});
	await pi.command("/recap");
	const entry: any = pi.session.sessionManager.getBranch().find((e: any) => e.customType === "recap");
	const lines = (width: number) => plain(pi.session.extensionRunner.getEntryRenderer("recap")!(entry, { expanded: false } as any, theme)!.render(width));
	assert.deepEqual(lines(100), ["  Recap       Fixed parse(). Next: run the tests."]);
	assert.deepEqual(lines(35), ["  Recap       Fixed parse(). Next:", "              run the tests."]);

	await pi.session.prompt("go on");
	assert.doesNotMatch(sent, /Fixed parse/);
	await pi.dispose();
});

test("/recap starts from the messages pi last sent, so it reuses their prompt cache", async () => {
	const seen: any[][] = [];
	const look = (reply: ReturnType<typeof fauxAssistantMessage>) => (context: any) => (seen.push(context.messages), reply);
	const pi = await startPi({
		extensions: ["test/fold.ts", ...extensions],
		replies: [fauxAssistantMessage("First reply."), look(fauxAssistantMessage("Second reply.")), look(fauxAssistantMessage("Recap."))],
	});
	await pi.session.prompt("first");
	await pi.session.prompt("second");
	await pi.command("/recap");
	assert.equal(seen.length, 2);
	// The folded messages pi sent, then its reply and the question
	assert.deepEqual(seen[1].slice(0, -2), seen[0]);
	await pi.dispose();
});

test("/recap says so when the model can't write one", async () => {
	const pi = await startPi({ extensions, replies: [fauxAssistantMessage("", { stopReason: "error", errorMessage: "overloaded" })] });
	await pi.command("/recap");
	assert.ok(!pi.session.sessionManager.getBranch().some((e: any) => e.customType === "recap"));
	assert.deepEqual(pi.ui.notes, [{ message: "Couldn't write a recap", type: "warning" }]);
	await pi.dispose();
});
