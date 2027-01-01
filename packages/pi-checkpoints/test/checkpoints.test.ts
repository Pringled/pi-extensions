import assert from "node:assert/strict";
import { existsSync, promises as fs, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxToolCall, startPi } from "../../../test/harness.mts";

const extensions = ["packages/pi-checkpoints/extensions/checkpoints.ts"];

/** A session where Pi first writes new/dir/notes.txt, then edits it in a second run. */
async function twoRuns() {
	const pi = await startPi({
		extensions,
		replies: [
			fauxAssistantMessage(fauxToolCall("write", { path: "new/dir/notes.txt", content: "hello\n" })),
			fauxAssistantMessage("Written."),
			fauxAssistantMessage(fauxToolCall("edit", { path: "new/dir/notes.txt", edits: [{ oldText: "hello", newText: "bye" }] })),
			fauxAssistantMessage("Edited."),
		],
	});
	await pi.session.prompt("write it");
	await pi.session.prompt("edit it");
	const file = join(pi.cwd, "new/dir/notes.txt");
	assert.equal(readFileSync(file, "utf8"), "bye\n");
	const entries = pi.session.sessionManager.getEntries() as any[];
	const message = (role: string, n: number) => entries.filter((e) => e.type === "message" && e.message.role === role)[n];
	return { pi, file, firstPrompt: message("user", 0), afterFirstRun: message("assistant", 1) };
}

test("going back in the tree puts files back as they were there, and removes the folders Pi created", async () => {
	const { pi, file, firstPrompt, afterFirstRun } = await twoRuns();

	await pi.session.navigateTree(afterFirstRun.id);
	assert.equal(pi.ui.dialogs[0].title, "Restore 1 file?");
	assert.equal(readFileSync(file, "utf8"), "hello\n");

	await pi.session.navigateTree(firstPrompt.id);
	assert.match(String(pi.ui.dialogs[1].body), /^Delete these, .*\n.*notes\.txt$/);
	assert.equal(existsSync(file), false);
	assert.equal(existsSync(join(pi.cwd, "new")), false);
	assert.deepEqual(pi.ui.notes.map((n) => n.message), ["Restored 1 file", "Restored 1 file"]);
	await pi.dispose();
});

test("a file changing while it is snapshotted restores the bytes that were hashed", async (t) => {
	const pi = await startPi({ extensions, replies: [fauxAssistantMessage(fauxToolCall("write", { path: "race.txt", content: "after\n" })), fauxAssistantMessage("Written.")] });
	const file = join(pi.cwd, "race.txt");
	const initial = `before ${pi.cwd}\n`;
	writeFileSync(file, initial);
	const read = fs.readFile;
	let changed = false;
	t.mock.method(fs, "readFile", (async (...args: any[]) => {
		const content = await (read as any)(...args);
		if (args[0] === file && !changed) {
			changed = true;
			writeFileSync(file, "external edit\n");
		}
		return content;
	}) as typeof read);
	syncBuiltinESMExports();
	t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
	await pi.session.prompt("write it");
	const firstPrompt = pi.session.sessionManager.getEntries().find((e: any) => e.type === "message" && e.message.role === "user")!;
	await pi.session.navigateTree(firstPrompt.id);
	assert.equal(readFileSync(file, "utf8"), initial);
	await pi.dispose();
});

test("a missing checkpoint is reported without partially restoring files", async () => {
	const writes = (content: string) => fauxAssistantMessage(["a.txt", "b.txt"].map((path) => fauxToolCall("write", { path, content: `${path} ${content}` })));
	const pi = await startPi({ extensions, replies: [writes("before"), fauxAssistantMessage("Written."), writes("after"), fauxAssistantMessage("Changed.")] });
	await pi.session.prompt("write them");
	await pi.session.prompt("change them");
	const entries = pi.session.sessionManager.getEntries() as any[];
	const afterFirstRun = entries.filter((e) => e.type === "message" && e.message.role === "assistant")[1];
	const checkpoint = entries.filter((e) => e.type === "custom" && e.customType === "checkpoint")[1];
	rmSync(join(getAgentDir(), "checkpoints", checkpoint.data.files.at(-1).before));
	await pi.session.navigateTree(afterFirstRun.id);
	for (const name of ["a.txt", "b.txt"]) assert.equal(readFileSync(join(pi.cwd, name), "utf8"), `${name} after`);
	assert.match(pi.ui.notes.at(-1)?.message ?? "", /checkpoint.*missing/);
	await pi.dispose();
});

test("a file changed while the restore dialog is open isn't overwritten", async (t) => {
	const { pi, file, afterFirstRun } = await twoRuns();
	t.after(() => pi.dispose());
	pi.ui.answers.push(true);
	pi.ui.answers.shift = () => { writeFileSync(file, "new external edit\n"); return true; };
	await pi.session.navigateTree(afterFirstRun.id);
	assert.equal(readFileSync(file, "utf8"), "new external edit\n");
	assert.match(pi.ui.notes.at(-1)?.message ?? "", /changed.*restore/i);
});

test("a change made outside Pi is called out, and declining leaves the file alone", async () => {
	const { pi, file, afterFirstRun } = await twoRuns();
	writeFileSync(file, "mine\n");
	pi.ui.answers.push(false);

	await pi.session.navigateTree(afterFirstRun.id);
	assert.match(String(pi.ui.dialogs[0].body), /notes\.txt {2}\(changed since Pi's last edit/);
	assert.equal(readFileSync(file, "utf8"), "mine\n");
	await pi.dispose();
});
