import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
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
	["./scripts/job.sh", undefined, [/^ {2}Background bg1 exited 0 · \ds · finished$/]],
	["./scripts/job.sh; exit 3", undefined, [/^● Background bg1 exited 3 · \ds$/, /^ {2}└ finished$/]],
	["./scripts/job.sh; sleep 30", "step \\d", [/^ {2}Background bg1 matched · step 1$/]],
] as const) {
	test(`a report for ${command}${wake ? " with wake_on" : ""} shows as ${rows.length} line${rows.length > 1 ? "s" : ""}`, async () => {
		const pi = await bgRun(command, ["Started it.", "Seen it."], { wake_on: wake });
		await pi.session.prompt("run the job");
		const report = await until(() => pi.session.messages.find((m: any) => m.customType === "background-job"));
		const lines = shown(pi, report);
		assert.equal(lines.length, rows.length);
		rows.forEach((row, i) => assert.match(lines[i], row));
		await pi.dispose();
	});
}

test("background reports and tool calls fit narrow terminals", async (t) => {
	const pi = await startPi({ extensions });
	t.after(() => pi.dispose());
	for (const expanded of [false, true]) {
		const report = pi.runner.getMessageRenderer("background-job")!({ content: "Several lines of job output", details: { headline: "bg1 failed", error: true, last: "An error occurred" } } as any, { expanded } as any, theme)!;
		const call = pi.runner.getToolDefinition("bg_status")!.renderCall!({ id: "bg1" }, theme, { expanded } as any);
		for (const width of [6, 8, 11]) for (const line of [...report.render(width), ...call.render(width)]) assert.ok(visibleWidth(line) <= width);
	}
});

async function wakeReport(t: TestContext, script: string, wake_on: string) {
	const command = `${JSON.stringify(process.execPath)} -e '${script}; setTimeout(() => {}, 30000)'`;
	const pi = await bgRun(command, ["Started it.", "Seen it."], { wake_on });
	t.after(() => pi.dispose());
	await pi.session.prompt("run the job");
	const report = await until(() => pi.session.messages.find((m: any) => m.customType === "background-job" && text(m).includes("matched")));
	return { pi, report: text(report) };
}

test("wake_on and the live line keep Unicode output split across chunks", async (t) => {
	const { pi, report } = await wakeReport(t, 'process.stdout.write(Buffer.from([99, 97, 102, 0xc3])); setTimeout(() => process.stdout.write(Buffer.from([0xa9, 10])), 150)', "café");
	assert.match(report, /café/);
	assert.match(pi.ui.widget("background-jobs")![0], /café/);
});

test("a CRLF split across chunks only wakes for a real empty line", async (t) => {
	for (const [next, expected] of [["\\n", false], ["\\n\\n", true]] as const) {
		const command = `${JSON.stringify(process.execPath)} -e 'process.stdout.write("abc\\r"); setTimeout(() => process.stdout.write("${next}"), 100); setTimeout(() => {}, 1600)'`;
		const pi = await bgRun(command, ["Started it.", "Seen it."], { wake_on: "^$" });
		t.after(() => pi.dispose());
		await pi.session.prompt("run the job");
		await until(() => pi.session.messages.find((m: any) => m.customType === "background-job" && text(m).includes("Background job finished:")));
		assert.equal(pi.session.messages.some((m: any) => m.customType === "background-job" && text(m).includes("matched")), expected);
	}
});

test("a long matching line is shortened around the match", async (t) => {
	const { report } = await wakeReport(t, 'console.log("a".repeat(6000) + "READY" + "z".repeat(6000))', "READY");
	const line = report.split("(still running):\n")[1].trim();
	assert.ok(line.length <= 2002);
	assert.match(line, /^…a+READYz+…$/);
});

test("a burst of matching output reports only its last 20 lines", async (t) => {
	const { report } = await wakeReport(t, 'for (let i = 0; i < 1000; i++) console.log("match " + i)', "^match");
	assert.deepEqual(report.split("(still running):\n")[1].trim().split("\n"), Array.from({ length: 20 }, (_, i) => `match ${980 + i}`));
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
