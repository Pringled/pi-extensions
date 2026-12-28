import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall, plain, startPi } from "../../../test/harness.mts";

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

test("a change made outside Pi is called out, and declining leaves the file alone", async () => {
	const { pi, file, afterFirstRun } = await twoRuns();
	writeFileSync(file, "mine\n");
	pi.ui.answers.push(false);

	await pi.session.navigateTree(afterFirstRun.id);
	assert.match(String(pi.ui.dialogs[0].body), /notes\.txt {2}\(changed since Pi's last edit/);
	assert.equal(readFileSync(file, "utf8"), "mine\n");
	await pi.dispose();
});

test("the changes view shows one diff per file since your last message that changed files, and further back with ←", async () => {
	const edit = (path: string, oldText: string, newText: string) => fauxAssistantMessage(fauxToolCall("edit", { path, edits: [{ oldText, newText }] }));
	const items: Record<string, { text?: string; open: () => void }> = {};
	(globalThis as any)[Symbol.for("pi-context-bar.item")] = (key: string, text: string | undefined, open: () => void) => (items[key] = { text, open });
	const pi = await startPi({
		extensions,
		replies: [
			fauxAssistantMessage(fauxToolCall("write", { path: "a.txt", content: "one\ntwo\n" })),
			fauxAssistantMessage("Written."),
			edit("a.txt", "two", "wrong"),
			edit("a.txt", "wrong", "right"),
			fauxAssistantMessage(fauxToolCall("write", { path: "b.txt", content: "new\n" })),
			fauxAssistantMessage("Edited."),
			fauxAssistantMessage("You're welcome."),
			edit("a.txt", "right", "last"),
			fauxAssistantMessage("Edited."),
		],
	});
	const shown = (width = 100) => plain(pi.ui.open!.component.render(width));
	const diff = () => shown().slice(1, -1).map((line) => line.replace(/^│ | *│$/g, "").trim()).filter(Boolean);
	const press = (key: string) => pi.ui.open!.component.handleInput(key);
	assert.equal(items.changes.text, undefined);
	await pi.command("/changes");
	assert.match(pi.ui.notes.at(-1)!.message, /hasn't changed any files/);

	await pi.session.prompt("write a");
	await pi.session.prompt("fix a and add b");
	// A message that changes nothing leaves the count
	await pi.session.prompt("thanks");
	assert.equal(items.changes.text, "2 files changed");

	void pi.command("/changes");
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.match(shown()[0], /^╭─ Changes since "fix a and add b" · 2 files \+2 −1 ─+ ← earlier · enter fold · esc close ─╮$/);
	assert.deepEqual(diff().map((line) => line.replace(/\s+/g, " ")), ["▾ a.txt +1 −1", "1 one", "-2 two", "+2 right", "▾ b.txt +1", "+1 new"]);
	press("\r");
	assert.match(diff()[1], /^▾ b\.txt/);
	press("\x1b[D");
	assert.match(shown()[0], /Changes since "write a" · 2 messages · 2 files \+3 ─+ → later/);
	for (const width of [20, 40, 60, 100]) for (const line of shown(width)) assert.equal(line.length, width);
	items.changes.open();
	assert.equal(pi.ui.open, undefined);

	// Changed by hand before Pi's next edit, which isn't Pi's change
	writeFileSync(join(pi.cwd, "a.txt"), "one\nright\nmine\n");
	await pi.session.prompt("once more");
	assert.equal(items.changes.text, "1 file changed");
	items.changes.open();
	await new Promise((resolve) => setTimeout(resolve, 20));
	press("\x1b[D");
	assert.deepEqual(diff().filter((line) => /^[-+]|in between/.test(line)).map((line) => line.replace(/\s+/g, " ")), ["-2 two", "+2 right", "changed in between, not by Pi's edits", "-2 right", "+2 last"]);
	pi.ui.open!.done();
	delete (globalThis as any)[Symbol.for("pi-context-bar.item")];
	await pi.dispose();
});
