import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { plain, shortenTimers, until } from "../../../test/harness.mts";
import { bgRun, last, shown, text } from "./helpers.mts";

test("a job that prints a counter shows the time it has left at its pace so far, once that pace has been measured", async (t) => {
	const realNow = Date.now;
	let skew = 0;
	Date.now = () => realNow() + skew;
	t.after(() => (Date.now = realNow));
	const pi = await bgRun("./scripts/count.sh", ["Started it."]);
	writeFileSync(join(pi.cwd, "scripts/count.sh"), "#!/bin/sh\nprintf 'fetched 1/'\nsleep 0.1\nprintf '10\\n'\nsleep 0.5\nprintf 'fetched 3/'\nsleep 0.1\nprintf '10\\n'\nfor i in 1 2 3; do echo retry 1/3; done\nsleep 30\n");
	chmodSync(join(pi.cwd, "scripts/count.sh"), 0o755);
	await pi.session.prompt("run the job");
	const line = () => pi.ui.widget("background-jobs")?.[0] ?? "";
	await until(() => line().includes("fetched 1/10"));
	assert.doesNotMatch(line(), /left/);
	// 20% more of the work in 30 seconds leaves 70% for about 105 seconds. A counter that keeps restarting, such as retries,
	// isn't the job's progress, so it doesn't count
	skew += 30_000;
	await until(() => line().includes("retry 1/3"));
	assert.match(line(), / · retry 1\/3 .* · ~2m left$/);
	skew += 60_000;
	assert.match(line(), / · retry 1\/3 .* · <1m left$/);
	// and once it has run well past that, the estimate was wrong, so it goes
	skew += 120_000;
	assert.doesNotMatch(line(), /left/);
	await pi.dispose();
});

for (const on of [true, false]) {
	test(`with showTerminalProgress ${on ? "on" : "off"}, ${on ? "the terminal tab shows a job's progress while Pi waits, and clears when it ends" : "the tab shows nothing"}`, async (t) => {
		const written: string[] = [];
		const write = process.stdout.write;
		process.stdout.write = ((chunk: any, ...rest: any[]) => (String(chunk).includes("]9;4;") ? (written.push(String(chunk)), true) : write.call(process.stdout, chunk, ...rest))) as any;
		t.after(() => (process.stdout.write = write));
		const pi = await bgRun("./scripts/count.sh", ["Started it.", "Done."], { settings: { terminal: { showTerminalProgress: on } } });
		t.after(() => pi.dispose());
		writeFileSync(join(pi.cwd, "scripts/count.sh"), "#!/bin/sh\necho step 3/10\nsleep 2\n");
		chmodSync(join(pi.cwd, "scripts/count.sh"), 0o755);
		await pi.session.prompt("run the job");
		await until(() => text(last(pi, "assistant")) === "Done.");
		// Step 3 of 10 is read as halfway through it
		assert.deepEqual([...new Set(written)], on ? ["\x1b]9;4;1;25\x07", "\x1b]9;4;0\x07"] : []);
	});
}

test("the jobs line shows a job's latest line without its text progress bar", async () => {
	for (const [printed, shown] of [
		["batch 19/20 |███████████████████ |", "batch 19/20"],
		[" 45%|████▌     | 45/100 [00:10<00:12, 4.50it/s]", "45% 45/100 [00:10<00:12, 4.50it/s]"],
		["12/50 [=====>........................] - ETA: 3s - loss: 0.41", "12/50 - ETA: 3s - loss: 0.41"],
		["Training ━━━━━━━━━━━━╸━━━━━━━━━━━  45% 0:00:12", "Training 45% 0:00:12"],
		["[00:00:12] [#####>--------------] 25/100 files", "[00:00:12] 25/100 files"],
		["<===========--> 85% EXECUTING [12s]", "85% EXECUTING [12s]"],
		["  0%|          | 0/1954 [00:00<?, ?it/s]", "0% 0/1954 [00:00<?, ?it/s]"],
		// Brackets, pipes and dots that aren't a bar stay
		["epoch 3/10 [val] loss 0.41 | acc 0.88 [...]", "epoch 3/10 [val] loss 0.41 | acc 0.88 [...]"],
		["|" + "█".repeat(20_000), "|"],
	]) {
		const pi = await bgRun("./scripts/bar.sh", ["Started it."]);
		writeFileSync(join(pi.cwd, "scripts/bar.sh"), `#!/bin/sh\nprintf '%s\\n' '${printed}'\nsleep 30\n`);
		chmodSync(join(pi.cwd, "scripts/bar.sh"), 0o755);
		await pi.session.prompt("run the job");
		const line = await until(() => pi.ui.widget("background-jobs")?.find((line) => /^▸ bar\.sh {2}bg1 · \S.* \ds$/.test(line)));
		assert.equal(line!.replace(/^▸ bar\.sh {2}bg1 · | +\ds$/g, ""), shown);
		await pi.dispose();
	}
});

test("clicking a job in the jobs line opens its output, and clicking the title closes it", async () => {
	const pi = await bgRun("./scripts/job.sh", ["Started it.", "It finished."]);
	await pi.session.prompt("run the job");
	await until(() => pi.ui.widget("background-jobs")?.some((line) => line.includes("step 1")));

	pi.ui.widgets.get("background-jobs").handleMouse({ type: "click", button: "left", x: 2, y: 0 });
	const viewer = await until(() => pi.ui.open?.component);
	// The viewer reads the log file, which can lag behind the jobs line by a write
	await until(() => plain(viewer.render(60))[4].startsWith("│ step 1 "));
	assert.match(plain(viewer.render(60))[0], /^╭─ ● job\.sh {2}bg1 {2}running · \ds ─+ x stop · esc close ─╮$/);
	// The jobs line leaves out the job while it's open
	assert.deepEqual(pi.ui.widget("background-jobs"), []);

	assert.equal(viewer.handleMouse({ type: "click", button: "left", x: 2, y: 2 }), undefined);
	assert.deepEqual(viewer.handleMouse({ type: "click", button: "left", x: 2, y: 0 }), { handled: true });
	assert.equal(pi.ui.open, undefined);
	await pi.dispose();
});

test("a job that prints nothing for 10 minutes wakes Pi to check on it, once per quiet spell", async (t) => {
	shortenTimers(t, 10 * 60_000, 300);
	const pi = await bgRun("echo started; sleep 0.7; echo again; sleep 30", ["Started it.", "Checking on it.", "Checking again."]);
	await pi.session.prompt("run the job");
	const silent = () => pi.session.messages.filter((m: any) => m.customType === "background-job" && /printed nothing/.test(text(m)));
	await until(() => silent().length === 2 && !pi.session.isStreaming);
	assert.match(text(silent()[0]), /^Background job bg1 is still running but has printed nothing for 10 minutes\. Check whether it's stuck/);
	assert.deepEqual(shown(pi, silent()[0]), ["  Background bg1 silent for 10 minutes"]);
	// No more without new output
	await new Promise((r) => setTimeout(r, 600));
	assert.equal(silent().length, 2);
	await pi.dispose();
});
