import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall, plain, startPi, theme, until } from "../../../test/harness.mts";
import { bgRun, extensions, last, shown, text } from "./helpers.mts";

test("a bg_run job shows in the jobs line while it runs and wakes Pi with its result when it exits", async () => {
	const pi = await bgRun("cd . && PYTHONPATH=/some/src ./scripts/job.sh", ["Started it.", "It finished."]);
	await pi.session.prompt("run the job");
	assert.match((await until(() => pi.ui.widget("background-jobs")?.find((line) => line.includes("step 1"))))!, /^▸ job\.sh {2}bg1 · step 1 +\ds$/);

	await until(() => text(last(pi, "assistant")) === "It finished.");
	const report = pi.session.messages.find((m: any) => m.customType === "background-job");
	assert.match(text(report), /^Background job finished: bg1 \[exit 0, \ds\][^]*Last lines:\nstep 1\nfinished$/);
	assert.deepEqual(pi.ui.widget("background-jobs"), []);
	await pi.dispose();
});

// In the chat a report is one line with the job's last line, except a failure, which keeps that line under a red row
for (const [command, wake, rows] of [
	["./scripts/job.sh", undefined, [/^ {2}bg1 {2}finished in \ds · finished$/]],
	// A crash in a command that still exits 0
	["echo 'TypeError: no'", undefined, [/^ {2}bg1 {2}ended after \ds \(exit 0\) · TypeError: no$/]],
	["./scripts/job.sh; exit 3", undefined, [/^● bg1 {2}failed after \ds \(exit 3\)$/, /^ {2}└ finished$/]],
	["./scripts/job.sh; sleep 30", "step \\d", [/^ {2}bg1 {2}matched · step 1$/]],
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

test("a very long output line reaches Pi cut short, around what wake_on matched", async () => {
	for (const [command, wake_on, line] of [
		["printf '%070000d\\n' 7", undefined, /Last lines:\n0{2000}…$/],
		["for i in $(seq 1 400); do printf '\\rstep %d/400' $i; done", undefined, /Last lines:\nstep 400\/400$/],
		["printf '%06000d READY %06000d\\n' 0 0; sleep 30", "READY", /\n…0+ READY 0+…$/],
	] as const) {
		const pi = await bgRun(command, []);
		pi.faux.setResponses([fauxAssistantMessage(fauxToolCall("bg_run", { command, ...(wake_on && { wake_on }) })), fauxAssistantMessage("Started it."), fauxAssistantMessage("Seen it.")]);
		await pi.session.prompt("run the job");
		const report = text(await until(() => pi.session.messages.find((m: any) => m.customType === "background-job")));
		assert.match(report, line);
		assert.ok(report.length < 2500);
		await pi.dispose();
	}
});

test("jobs that are stopped together share a row", async () => {
	const run = (name: string) => fauxToolCall("bg_run", { command: "echo on; sleep 30", name });
	const pi = await startPi({ extensions, replies: [fauxAssistantMessage([run("server"), run("watcher")]), fauxAssistantMessage([fauxToolCall("bg_kill", { id: "bg1" }), fauxToolCall("bg_kill", { id: "bg2" })]), fauxAssistantMessage("Stopped.")] });
	await pi.session.prompt("run and stop them");
	const reports: any[] = await until(() => {
		const found = pi.session.messages.filter((m: any) => m.customType === "background-job");
		return found.length === 2 ? found : undefined;
	});
	assert.deepEqual(reports.map((m) => m.display), [false, true]);
	assert.match(shown(pi, reports[1]).join("\n"), /^ {2}2 background jobs stopped · (server, watcher|watcher, server)$/);
	await pi.dispose();
});

// Pi may start the jobs in one reply or in one reply each; either way they share a row, also after /reload
for (const perReply of [false, true]) {
	test(`jobs started ${perReply ? "one per reply" : "in one reply"} share a row in the chat, and show their results together when they end`, async () => {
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
		assert.deepEqual(shown(false).map((line) => line.replace(/\ds/, "1s")), ["  train  finished in 1s · train", "  eval  finished in 1s · eval", "  test  finished in 1s · test"]);
		assert.ok(shown(true).length > 3);
		const row1 = pi.runner.getMessageRenderer("background-job")!(reports[2], { expanded: false } as any, theme)!;
		row1.handleMouse!({ type: "click", button: "left", x: 2, y: 0 } as any);
		assert.deepEqual(plain(row1.render(100)), shown(true));

		await pi.session.reload();
		assert.deepEqual(sent.map((c: any) => row(c)), grouped);
		await pi.dispose();
	});
}

test("a job reports to the branch that started it, once the user is back there", async () => {
	for (const reloads of [false, true]) {
		const pi = await bgRun("./scripts/job.sh", ["Started it.", "It finished."]);
		await pi.session.prompt("run it");
		const { sessionManager } = pi.session;
		const [start, started] = [sessionManager.getBranch().find((entry: any) => entry.message?.role === "user")!.id, sessionManager.getLeafId()!];
		const reports = () => sessionManager.getEntries().filter((entry: any) => entry.customType === "background-job");
		await pi.session.navigateTree(start);
		await until(() => pi.ui.notes.some(({ message }) => /^bg1 finished\. Pi gets its result/.test(message)));
		if (reloads) await pi.session.reload();
		assert.equal(reports().length, 0);

		await pi.session.navigateTree(started);
		await until(() => text(last(pi, "assistant")) === "It finished.");
		assert.equal(reports().length, 1);
		assert.ok(sessionManager.getBranch().some((entry) => entry.id === started));
		await pi.dispose();
	}
});

test("two sessions in one process keep separate logs", async () => {
	const first = await bgRun("echo FIRST && sleep 2", ["ok", "ok"]);
	await first.session.prompt("go");
	const second = await bgRun("echo SECOND", ["ok", "ok"]);
	await second.session.prompt("go");
	const report = await until(() => first.session.messages.find((m: any) => m.customType === "background-job"));
	assert.match(text(report), /Last lines:\nFIRST$/);
	await first.dispose();
	await second.dispose();
});
