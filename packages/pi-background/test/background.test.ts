import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxToolCall, plain, type PiOptions, shortenTimers, startPi, until } from "../../../test/harness.mts";

const extensions = ["packages/pi-background/extensions/background.ts"];
const text = (message: any) => (typeof message.content === "string" ? message.content : message.content.map((c: any) => c.text ?? "").join(""));
const last = (pi: { session: any }, role: string) => pi.session.messages.filter((m: any) => m.role === role).at(-1);
const said = (pi: { session: any }) => (last(pi, "assistant") ? text(last(pi, "assistant")) : "");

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
	assert.match((await until(() => pi.ui.widget("background-jobs")?.find((line) => line.includes("step 1"))))!, /^⏵ bg1 job\.sh · \ds · step 1$/);

	await until(() => said(pi) === "It finished.");
	const report = pi.session.messages.find((m: any) => m.customType === "background-job");
	assert.match(text(report), /^Background job finished: bg1 \[exit 0, \ds\][^]*Last lines:\nstep 1\nfinished$/);
	assert.deepEqual(pi.ui.widget("background-jobs"), []);
	await pi.dispose();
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

// --mode rpc waits only when the process that started pi sets PI_BACKGROUND_SETTLE_WAIT=1
for (const [mode, wait, waits] of [["print", undefined, true], ["rpc", "1", true], ["rpc", undefined, false]] as const) {
	test(`--mode ${mode}${wait ? " with PI_BACKGROUND_SETTLE_WAIT=1" : ""} ${waits ? "waits for a running job and lets Pi read its result" : "settles while the job runs"}`, async (t) => {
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
		assert.match(pi.ui.widget("background-jobs")![0], /^⏵ bg1 sleep 30 · \ds$/);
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
		fauxAssistantMessage([fauxToolCall("bg_run", { command: "./scripts/lines.sh" }), fauxToolCall("bg_run", { command: "./scripts/wait.sh" }), fauxToolCall("bg_run", { command: "./scripts/wait.sh" })]),
		fauxAssistantMessage("Started."),
		fauxAssistantMessage("Done."),
	]);
	await pi.session.prompt("run jobs");
	// bg1 has printed its 40 lines and exited, so its footer has no "x kill"
	await until(() => {
		const lines = pi.ui.widget("background-jobs");
		return lines?.filter((line) => line.includes("waiting")).length === 2 && !lines.some((line) => line.includes("bg1"));
	});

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
	viewer = await until(() => pi.ui.open?.component && plain(pi.ui.open.component.render(100))[1].includes("bg2") ? pi.ui.open.component : undefined);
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

// The stall rule and restarts use ps and process groups
const posix = { skip: process.platform === "win32" };
const jobMessages = (pi: { session: any }) => pi.session.messages.filter((m: any) => m.customType === "background-job").map(text);

test("a job with no output and no CPU use is killed after the stall time, and Pi is woken with the reason", posix, async () => {
	const pi = await bgRun("true; sleep 30", ["Started it.", "It hung."], { settings: { background: { stall: 0.05 } } });
	await pi.session.prompt("run the job");
	await until(() => said(pi) === "It hung.");
	const [report] = jobMessages(pi);
	assert.match(report, /^bg1 hung \(no output and no CPU for 0\.05 min\), killed; log: \S+-bg1-\w+\.log\nLast lines:\n\n\[bg\] killed: hung$/);
	// Its whole process group is gone, not just the shell
	const pid = Number(readFileSync(`${report.match(/log: (\S+)/)![1]}.pid`, "utf8"));
	assert.throws(() => process.kill(pid, 0), /ESRCH/);
	await pi.dispose();
});

test("a job that keeps printing, or keeps a CPU busy, runs past the stall time", posix, async () => {
	for (const command of ["i=0; while [ $i -lt 24 ]; do echo tick; sleep 0.25; i=$((i + 1)); done", `node -e "const end = Date.now() + 6000; while (Date.now() < end);"`]) {
		const pi = await bgRun(command, ["Started it.", "It finished."], { settings: { background: { stall: 0.05 } } });
		await pi.session.prompt("run the job");
		await until(() => said(pi) === "It finished.", 30_000);
		assert.match(jobMessages(pi)[0], /^Background job finished: bg1 \[exit 0, [67]s\]/);
		await pi.dispose();
	}
});

/** A Pi that goes on in a session an earlier one left, whose files are in the agent folder. */
async function restarted(sessionManager: SessionManager, replies: string[]) {
	const pi = await startPi({ extensions, sessionManager, replies: replies.map((reply) => fauxAssistantMessage(reply)) });
	return pi;
}
const recordFile = (sessionManager: SessionManager) => join(process.env.PI_CODING_AGENT_DIR!, "background", `${sessionManager.getSessionId()}.json`);

test("a job that ended while Pi was down is reported with its exit code when the session starts again", posix, async () => {
	const sessionManager = SessionManager.inMemory(tmpdir());
	const log = join(tmpdir(), `pi-bg-test-${process.pid}-ended.log`);
	writeFileSync(log, "all done\n");
	writeFileSync(`${log}.exit`, "3\n");
	mkdirSync(join(process.env.PI_CODING_AGENT_DIR!, "background"), { recursive: true });
	writeFileSync(recordFile(sessionManager), JSON.stringify([{ id: "bg4", command: "make test", log, started: Date.now() - 60_000, status: "running", pid: 2 ** 22 - 1 }]));

	const pi = await restarted(sessionManager, ["Saw it."]);
	await until(() => said(pi) === "Saw it.");
	assert.match(jobMessages(pi)[0], /^Background job bg4 ended while Pi was down, exit 3: make test\n {2}log: \S+ended\.log\nLast lines:\nall done$/);
	await pi.dispose();
	// Reported once: a later start has nothing more to say
	assert.throws(() => readFileSync(recordFile(sessionManager)), /ENOENT/);
});

test("a job still running when the session starts again is followed to its end, and one that was stopped or lost is reported", posix, async () => {
	const sessionManager = SessionManager.inMemory(tmpdir());
	const log = join(tmpdir(), `pi-bg-test-${process.pid}-running.log`);
	writeFileSync(log, "");
	// What a job of an earlier Pi leaves: a shell in its own group that writes the log and then its exit code
	const shell = spawn("sh", ["-c", `sleep 3; echo done >> '${log}'; echo 0 > '${log}.exit'`], { detached: true, stdio: "ignore" });
	shell.unref();
	mkdirSync(join(process.env.PI_CODING_AGENT_DIR!, "background"), { recursive: true });
	const lost = join(tmpdir(), `pi-bg-test-${process.pid}-lost.log`);
	writeFileSync(lost, "");
	writeFileSync(
		recordFile(sessionManager),
		JSON.stringify([
			{ id: "bg2", command: "sleep 3; echo done", log, started: Date.now(), status: "running", pid: shell.pid },
			{ id: "bg3", command: "sleep 99", log: lost, started: Date.now(), status: "killed" },
		]),
	);
	const pi = await restarted(sessionManager, ["bg2 finished."]);
	await until(() => said(pi) === "bg2 finished.");
	const messages = jobMessages(pi);
	assert.match(messages[0], /^Background job bg3 was stopped when Pi shut down: sleep 99/);
	assert.match(messages[1], /^Background job finished: bg2 \[exit 0, \ds\] sleep 3; echo done\n {2}log: \S+running\.log\nLast lines:\ndone$/);
	await pi.dispose();
});

test("a job Pi stopped on shutdown is reported by the next Pi in the session", posix, async () => {
	const sessionManager = SessionManager.inMemory(tmpdir());
	const first = await startPi({ extensions, sessionManager, replies: [fauxAssistantMessage(fauxToolCall("bg_run", { command: "echo working; sleep 30" })), fauxAssistantMessage("Started it.")] });
	await first.session.prompt("run the job");
	await until(() => first.ui.widget("background-jobs")?.some((line) => line.endsWith("· working")));
	assert.match(readFileSync(recordFile(sessionManager), "utf8"), /"id":"bg1".*"status":"running"/);
	await first.dispose();

	// Pi stopped it itself, as with bg_kill, so the note waits for the next turn instead of starting one
	const pi = await restarted(sessionManager, ["Noted."]);
	await until(() => jobMessages(pi).length === 1);
	assert.match(jobMessages(pi)[0], /^Background job bg1 was stopped when Pi shut down: echo working; sleep 30\n {2}log: \S+\nLast lines:\nworking$/);
	assert.equal(said(pi), "Started it.");
	await pi.dispose();
});

test("a shellCommandPrefix that sets an alias still reaches a persisted job's command", posix, async () => {
	const pi = await bgRun("hello", ["Started it.", "It finished."], { settings: { shellCommandPrefix: "shopt -s expand_aliases\nalias hello='echo alias-works'" } });
	await pi.session.prompt("run the job");
	await until(() => said(pi) === "It finished.");
	assert.match(jobMessages(pi)[0], /^Background job finished: bg1 \[exit 0, \ds\][^]*Last lines:\nalias-works$/);
	await pi.dispose();
});

test("a Pi that dies while a bg_run job runs leaves a job the next Pi follows to its exit code, wake_on included", posix, async () => {
	const sessionManager = SessionManager.inMemory(tmpdir());
	const first = await startPi({
		extensions,
		sessionManager,
		replies: [fauxAssistantMessage(fauxToolCall("bg_run", { command: "echo ready; sleep 2; echo finished; sleep 2; exit 4", wake_on: "finished" })), fauxAssistantMessage("Started it.")],
	});
	await first.session.prompt("run the job");
	await until(() => first.ui.widget("background-jobs")?.some((line) => line.endsWith("· ready")));
	// The pid is in the record once the shell has written it
	const record = await until(() => /"pid":\d+/.test(readFileSync(recordFile(sessionManager), "utf8")) && JSON.parse(readFileSync(recordFile(sessionManager), "utf8"))[0]);
	assert.deepEqual(record.wakeOn, ["finished", ""]);
	// The first Pi never shuts down, as when it dies: the job and its record are left as they are

	const pi = await restarted(sessionManager, ["It matched.", "It ended.", "Done."]);
	await until(() => /Background job finished: bg1 \[exit 4, /.test(jobMessages(pi).join("\n")), 30_000);
	assert.match(jobMessages(pi).join("\n"), /output matched \/finished\/ \(still running\)/);
	await pi.dispose();
	await first.dispose();
});
