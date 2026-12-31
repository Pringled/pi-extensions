import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { madeSince, written } from "../extensions/files.ts";
import { fauxAssistantMessage, fauxToolCall, plain, startPi, theme, until } from "../../../test/harness.mts";

const extensions = ["packages/pi-outputs/extensions/artifacts.ts"];
const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
const bash = (command: string) => call("bash", { command });
const write = (path: string, content: string) => call("write", { path, content });

/** Opens the list and returns its component and rows, without the frame. */
async function open(pi: Awaited<ReturnType<typeof startPi>>) {
	await new Promise((resolve) => setTimeout(resolve));
	void pi.command("/artifacts");
	await until(() => pi.ui.open);
	// The list, or the preview on top of it
	const component = { render: (width: number) => pi.ui.open!.component.render(width), handleInput: (data: string) => pi.ui.open!.component.handleInput(data) };
	const rows = () => plain(component.render(140)).slice(2, -2).map((line) => line.slice(2, -2).trim());
	return { component, rows };
}

test("files made by Pi, commands and background jobs are listed, and the project's own files and junk aren't", async () => {
	const sibling = `sibling-${process.pid}`;
	const pi = await startPi({
		extensions,
		replies: [
			write("report.html", "<h1>hi</h1>"),
			write("stats.py", "x = 1"),
			write(".notes/plan.md", "# Plan"),
			call("edit", { path: "notes.md", edits: [{ oldText: "old", newText: "new" }] }),
			call("edit", { path: "report.html", edits: [{ oldText: "hi", newText: "hello" }] }),
			bash('cd "$PWD" && echo a > plots/loss.svg; echo b > node_modules/junk.html; echo c > tracked.csv; echo d > README.md'),
			fauxAssistantMessage("done"),
			bash("ls > /dev/null"),
			bash("mv plots/loss.svg readme-loss.svg; for i in $(seq 1 30); do echo $i > plots/$i.png; done"),
			bash(`ls; echo a > gone.csv; echo b > ../${sibling}/tracked.csv; echo b > nested/tracked.csv`),
			bash("rm gone.csv"),
			fauxAssistantMessage("done, and late.csv is there too"),
		],
	});
	mkdirSync(join(pi.cwd, "plots"));
	mkdirSync(join(pi.cwd, "node_modules"));
	for (const name of ["tracked.csv", "old.png", "notes.md"]) {
		writeFileSync(join(pi.cwd, name), "old");
		utimesSync(join(pi.cwd, name), 1, 1);
	}
	execFileSync("git", ["init", "-q"], { cwd: pi.cwd });
	execFileSync("git", ["add", "tracked.csv"], { cwd: pi.cwd });
	const other = join(pi.cwd, "..", sibling);
	for (const repo of [other, join(pi.cwd, "nested")]) {
		mkdirSync(repo);
		writeFileSync(join(repo, "tracked.csv"), "old");
		execFileSync("git", ["init", "-q"], { cwd: repo });
		execFileSync("git", ["add", "tracked.csv"], { cwd: repo });
	}
	await pi.session.prompt("go");
	// The user's own
	writeFileSync(join(pi.cwd, "mine.md"), "# Mine");
	// Made while nothing ran here, too long ago to be the next command's. Pi only names the first one
	writeFileSync(join(pi.cwd, "late.csv"), "a,b");
	writeFileSync(join(pi.cwd, "other-session.html"), "<p>");
	await new Promise((resolve) => setTimeout(resolve, 1100));
	await pi.session.prompt("go on");
	assert.equal(readFileSync(join(pi.cwd, "notes.md"), "utf8"), "new");
	// Each run that made something leaves a line in the conversation, and a click on it opens the list or closes it
	const made: any[] = pi.session.sessionManager.getBranch().filter((entry: any) => entry.customType === "artifacts-made");
	const lines = made.map((entry) => pi.session.extensionRunner.getEntryRenderer("artifacts-made")!(entry, { expanded: false } as any, theme) as any);
	assert.deepEqual(plain(lines[0].render(80)), ["  Artifacts   loss.svg, report.html · alt+a"]);
	assert.equal(readFileSync(join(other, "tracked.csv"), "utf8").trim(), "b");
	rmSync(other, { recursive: true });
	assert.ok(made[1].data.includes("late.csv") && !made[1].data.some((name: string) => /mine|gone|tracked|other/.test(name)));
	assert.match(plain(lines[1].render(80))[0], /^ {2}Artifacts {3}\d+\.png, .* and \d+ more · alt\+a$/);
	assert.match(plain(lines[1].render(30))[0], /^ {2}Artifacts {3}\d+ files · alt\+a$/);
	lines[0].handleMouse({ type: "click", button: "left" });
	await until(() => pi.ui.open);
	lines[0].handleMouse({ type: "click", button: "left" });
	await until(() => !pi.ui.open);
	const { rows, component } = await open(pi);
	assert.equal(rows().filter((row) => /plots\/\d+\.png/.test(row)).length, 10);
	const others = rows().filter((row) => !row.includes(".png"));
	assert.equal(others.length, 3);
	assert.match(others.join("\n"), /late\.csv +table .* just now$/m);
	assert.match(others.join("\n"), /readme-loss\.svg +image .* \$ echo a > plots\/loss\.svg/);
	assert.match(others.join("\n"), /report\.html +page .* written by Pi/);
	for (let width = 12; width < 160; width++) {
		for (const line of component.render(width)) assert.ok(visibleWidth(line) <= width, `${width}: ${line}`);
		assert.match(plain(component.render(width))[0], /^╭.*╮$/);
	}
	await pi.dispose();
});

test("Markdown that a background job writes is listed, but not what's written while nothing runs", async (t) => {
	const running = Symbol.for("pi-background.running");
	t.after(() => delete (globalThis as any)[running]);
	const pi = await startPi({ extensions, replies: [bash("true"), ...["Started, it writes report.md", "It's done", "hi"].map((text) => fauxAssistantMessage(text))] });
	(globalThis as any)[running] = () => 1;
	await pi.session.prompt("start a job");
	writeFileSync(join(pi.cwd, "report.md"), "# Report");
	writeFileSync(join(pi.cwd, "notes.md"), "# Mine");
	(globalThis as any)[running] = () => 0;
	await pi.session.prompt("the job is done");
	writeFileSync(join(pi.cwd, "mine.md"), "# Mine");
	await pi.session.prompt("hi");
	assert.match((await open(pi)).rows().join("\n"), /^▸ ● report\.md .* made while a job ran$/);
	await pi.dispose();
});

test("a new session doesn't inherit unnamed files from an earlier background job", async (t) => {
	const running = Symbol.for("pi-background.running");
	t.after(() => delete (globalThis as any)[running]);
	const pi = await startPi({ extensions, replies: ["Started", "Still running", "The old report.md is unrelated"].map((text) => fauxAssistantMessage(text)) });
	(globalThis as any)[running] = () => 1;
	await pi.session.prompt("start");
	const report = join(pi.cwd, "report.md");
	writeFileSync(report, "# Old report");
	utimesSync(report, new Date(Date.now() + 1000), new Date(Date.now() + 1000));
	await pi.session.prompt("wait");
	utimesSync(report, 1, 1);
	pi.session.sessionManager.newSession();
	await pi.runner.emit({ type: "session_start", reason: "new" });
	(globalThis as any)[running] = () => 0;
	await pi.session.prompt("new work");
	assert.ok(!pi.session.sessionManager.getBranch().some((entry: any) => entry.customType === "artifacts" && entry.data.some((file: any) => basename(file.path) === "report.md")));
	await pi.dispose();
});

test("a file named in the output is found outside the project, and long output without spaces doesn't take long", () => {
	const folder = mkdtempSync(join(tmpdir(), "artifacts-"));
	writeFileSync(join(folder, "out.pdf"), "x");
	writeFileSync(join(folder, "loss curve.png"), "x");
	const started = performance.now();
	const found = madeSince(folder, 0, `${"a/b+c".repeat(20_000)}`, new Set());
	assert.ok(performance.now() - started < 500);
	assert.equal(found.length, 2);
	const other = mkdtempSync(join(tmpdir(), "artifacts-"));
	assert.equal(madeSince(other, 0, `Saved to ${join(folder, "out.pdf")}. Also "${join(folder, "loss curve.png")}"`, new Set()).length, 2);
	if (process.platform !== "win32") {
		const escaped = join(folder, "loss curve.png").replace(/ /g, "\\ ");
		assert.equal(madeSince(other, 0, `plot > ${escaped}`, new Set()).length, 1);
	}
	symlinkSync(folder, join(other, "link"), "junction");
	assert.ok(found.some((file) => file.path === written("out.pdf", join(other, "link"))!.path));
	for (const dir of [folder, other]) rmSync(dir, { recursive: true });
});

test("unquoted artifact paths can contain parentheses", (t) => {
	const folder = mkdtempSync(join(tmpdir(), "artifacts-"));
	const other = mkdtempSync(join(tmpdir(), "artifacts-"));
	t.after(() => { rmSync(folder, { recursive: true }); rmSync(other, { recursive: true }); });
	const path = join(folder, "plot(1).png");
	writeFileSync(path, "x");
	for (const text of [`Saved to ${path}`, `Saved (${path})`]) assert.equal(madeSince(other, 0, text, new Set()).length, 1);
});

test("commands that run at the same time get their own files", async () => {
	const pi = await startPi({
		extensions,
		replies: [
			fauxAssistantMessage([fauxToolCall("bash", { command: "sleep 0.3; echo a > $(echo slow).svg; sleep 0.4" }), fauxToolCall("bash", { command: "echo a > $(echo un)named.svg" }), fauxToolCall("bash", { command: "echo quick" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		],
	});
	await pi.session.prompt("go");
	const list = (await open(pi)).rows().join("\n");
	assert.match(list, /slow\.svg .*\$ sleep 0\.3/);
	// Nothing says which command made this one
	assert.match(list, /unnamed\.svg .* just now$/m);
	await pi.dispose();
});

test("a preview shows a table or text, also when the file goes away while the list is open", async () => {
	const pi = await startPi({
		extensions,
		replies: [write("runs.csv", 'run,loss,note\n1,0.5,"two\nlines, one cell"\n2,0.4,\n' + "3,0.3,\n".repeat(50)), write("report.md", "# Report\n\nAll **good**."), fauxAssistantMessage("done"), bash("rm runs.csv report.md; echo a > new.csv"), fauxAssistantMessage("done")],
	});
	await pi.session.prompt("go");
	const { component, rows } = await open(pi);
	const names = rows().map((row) => /[\w.]+\.\w+/.exec(row)![0]);
	component.handleInput(" ");
	const previews: Record<string, string> = {};
	for (const name of names) {
		previews[name] = rows().join("\n");
		assert.equal(component.render(100).length, 40, previews[name]);
		component.handleInput("\x1b[C");
	}
	// The names of the columns stay when the table scrolls
	component.handleInput("\x1b[6~");
	assert.match(rows().join("\n"), /run.*loss.*note/);
	assert.doesNotMatch(rows().join("\n"), /two lines/);
	assert.match(previews["report.md"], /All good\./);
	assert.match(previews["runs.csv"], /run.*loss.*note[^]*1.*0\.5.*two lines, one cell[^]*2.*0\.4/);
	await pi.session.prompt("clean up");
	component.handleInput("\x1b[D");
	assert.ok(component.render(100).length);
	component.handleInput("\x1b");
	assert.equal(rows().length, 2);
	component.handleInput("\x1b");
	assert.equal(pi.ui.open, undefined);
	const again = await open(pi);
	assert.match(again.rows().join("\n"), /^▸ ● new\.csv.*$/);
	await pi.dispose();
});

test("enter opens Markdown and tables in Pi, where they scroll, and Markdown drafts in a temporary folder aren't listed", async () => {
	const folder = mkdtempSync(join(tmpdir(), "artifacts-"));
	const lines = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join("\n\n");
	const pi = await startPi({
		extensions,
		replies: [write("long.md", lines), write(join(folder, "draft.md"), "# Draft"), bash(`echo a > '${join(folder, "other.md")}'; echo a > '${join(folder, "plot.svg")}'`), fauxAssistantMessage("done")],
	});
	await pi.session.prompt("go");
	const { component, rows } = await open(pi);
	assert.deepEqual(rows().map((row) => /[\w.]+\.\w+/.exec(row)![0]), ["plot.svg", "long.md"]);
	component.handleInput("\x1b[B");
	component.handleInput("\r");
	pi.ui.tui.terminal.rows = 6;
	assert.match(plain(component.render(100))[1], /line 1/);
	component.handleInput("\x1b[6~");
	assert.doesNotMatch(plain(component.render(100))[1], /line 1/);
	component.handleInput("\x1b[5~");
	assert.match(plain(component.render(100))[1], /line 1/);
	pi.ui.tui.terminal.rows = 40;
	const height = rows().length;
	assert.equal(rows()[0], "line 1");
	component.handleInput("\x1b[B");
	component.handleInput("\x1b[B");
	assert.equal(rows()[0], "line 2");
	for (let i = 0; i < 50; i++) component.handleInput("\x1b[6~");
	assert.equal(rows().at(-1), "line 100");
	assert.equal(rows().length, height);
	assert.equal(component.render(100).length, 40);
	assert.match(plain(component.render(100)).at(-1)!, / 100% ─╯$/);
	// Back at once from the very end
	component.handleInput("\x1b[A");
	assert.equal(rows().at(-1), "");
	await pi.dispose();
	rmSync(folder, { recursive: true });
});
