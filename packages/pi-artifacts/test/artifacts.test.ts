import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { madeSince, written } from "../extensions/files.ts";
import { fauxAssistantMessage, fauxToolCall, plain, startPi, until } from "../../../test/harness.mts";

const extensions = ["packages/pi-artifacts/extensions/artifacts.ts"];
const call = (name: string, args: Record<string, string>) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
const bash = (command: string) => call("bash", { command });
const write = (path: string, content: string) => call("write", { path, content });

/** Opens the list and returns its component and rows, without the frame. */
async function open(pi: Awaited<ReturnType<typeof startPi>>) {
	await new Promise((resolve) => setTimeout(resolve));
	void pi.command("/artifacts");
	const { component } = await until(() => pi.ui.open);
	const rows = () => plain(component.render(140)).slice(2, -2).map((line) => line.slice(2, -2).trim());
	return { component, rows };
}

test("files made by Pi, commands and background jobs are listed, and the project's own files and junk aren't", async () => {
	const pi = await startPi({
		extensions,
		replies: [
			write("report.html", "<h1>hi</h1>"),
			write("stats.py", "x = 1"),
			write(".notes/plan.md", "# Plan"),
			bash('cd "$PWD" && echo a > plots/loss.svg; echo b > node_modules/junk.html; echo c > tracked.csv; echo d > README.md'),
			fauxAssistantMessage("done"),
			bash("ls > /dev/null"),
			bash("mv plots/loss.svg readme-loss.svg; for i in $(seq 1 30); do echo $i > plots/$i.png; done"),
			fauxAssistantMessage("done"),
		],
	});
	mkdirSync(join(pi.cwd, "plots"));
	mkdirSync(join(pi.cwd, "node_modules"));
	for (const name of ["tracked.csv", "old.png"]) {
		writeFileSync(join(pi.cwd, name), "old");
		utimesSync(join(pi.cwd, name), 1, 1);
	}
	execFileSync("git", ["init", "-q"], { cwd: pi.cwd });
	execFileSync("git", ["add", "tracked.csv"], { cwd: pi.cwd });
	await pi.session.prompt("go");
	// As a background job would after Pi stopped, too long ago to be the next command's
	writeFileSync(join(pi.cwd, "late.csv"), "a,b");
	await new Promise((resolve) => setTimeout(resolve, 1100));
	await pi.session.prompt("go on");
	const { rows, component } = await open(pi);
	assert.equal(rows().filter((row) => /plots\/\d+\.png/.test(row)).length, 10);
	const others = rows().filter((row) => !row.includes(".png"));
	assert.equal(others.length, 3);
	assert.match(others.join("\n"), /late\.csv +table .* made in the meantime/);
	assert.match(others.join("\n"), /readme-loss\.svg +image .* \$ echo a > plots\/loss\.svg/);
	assert.match(others.join("\n"), /report\.html +page .* written by Pi/);
	for (let width = 12; width < 160; width++) {
		for (const line of component.render(width)) assert.ok(visibleWidth(line) <= width, `${width}: ${line}`);
		assert.match(plain(component.render(width))[0], /^╭.*╮$/);
	}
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
	symlinkSync(folder, join(other, "link"), "junction");
	assert.ok(found.some((file) => file.path === written("out.pdf", join(other, "link"))!.path));
	for (const dir of [folder, other]) rmSync(dir, { recursive: true });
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
	assert.match(list, /unnamed\.svg .* made in the meantime/);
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
		assert.ok(rows().length <= 20, previews[name]);
		component.handleInput("\x1b[B");
	}
	assert.match(previews["report.md"], /All good\./);
	assert.match(previews["runs.csv"], /run.*loss.*note[^]*1.*0\.5.*two lines, one cell[^]*2.*0\.4/);
	await pi.session.prompt("clean up");
	component.handleInput("\x1b[A");
	assert.ok(component.render(100).length);
	component.handleInput("\x1b");
	assert.equal(rows().length, 2);
	component.handleInput("\x1b");
	assert.equal(pi.ui.open, undefined);
	const again = await open(pi);
	assert.match(again.rows().join("\n"), /^▸ ● new\.csv.*$/);
	await pi.dispose();
});
