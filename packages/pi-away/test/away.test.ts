import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fauxAssistantMessage, startPi } from "../../../test/harness.mts";

const extensions = ["packages/pi-away/extensions/away.ts"];

test("/recap shows the model's recap on one line, and the next run clears it", async () => {
	const pi = await startPi({ extensions, replies: [fauxAssistantMessage("Fixed `parse()`.\n\nNext: run the tests."), fauxAssistantMessage("ok")] });
	await pi.command("/recap");
	assert.deepEqual(pi.ui.widget("recap"), ["", "※ recap: Fixed parse(). Next: run the tests."]);

	await pi.session.prompt("go on");
	assert.equal(pi.ui.widget("recap"), undefined);
	await pi.dispose();
});

test("/recap starts from the messages pi last sent, so it reuses their prompt cache", async () => {
	const fold = join(mkdtempSync(join(tmpdir(), "fold-ext-")), "fold.ts");
	writeFileSync(fold, `export default (pi) => pi.on("context", async (event) => ({ messages: event.messages.slice(1) }));\n`);
	const seen: any[][] = [];
	const look = (reply: ReturnType<typeof fauxAssistantMessage>) => (context: any) => (seen.push(context.messages), reply);
	const pi = await startPi({
		extensions: [fold, extensions[0]],
		replies: [fauxAssistantMessage("First reply."), look(fauxAssistantMessage("Second reply.")), look(fauxAssistantMessage("Recap."))],
	});
	await pi.session.prompt("first");
	await pi.session.prompt("second");
	await pi.command("/recap");
	assert.equal(seen.length, 2);
	// The folded messages pi sent, then its reply and the question for the recap
	assert.deepEqual(seen[1].slice(0, -2), seen[0]);
	assert.equal(seen[1].at(-2).role, "assistant");
	assert.match(seen[1].at(-1).content[0].text, /^\[Recap mode\]/);
	await pi.dispose();
});

test("/recap says so when the model can't write one", async () => {
	const pi = await startPi({ extensions, replies: [fauxAssistantMessage("", { stopReason: "error", errorMessage: "overloaded" })] });
	await pi.command("/recap");
	assert.equal(pi.ui.widget("recap"), undefined);
	assert.deepEqual(pi.ui.notes, [{ message: "Couldn't write a recap", type: "warning" }]);
	await pi.dispose();
});
