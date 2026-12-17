import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall, plain, type PiOptions, shortenTimers, startPi, theme, until } from "../../../test/harness.mts";

const extensions = ["packages/pi-background/extensions/background.ts"];
const text = (message: any) => (typeof message.content === "string" ? message.content : message.content.map((c: any) => c.text ?? "").join(""));
const last = (pi: { session: any }, role: string) => pi.session.messages.filter((m: any) => m.role === role).at(-1);
// How a report shows in the chat, collapsed
const shown = (pi: { runner: any }, message: any) => plain(pi.runner.getMessageRenderer("background-job")!(message, { expanded: false } as any, theme)!.render(100));

/** A session whose model starts the command with bg_run and then answers each message with the given replies. */
// Relative paths and a shebang, so the same command runs in Git Bash on Windows
async function bgRun(command: string, replies: string[], options: Partial<PiOptions> = {}) {
	const pi = await startPi({ extensions, ...options });
	mkdirSync(join(pi.cwd, "scripts"));
	writeFileSync(join(pi.cwd, "scripts/job.sh"), "#!/bin/sh\necho step 1\nsleep 1\necho finished\n");
	chmodSync(join(pi.cwd, "scripts/job.sh"), 0o755);
	pi.faux.setResponses([fauxAssistantMessage(fauxToolCall("bg_run", { command })), ...replies.map((reply) => fauxAssistantMessage(reply))]);
	return pi;
}

test("a bg_run job shows in the jobs line while it runs and wakes Pi with its result when it exits", async () => {
	const pi = await bgRun("cd . && PYTHONPATH=/some/src ./scripts/job.sh", ["Started it.", "It finished."]);
	await pi.session.prompt("run the job");
	assert.match((await until(() => pi.ui.widget("background-jobs")?.find((line) => line.includes("step 1"))))!, /^▸ bg1 job\.sh · \ds · step 1$/);

	await until(() => text(last(pi, "assistant")) === "It finished.");
	const report = pi.session.messages.find((m: any) => m.customType === "background-job");
	assert.match(text(report), /^Background job finished: bg1 \[exit 0, \ds\][^]*Last lines:\nstep 1\nfinished$/);
	assert.deepEqual(pi.ui.widget("background-jobs"), []);
	await pi.dispose();
});

// In the chat a report is one line with the job's last line, except a failure, which keeps that line under a red row
for (const [command, wake, rows] of [
	["./scripts/job.sh", undefined, [/^ {2}Background bg1 exited 0 · \ds · finished$/]],
	["./scripts/job.sh; exit 3", undefined, [/^● Background bg1 exited 3 · \ds$/, /^ {2}└ finished$/]],
	["./scripts/job.sh; sleep 30", "step \\d", [/^ {2}Background bg1 matched · step 1$/]],
] as const) {
	test(`a report for ${command}${wake ? " with wake_on" : ""} shows as ${rows.length} line${rows.length > 1 ? "s" : ""}`, async () => {
		const pi = await bgRun(command, ["Started it.", "Seen it."]);
		pi.faux.setResponses([fauxAssistantMessage(fauxToolCall("bg_run", { command, ...(wake && { wake_on: wake }) })), fauxAssistantMessage("Started it."), fauxAssistantMessage("Seen it.")]);
		await pi.session.prompt("run the job");
		const report = await until(() => pi.session.messages.find((m: any) => m.customType === "background-job"));
		const lines = shown(pi, report);
		assert.equal(lines.length, rows.length);
		rows.forEach((row, i) => assert.match(lines[i], row));
		await pi.dispose();
	});
}

// Pi may start the jobs in one reply or in one reply each; either way they share a row, also after /reload
for (const perReply of [false, true]) {
	test(`jobs started ${perReply ? "one per reply" : "in one reply"} share a row in the chat, and so do the ones that exit 0`, async () => {
		const pi = await startPi({ extensions, replies: [] });
		const calls = [["train", "0.2"], ["eval", "0.6"], ["test", "1"]].map(([name, wait]) => fauxToolCall("bg_run", { command: `echo ${name}; sleep ${wait}`, name }));
		const starts = perReply ? calls.map((c) => fauxAssistantMessage(c)) : [fauxAssistantMessage(calls)];
		pi.faux.setResponses([...starts, fauxAssistantMessage("Started."), fauxAssistantMessage("All done.")]);
		await pi.session.prompt("run them");
		await until(() => text(last(pi, "assistant")) === "All done.");

		const sent = pi.session.messages.flatMap((m: any) => (m.role === "assistant" ? m.content.filter((c: any) => c.type === "toolCall") : []));
		const row = (c: any, expanded = false) => plain(pi.runner.getToolDefinition("bg_run")!.renderCall!(c.arguments, theme, { toolCallId: c.id, expanded, invalidate() {} } as any).render(100));
		const grouped = [["  Started 3 jobs · bg1 train · bg2 eval · bg3 test"], [], []];
		assert.deepEqual(sent.map((c: any) => row(c)), grouped);
		// ctrl+o shows each command again
		assert.deepEqual(row(sent[1], true), ["  Background $ echo eval; sleep 0.6"]);

		// Pi gets every result; the chat shows the ones that came while others still ran with the last one, on one row
		const reports: any[] = pi.session.messages.filter((m: any) => m.customType === "background-job");
		assert.deepEqual(reports.map((m: any) => m.display), [false, false, true]);
		const shown = (expanded: boolean) => plain(pi.runner.getMessageRenderer("background-job")!(reports[2], { expanded } as any, theme)!.render(100));
		assert.deepEqual(shown(false), ["  3 background jobs exited 0 · train, eval, test"]);
		assert.equal(shown(true).filter((line) => line.startsWith("  Background bg")).length, 3);

		await pi.session.reload();
		assert.deepEqual(sent.map((c: any) => row(c)), grouped);
		await pi.dispose();
	});
}

test("a job that prints a counter shows the time it has left at its pace so far, once that pace has been measured", async (t) => {
	const realNow = Date.now;
	let skew = 0;
	Date.now = () => realNow() + skew;
	t.after(() => (Date.now = realNow));
	const pi = await bgRun("./scripts/count.sh", ["Started it."]);
	writeFileSync(join(pi.cwd, "scripts/count.sh"), "#!/bin/sh\necho fetched 1/10\nsleep 0.5\necho fetched 3/10\nfor i in 1 2 3; do echo retry 1/3; done\nsleep 30\n");
	chmodSync(join(pi.cwd, "scripts/count.sh"), 0o755);
	await pi.session.prompt("run the job");
	const line = () => pi.ui.widget("background-jobs")?.[0] ?? "";
	await until(() => line().includes("fetched 1/10"));
	assert.doesNotMatch(line(), /left/);
	// 20% more of the work in 30 seconds leaves 70% for about 105 seconds. A counter that keeps restarting, such as retries,
	// isn't the job's progress, so it doesn't count
	skew += 30_000;
	await until(() => line().includes("retry 1/3"));
	assert.match(line(), / · ~2m left · retry 1\/3$/);
	skew += 60_000;
	assert.match(line(), / · <1m left · retry 1\/3$/);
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
		writeFileSync(join(pi.cwd, "scripts/count.sh"), "#!/bin/sh\necho step 3/10\nsleep 2\n");
		chmodSync(join(pi.cwd, "scripts/count.sh"), 0o755);
		await pi.session.prompt("run the job");
		await until(() => text(last(pi, "assistant")) === "Done.", 5000);
		// Step 3 of 10 is read as halfway through it
		assert.deepEqual([...new Set(written)], on ? ["\x1b]9;4;1;25\x07", "\x1b]9;4;0\x07"] : []);
		await pi.dispose();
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
	]) {
		const pi = await bgRun("./scripts/bar.sh", ["Started it."]);
		writeFileSync(join(pi.cwd, "scripts/bar.sh"), `#!/bin/sh\nprintf '%s\\n' '${printed}'\nsleep 30\n`);
		chmodSync(join(pi.cwd, "scripts/bar.sh"), 0o755);
		await pi.session.prompt("run the job");
		const line = await until(() => pi.ui.widget("background-jobs")?.find((line) => /^▸ bg1 bar\.sh · \ds · /.test(line)));
		assert.equal(line!.replace(/^▸ bg1 bar\.sh · \ds · /, ""), shown);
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
	await until(() => plain(viewer.render(60))[2] === "   step 1");
	assert.match(plain(viewer.render(60))[1], /^ ● bg1 job\.sh +running · \ds$/);
	// The jobs line leaves out the job while it's open
	assert.deepEqual(pi.ui.widget("background-jobs"), []);

	assert.equal(viewer.handleMouse({ type: "click", button: "left", x: 2, y: 2 }), undefined);
	assert.deepEqual(viewer.handleMouse({ type: "click", button: "left", x: 2, y: 1 }), { handled: true });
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

test("a bg_run command that starts with sleep is refused, since Pi is woken when jobs exit", async () => {
	const pi = await bgRun("sleep 90; grep Error bg1.log", ["Ok."]);
	await pi.session.prompt("wait for it");
	assert.match(text(last(pi, "toolResult")), /^Don't start a job with sleep to wait/);
	assert.equal(last(pi, "toolResult").isError, true);
	await pi.dispose();
});

// --mode rpc and the TUI wait only when the process that started pi sets PI_BACKGROUND_SETTLE_WAIT=1
for (const [mode, wait, waits] of [["print", undefined, true], ["rpc", "1", true], ["rpc", undefined, false], ["tui", "1", true], ["tui", undefined, false]] as const) {
	test(`${mode === "tui" ? "the TUI" : `--mode ${mode}`}${wait ? " with PI_BACKGROUND_SETTLE_WAIT=1" : ""} ${waits ? "waits for a running job and lets Pi read its result" : "settles while the job runs"}`, async (t) => {
		if (wait) {
			process.env.PI_BACKGROUND_SETTLE_WAIT = wait;
			t.after(() => delete process.env.PI_BACKGROUND_SETTLE_WAIT);
		}
		const pi = await bgRun("./scripts/job.sh", ["Started it.", "It finished."], { mode });
		await pi.session.prompt("run the job");
		assert.equal(text(last(pi, "assistant")), waits ? "It finished." : "Started it.");
		await pi.dispose();
	});
}

for (const [setting, key, data] of [[undefined, "ctrl+b", "\x02"], ["off", undefined, "\x02"]] as const) {
	test(`a running bash command moves to the background with ${key ?? "no key"} when background.key is ${setting ?? "unset"}`, async (t) => {
		// The hint shows after 3 seconds
		shortenTimers(t, 3000, 50);
		const pi = await startPi({
			extensions,
			settings: setting ? { background: { key: setting } } : {},
			replies: [fauxAssistantMessage(fauxToolCall("bash", { command: "sleep 30" })), fauxAssistantMessage("ok")],
		});
		const prompt = pi.session.prompt("wait");
		await new Promise((r) => setTimeout(r, 300));
		if (!key) {
			assert.deepEqual(pi.ui.widget("background-jobs"), []);
			assert.equal(pi.ui.input(data), false);
			await pi.session.abort();
			await prompt;
			return await pi.dispose();
		}
		assert.deepEqual(pi.ui.widget("background-jobs"), [`  ${key} to run in background`]);
		assert.equal(pi.ui.input(data), true);
		await prompt;
		assert.match(text(last(pi, "toolResult")), /^Still running after \ds, so it moved to the background as bg1\./);
		assert.match(pi.ui.widget("background-jobs")![0], /^▸ bg1 sleep 30 · \ds$/);
		await pi.dispose();
	});
}

test("/bg scrolls output, kills a running job on double-tap x or /bg kill, and returns to the list with left arrow", async () => {
	const pi = await startPi({ extensions });
	mkdirSync(join(pi.cwd, "scripts"));
	writeFileSync(join(pi.cwd, "scripts/lines.sh"), "#!/bin/sh\ni=1\nwhile [ $i -le 40 ]; do\n  echo \"line $i\"\n  i=$((i + 1))\ndone\n");
	writeFileSync(join(pi.cwd, "scripts/wait.sh"), "#!/bin/sh\necho waiting\nsleep 30\n");
	chmodSync(join(pi.cwd, "scripts/lines.sh"), 0o755);
	chmodSync(join(pi.cwd, "scripts/wait.sh"), 0o755);
	pi.faux.setResponses([
		fauxAssistantMessage([fauxToolCall("bg_run", { command: "./scripts/lines.sh" }), fauxToolCall("bg_run", { command: "./scripts/wait.sh", name: "first wait" }), fauxToolCall("bg_run", { command: "./scripts/wait.sh", name: "second wait" })]),
		fauxAssistantMessage("Started."),
		fauxAssistantMessage("Done."),
	]);
	await pi.session.prompt("run jobs");
	// bg1 has printed its 40 lines and exited, so its footer has no "x kill"
	// Several jobs share one line, which a click unfolds into a row per job and another click folds again
	await until(() => pi.ui.widget("background-jobs")?.[0] === "▸ 2 jobs");
	const jobsLine = pi.ui.widgets.get("background-jobs");
	jobsLine.handleMouse({ type: "click", button: "left", x: 2, y: 0 });
	await until(() => {
		const lines = pi.ui.widget("background-jobs");
		return lines?.[0] === "▾ 2 jobs" && lines.filter((line) => /^ {2}bg[23] (first|second) wait · \ds · waiting$/.test(line)).length === 2;
	});
	jobsLine.handleMouse({ type: "click", button: "left", x: 2, y: 0 });
	assert.deepEqual(pi.ui.widget("background-jobs"), ["▸ 2 jobs"]);

	// Open bg1 (40 lines) and test scrolling + back-to-list -> pick bg2 -> double-tap x to kill
	const bgCommand = pi.command("/bg bg1");
	let viewer = await until(() => pi.ui.open?.component);
	// The log file and the job's status can lag behind the jobs line
	await until(() => / 21–40\/40 · ← list · esc close/.test(plain(viewer.render(100)).at(-2)!));
	assert.equal(plain(viewer.render(100))[2], "   line 21");

	viewer.handleInput("\x1b[A"); // up
	assert.equal(plain(viewer.render(100))[2], "   line 20");
	viewer.handleInput("\x1b[H"); // home
	assert.equal(plain(viewer.render(100))[2], "   line 1");
	viewer.handleMouse({ type: "wheel", button: "none", x: 5, y: 5, wheelDelta: 5 });
	assert.equal(plain(viewer.render(100))[2], "   line 6");
	viewer.handleInput("\x1b[F"); // end
	assert.equal(plain(viewer.render(100))[2], "   line 21");

	// Left arrow goes back to the picker; pick bg2, then cancel on second return
	pi.ui.answers.push((options: string[]) => options.find((o) => o.startsWith("bg2")), undefined);
	viewer.handleInput("\x1b[D");
	await until(() => pi.ui.dialogs.length === 1);
	viewer = await until(() => pi.ui.open?.component && plain(pi.ui.open.component.render(100))[1].includes("bg2 first wait") ? pi.ui.open.component : undefined);
	assert.match(plain(viewer.render(100)).at(-2)!, /x kill · ← list · esc close/);

	// Single x warns without killing; another key cancels; double-tap x kills bg2
	viewer.handleInput("x");
	assert.match(plain(viewer.render(100)).at(-2)!, /press x again to kill bg2/);
	viewer.handleInput("j");
	assert.match(plain(viewer.render(100)).at(-2)!, /x kill/);
	viewer.handleInput("x");
	viewer.handleInput("x");
	await until(() => plain(viewer.render(100))[1].includes("killed"));
	viewer.handleInput("\x1b[D");
	await bgCommand;

	// /bg kill stops bg3 directly
	await pi.command("/bg kill 3");
	assert.equal(pi.ui.notes.at(-1)?.message, "Stopping bg3");
	await until(() => pi.ui.widget("background-jobs")?.length === 0);
	await pi.dispose();
});

test("a running job carries on through /reload: the jobs line shows it again, and Pi gets its result", async () => {
	const pi = await bgRun("./scripts/slow.sh", ["Started it.", "It finished."]);
	writeFileSync(join(pi.cwd, "scripts/slow.sh"), "#!/bin/sh\necho started\nsleep 1.5\necho finished\n");
	chmodSync(join(pi.cwd, "scripts/slow.sh"), 0o755);
	await pi.session.prompt("run it");
	await until(() => pi.ui.widget("background-jobs")?.some((line) => line.includes("started")));

	await pi.session.reload();
	await until(() => pi.ui.widget("background-jobs")?.some((line) => line.startsWith("▸ bg1 slow.sh")));
	await until(() => text(last(pi, "assistant")) === "It finished.");
	const reports = pi.session.messages.filter((m: any) => m.customType === "background-job");
	assert.equal(reports.length, 1);
	assert.match(text(reports[0]), /^Background job finished: bg1 \[exit 0[^]*started\nfinished$/);

	await pi.dispose();
});

test("a job that exits while the new copy loads reports to it once it's loaded", async () => {
	const pi = await bgRun("./scripts/job.sh", ["Started it.", "It finished."]);
	await pi.session.prompt("run it");
	// The old copy shuts down and the job exits before the new one starts
	await pi.session.extensionRunner.emit({ type: "session_shutdown", reason: "reload" });
	await new Promise((resolve) => setTimeout(resolve, 1500));
	assert.equal(pi.session.messages.filter((m: any) => m.customType === "background-job").length, 0);
	await pi.session.reload();
	await until(() => text(last(pi, "assistant")) === "It finished.");
	assert.match(text(pi.session.messages.find((m: any) => m.customType === "background-job")), /^Background job finished: bg1 \[exit 0/);
	await pi.dispose();
});

// The job would create done.txt after a second, unless it is stopped
const stops = async (pi: Awaited<ReturnType<typeof startPi>>, end: () => Promise<unknown>) => {
	writeFileSync(join(pi.cwd, "scripts/later.sh"), "#!/bin/sh\necho waiting\nsleep 1\ntouch done.txt\n");
	chmodSync(join(pi.cwd, "scripts/later.sh"), 0o755);
	await pi.session.prompt("run it");
	await until(() => pi.ui.widget("background-jobs")?.some((line) => line.includes("waiting")));
	await end();
	await new Promise((resolve) => setTimeout(resolve, 1500));
	return !existsSync(join(pi.cwd, "done.txt"));
};

// Killing a job on Windows doesn't reliably stop its script, and the fake bash kills a process group, which Windows lacks
const unix = { skip: process.platform === "win32" };

test("quitting stops running jobs, and so does a reload when no new copy takes them over", unix, async (t) => {
	let pi = await bgRun("./scripts/later.sh", ["Started it."]);
	assert.ok(await stops(pi, () => pi.dispose()));

	shortenTimers(t, 60_000, 50);
	pi = await bgRun("./scripts/later.sh", ["Started it."]);
	assert.ok(await stops(pi, () => pi.session.extensionRunner.emit({ type: "session_shutdown", reason: "reload" })));
	pi.session.dispose();
});

test("a reload stops jobs run through another extension's bash, which reloads with it", unix, async () => {
	const fake = join(mkdtempSync(join(tmpdir(), "bash-ext-")), "bash.ts");
	writeFileSync(fake, `import { spawn } from "node:child_process";
export default (pi) => pi.registerTool({ name: "bash", label: "bash", description: "Runs a command", parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
	execute: (_id, params, signal, onUpdate, ctx) => new Promise((resolve) => {
		const child = spawn("sh", ["-c", "touch used-fake-bash; " + params.command], { cwd: ctx.cwd, detached: true });
		let out = "";
		child.stdout.on("data", (d) => onUpdate?.({ content: [{ type: "text", text: (out += d) }], details: {} }));
		signal?.addEventListener("abort", () => process.kill(-child.pid, "SIGKILL"));
		child.on("close", (code) => resolve({ content: [{ type: "text", text: "Command exited with code " + code }], details: {} }));
	}) });
`);
	const pi = await bgRun("./scripts/later.sh", ["Started it."], { extensions: [fake, ...extensions] });
	assert.ok(await stops(pi, () => pi.session.reload()));
	assert.ok(existsSync(join(pi.cwd, "used-fake-bash")));
	await pi.dispose();
});
