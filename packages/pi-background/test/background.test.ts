import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall, plain, shortenTimers, startPi, theme, until } from "../../../test/harness.mts";
import { bgRun, extensions, last, text } from "./helpers.mts";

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
		assert.deepEqual(pi.ui.widget("background-jobs"), [`  ${key} to run in background`, ""]);
		assert.equal(pi.ui.input(data), true);
		await prompt;
		assert.match(text(last(pi, "toolResult")), /^Still running after \ds, so it moved to the background as bg1\./);
		assert.match(pi.ui.widget("background-jobs")![0], /^▸ sleep 30 {2}bg1 +\ds$/);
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
	await until(() => pi.ui.widget("background-jobs")?.[0].trim() === "▸ 2 jobs");
	const jobsLine = pi.ui.widgets.get("background-jobs");
	jobsLine.handleMouse({ type: "click", button: "left", x: 2, y: 0 });
	await until(() => {
		const lines = pi.ui.widget("background-jobs");
		return lines?.[0].trim() === "▾ 2 jobs" && lines.filter((line) => /^ {2}▸ (first|second) wait {2}bg[23] · waiting +\ds$/.test(line)).length === 2;
	});
	jobsLine.handleMouse({ type: "click", button: "left", x: 2, y: 0 });
	assert.deepEqual(pi.ui.widget("background-jobs")!.map((line) => line.trim()), ["▸ 2 jobs", ""]);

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
	// Stopped on purpose, so not a failure
	const stopped = await until(() => pi.session.messages.find((m: any) => m.customType === "background-job" && m.details.headline?.startsWith("bg3")));
	assert.match(plain(pi.session.extensionRunner.getMessageRenderer("background-job")!(stopped as any, { expanded: false } as any, theme)!.render(80)).at(-1)!, /^  Background bg3 stopped · \ds$/);
	await pi.dispose();
});
