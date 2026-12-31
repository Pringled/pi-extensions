import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, plain, startPi, theme, until } from "../../../test/harness.mts";

const extensions = ["packages/pi-away/extensions/away.ts"];

test("/recap adds the model's recap to the conversation, and the model doesn't see it", async () => {
	let sent = "";
	const pi = await startPi({
		extensions,
		replies: [fauxAssistantMessage("Fixed \x1b[2J`parse()`.\n\nNext: run the tests."), (context: any) => ((sent = JSON.stringify(context.messages)), fauxAssistantMessage("ok"))],
	});
	await pi.command("/recap");
	const entry: any = pi.session.sessionManager.getBranch().find((e: any) => e.customType === "recap");
	assert.equal(entry.data, "Fixed parse(). Next: run the tests.");
	const restored = pi.session.extensionRunner.getEntryRenderer("recap")!({ data: "\x1b[2JOld recap" } as any, { expanded: false } as any, theme)!;
	assert.ok(!restored.render(80).join("").includes("\x1b[2J"));
	const lines = (width: number) => plain(pi.session.extensionRunner.getEntryRenderer("recap")!(entry, { expanded: false } as any, theme)!.render(width));
	assert.deepEqual(lines(100), ["  Recap  Fixed parse(). Next: run the tests."]);
	assert.deepEqual(lines(35), ["  Recap  Fixed parse(). Next: run", "         the tests."]);
	const narrow = lines(12);
	assert.ok(narrow.every((line) => line.length <= 12));
	assert.match(narrow.join(" "), /Fixed parse\(\)/);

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

test("a new recap cancels an older one that is still running", async () => {
	const signals: AbortSignal[] = [];
	const finish: ((reply: ReturnType<typeof fauxAssistantMessage>) => void)[] = [];
	const pending = (_context: unknown, options: any) => {
		signals.push(options.signal);
		return new Promise<ReturnType<typeof fauxAssistantMessage>>((resolve) => finish.push(resolve));
	};
	const pi = await startPi({ extensions, replies: [pending, pending] });
	const first = pi.command("/recap");
	await until(() => signals.length === 1);
	const second = pi.command("/recap");
	await until(() => signals.length === 2);
	assert.equal(signals[0].aborted, true);
	finish[0](fauxAssistantMessage("Old recap."));
	finish[1](fauxAssistantMessage("Current recap."));
	await Promise.all([first, second]);
	assert.deepEqual(pi.session.sessionManager.getBranch().filter((e: any) => e.customType === "recap").map((e: any) => e.data), ["Current recap."]);
	assert.deepEqual(pi.ui.notes, []);
	await pi.dispose();
});

test("/recap says so when the model can't write one", async () => {
	const pi = await startPi({ extensions, replies: [fauxAssistantMessage("", { stopReason: "error", errorMessage: "overloaded" })] });
	await pi.command("/recap");
	assert.ok(!pi.session.sessionManager.getBranch().some((e: any) => e.customType === "recap"));
	assert.deepEqual(pi.ui.notes, [{ message: "Couldn't write a recap", type: "warning" }]);
	await pi.dispose();
});
