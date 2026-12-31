import assert from "node:assert/strict";
import { test } from "node:test";
import timers from "node:timers/promises";
import { visibleWidth } from "@earendil-works/pi-tui";
import { fauxAssistantMessage, fauxToolCall, startPi, theme, until } from "../../../test/harness.mts";

const extensions = ["packages/pi-goal-loop/extensions/goal-loop.ts"];
const goalMessages = (pi: any): string[] => pi.session.messages.filter((m: any) => m.role === "custom" && m.customType === "goal").map((m: any) => m.content);

test("Pi keeps working until a second look, on the model checkModel names, says the goal is met, with the reason it isn't yet as guidance", async () => {
	const checkedBy: string[] = [];
	const check = (text: string) => (_context: unknown, _options: unknown, _state: unknown, model: { id: string }) => {
		checkedBy.push(model.id);
		return fauxAssistantMessage(text);
	};
	const pi = await startPi({
		extensions,
		models: ["main", "careful"],
		settings: { goal: { checkModel: "faux/careful" } },
		replies: [fauxAssistantMessage("Fixed the login page."), check("NOT MET\nThe tests weren't run."), fauxAssistantMessage("Ran pytest, 12 passed."), check("MET: pytest passed.")],
	});
	await pi.command("/goal the tests pass");
	await until(() => goalMessages(pi).some((m) => m.startsWith("Goal met")));
	assert.deepEqual(goalMessages(pi), ["Goal: the tests pass", "Goal not met yet: The tests weren't run.\nKeep working toward the goal: the tests pass", "Goal met: pytest passed."]);
	assert.deepEqual(checkedBy, ["careful", "careful"]);
	await pi.dispose();
});

test("goal messages and unfolded goals fit a narrow terminal", async (t) => {
	const pi = await startPi({ extensions });
	t.after(() => pi.dispose());
	pi.session.sessionManager.appendCustomEntry("goal", { condition: "a goal with a long description", turns: 0, maxTurns: 20, cost: 0, since: Date.now() });
	await pi.runner.emit({ type: "session_start", reason: "reload" });
	pi.ui.widgets.get("goal").handleMouse({ type: "click", button: "left" });
	const message = pi.runner.getMessageRenderer("goal")!({ content: "Goal: a goal with a long description", details: { kind: "set" } } as any, { expanded: false } as any, theme)!;
	for (const width of [2, 5, 8, 11]) {
		for (const line of [...message.render(width), ...pi.ui.widgets.get("goal").render(width)]) assert.ok(visibleWidth(line) <= width);
	}
	assert.ok(message.render(2).join("").includes("Goal"));
});

test("a goal verdict with terminal styling is still understood", async (t) => {
	const pi = await startPi({ extensions, replies: [fauxAssistantMessage("Done."), fauxAssistantMessage("\x1b[32mMET\x1b[0m: All checks pass.")] });
	t.after(() => pi.dispose());
	await pi.command("/goal the checks pass");
	await until(() => goalMessages(pi).length > 1);
	assert.equal(goalMessages(pi)[1], "Goal met: All checks pass.");
});

test("the goal check starts from the messages pi last sent, so it reuses their prompt cache", async () => {
	const seen: any[][] = [];
	const look = (reply: ReturnType<typeof fauxAssistantMessage>) => (context: any) => (seen.push(context.messages), reply);
	const pi = await startPi({
		extensions: ["test/fold.ts", ...extensions],
		replies: [
			look(fauxAssistantMessage("Started.")),
			look(fauxAssistantMessage("NOT MET: the work isn't done.")),
			look(fauxAssistantMessage("Finished.")),
			look(fauxAssistantMessage("MET: the work is done.")),
		],
	});
	await pi.command("/goal the work is done");
	await until(() => goalMessages(pi).some((m) => m.startsWith("Goal met")));
	// The main request, its check, the next main request, then its check
	assert.equal(seen.length, 4);
	assert.deepEqual(seen[1].slice(0, -2), seen[0]);
	assert.deepEqual(seen[3].slice(0, -2), seen[2]);
	await pi.dispose();
});

test("non-finite cost and time limits are rejected", async () => {
	const pi = await startPi({ extensions });
	for (const args of ["--cost Infinity", "--cost 1e999", `--time ${"9".repeat(310)}h`]) {
		await pi.command(`/goal ${args} the work is done`);
		assert.equal(pi.ui.notes.at(-1)?.type, "error");
		assert.equal(goalMessages(pi).length, 0);
	}
	await pi.dispose();
});

test("the configured turn limit must be a positive whole number", async () => {
	for (const [maxTurns, expected] of [[Infinity, 20], [1.5, 20], [3, 3]] as const) {
		const pi = await startPi({ extensions, settings: { goal: { maxTurns } }, replies: [fauxAssistantMessage("Started."), fauxAssistantMessage("STUCK: waiting.")] });
		await pi.command("/goal the work is done");
		const saved: any = pi.session.sessionManager.getEntries().find((entry: any) => entry.type === "custom" && entry.customType === "goal");
		assert.equal(saved.data.maxTurns, expected);
		await pi.command("/goal clear");
		await pi.dispose();
	}
});

test("clearing a goal cancels a pending retry timer", async (t) => {
	const delay = t.mock.method(timers, "setTimeout");
	const pi = await startPi({ extensions, replies: [fauxAssistantMessage("Started."), fauxAssistantMessage("", { stopReason: "error", errorMessage: "overloaded" })] });
	await pi.command("/goal the work is done");
	const retry = await until(() => delay.mock.calls[0]);
	assert.equal(retry.arguments[0], 10_000);
	const cancelled = assert.rejects(retry.result!, { name: "AbortError" });
	await pi.command("/goal clear");
	await cancelled;
	await pi.dispose();
});

test("a failed goal check retries and can still complete", async (t) => {
	const delay = timers.setTimeout;
	t.mock.method(timers, "setTimeout", (...[ms, value, options]: Parameters<typeof delay>) =>
		delay(ms === 10_000 ? 1 : ms, value, options));
	const pi = await startPi({ extensions, replies: [fauxAssistantMessage("Done."), fauxAssistantMessage("", { stopReason: "error", errorMessage: "overloaded" }), fauxAssistantMessage("MET: work is done.")] });
	await pi.command("/goal the work is done");
	await until(() => goalMessages(pi).some((message) => message.startsWith("Goal met")));
	await pi.dispose();
});

test("the goal stops after its checks", async () => {
	const pi = await startPi({
		extensions,
		replies: [fauxAssistantMessage(fauxToolCall("bash", { command: "echo login" })), fauxAssistantMessage("Started."), fauxAssistantMessage("NOT MET: the login page tests weren't run."), fauxAssistantMessage("Still on it.")],
	});
	await pi.command("/goal --turns 1 the login page works");
	await until(() => goalMessages(pi).some((m) => m.startsWith("Goal stopped")));
	assert.match(goalMessages(pi).at(-1)!, /^Goal stopped at 1 check \(0m\) without being met: the login page works$/);
	assert.equal(pi.faux.getPendingResponseCount(), 0);
	await pi.dispose();
});

// Pi may keep a pi-background job running all the time, so the time and cost limits don't wait for jobs
test("near its time limit the goal tells Pi once to wrap up, and stops at the limit, also while a background job runs", async () => {
	(globalThis as any)[Symbol.for("pi-background.running")] = () => 1;
	const now = Date.now;
	let later = 0;
	const pi = await startPi({
		extensions,
		replies: [() => ((later = 9 * 60_000), fauxAssistantMessage("Started the benchmark in the background.")), () => ((later = 11 * 60_000), fauxAssistantMessage("Committed and wrote up the results."))],
	});
	Date.now = () => now() + later;
	try {
		await pi.command("/goal --time 10m the benchmark ran");
		await until(() => goalMessages(pi).some((m) => m.startsWith("Goal stopped")));
		assert.deepEqual(goalMessages(pi), [
			"Goal: the benchmark ran",
			"Goal near its time limit (9m/10m): wrap up. Commit the work and write down the results and what's left, since the goal stops at the limit.",
			"Goal stopped at its time limit (11m/10m) without being met: the benchmark ran",
		]);
		assert.equal(pi.ui.widget("goal"), undefined);
	} finally {
		Date.now = now;
		delete (globalThis as any)[Symbol.for("pi-background.running")];
	}
	await pi.dispose();
});

test("--tokens says what replaced it, --cost warns when the model has no price, and a goal that has cost its limit stops, also after a restart", async () => {
	const pi = await startPi({ extensions, replies: [fauxAssistantMessage("Started."), fauxAssistantMessage("Still on it.")] });
	await pi.command("/goal --tokens 5M the benchmark ran");
	assert.deepEqual(pi.ui.notes.at(-1), { message: "--tokens was replaced by --cost and --time, such as --cost 10 --time 8h.", type: "error" });
	await pi.command("/goal --cost 10 the benchmark ran");
	assert.deepEqual(pi.ui.notes.at(-1), { message: "faux-1 has no price, so --cost won't stop the goal; use --time.", type: "warning" });
	await pi.command("/goal clear");
	await until(() => pi.faux.getPendingResponseCount() === 1 && !pi.session.isStreaming);

	// As the goal was saved after an expensive run
	pi.session.sessionManager.appendCustomEntry("goal", { condition: "the benchmark ran", turns: 0, maxTurns: 20, cost: 10.4, maxCost: 10, since: Date.now() });
	await pi.session.reload();
	assert.match(pi.ui.widget("goal")![0], /^▸ Goal {2}the benchmark ran +\$10\/\$10 · 0m$/);
	await pi.session.prompt("carry on");
	await until(() => goalMessages(pi).some((m) => m.startsWith("Goal stopped")));
	assert.equal(goalMessages(pi).at(-1), "Goal stopped at its cost limit ($10/$10 · 0m) without being met: the benchmark ran");
	await pi.dispose();
});

test("while a pi-background job runs, the check waits for it, Pi's replies to the job's updates don't count as turns without tools, and each run saves the goal with its cost so far", async () => {
	let running = 1;
	(globalThis as any)[Symbol.for("pi-background.running")] = () => running;
	const pi = await startPi({
		extensions,
		replies: [fauxAssistantMessage("Started the benchmark in the background."), fauxAssistantMessage("Halfway there."), fauxAssistantMessage("The benchmark took 1.2s."), fauxAssistantMessage("MET: the benchmark ran in 1.2s.")],
	});
	await pi.command("/goal the benchmark ran");
	await until(() => pi.faux.getPendingResponseCount() === 3);
	const wake = async (content: string) => {
		const left = pi.faux.getPendingResponseCount();
		await pi.session.sendCustomMessage({ customType: "background", content, display: true }, { triggerTurn: true });
		await until(() => pi.faux.getPendingResponseCount() === left - 1 && !pi.session.isStreaming);
	};
	await wake("bg1: 50%");
	assert.deepEqual(goalMessages(pi), ["Goal: the benchmark ran"]);
	const saved: any[] = pi.session.sessionManager.getEntries().filter((e: any) => e.type === "custom" && e.customType === "goal");
	// Once when it was set, then after each of the two runs
	assert.equal(saved.length, 3);
	running = 0;
	await wake("bg1 exited 0");
	await until(() => goalMessages(pi).length === 2);
	assert.equal(goalMessages(pi)[1], "Goal met: the benchmark ran in 1.2s.");
	delete (globalThis as any)[Symbol.for("pi-background.running")];
	await pi.dispose();
});

test("the goal pauses when Pi needs the user or stops using tools, and carries on after the user's reply", async () => {
	const ran = fauxAssistantMessage(fauxToolCall("bash", { command: "echo deploy" }));
	const pi = await startPi({
		extensions,
		replies: [
			fauxAssistantMessage("I need the staging API key to deploy."),
			fauxAssistantMessage("STUCK: Pi needs the staging API key."),
			ran,
			fauxAssistantMessage("Deployed."),
			fauxAssistantMessage("MET: the deploy command ran."),
			fauxAssistantMessage("Thinking."),
			fauxAssistantMessage("NOT MET: nothing ran."),
			fauxAssistantMessage("Still thinking."),
			fauxAssistantMessage("NOT MET: nothing ran."),
			fauxAssistantMessage("Hmm."),
		],
	});
	await pi.command("/goal staging is deployed\nwith the new config");
	await until(() => goalMessages(pi).some((m) => m.startsWith("Goal paused")));
	assert.equal(goalMessages(pi).at(-1), "Goal paused: Pi needs the staging API key. Reply to carry on, or /goal clear to drop it.");
	// A goal over several lines shows on one, and a click unfolds it
	assert.match(pi.ui.widget("goal")![0], /^▸ Goal {2}staging is deployed with the new config +paused, waiting for you$/);
	pi.ui.widgets.get("goal").handleMouse({ type: "click", button: "left", x: 0, y: 0 });
	assert.match(pi.ui.widget("goal")!.join("\n"), /^▾ Goal +paused, waiting for you\n {2}staging is deployed\n {2}with the new config\n$/);
	await pi.session.prompt("the key is in .env");
	await until(() => goalMessages(pi).some((m) => m.startsWith("Goal met")));
	assert.equal(pi.ui.widget("goal"), undefined);

	await pi.command("/goal the release notes are written");
	await until(() => goalMessages(pi).filter((m) => m.startsWith("Goal paused")).length === 2);
	assert.equal(goalMessages(pi).at(-1), "Goal paused: Pi used no tools in its last 3 turns. Reply to carry on, or /goal clear to drop it.");
	assert.equal(pi.faux.getPendingResponseCount(), 0);
	await pi.dispose();
});

test("a message from the user while a check runs makes that check out of date, so Pi isn't sent back twice", async () => {
	let release = () => {};
	const gate = new Promise<void>((resolve) => (release = resolve));
	const pi = await startPi({
		extensions,
		replies: [
			fauxAssistantMessage("Did the first half."),
			async () => (await gate, fauxAssistantMessage("NOT MET: the second half is missing.")),
			// The out-of-date check answers while the user's run is still going
			async () => (release(), await new Promise((r) => setTimeout(r, 50)), fauxAssistantMessage("Did the second half.")),
			fauxAssistantMessage("MET: both halves are done."),
		],
	});
	await pi.command("/goal both halves are done");
	await until(() => pi.faux.getPendingResponseCount() === 2);
	await pi.session.prompt("also do the second half");
	await until(() => goalMessages(pi).some((m) => m.startsWith("Goal met")));
	await new Promise((r) => setTimeout(r, 50));
	assert.deepEqual(goalMessages(pi), ["Goal: both halves are done", "Goal met: both halves are done."]);
	await pi.dispose();
});

test("a /reload while the goal is being checked doesn't crash Pi, and the check runs again after it", async () => {
	let release = () => {};
	const gate = new Promise<void>((resolve) => (release = resolve));
	const pi = await startPi({
		extensions,
		replies: [fauxAssistantMessage("Did the work."), async () => (await gate, fauxAssistantMessage("NOT MET: the old check answers late.")), fauxAssistantMessage("MET: the work is done.")],
	});
	await pi.command("/goal the work is done");
	await until(() => pi.faux.getPendingResponseCount() === 1);
	await pi.session.reload();
	release();
	await until(() => goalMessages(pi).some((m) => m.startsWith("Goal met")));
	await new Promise((r) => setTimeout(r, 50));
	assert.deepEqual(goalMessages(pi), ["Goal: the work is done", "Goal met: the work is done."]);
	await pi.dispose();
});

test("a background agent started from a copy of a session with a goal doesn't take the goal over, and ends cleanly", async () => {
	// Without the fix, the second reply would be the goal check's and the third Pi's, sent back to work
	const pi = await startPi({ extensions, mode: "json", replies: [fauxAssistantMessage("Here is my report."), fauxAssistantMessage("NOT MET: more to do."), fauxAssistantMessage("Back at it.")] });
	pi.session.sessionManager.appendCustomEntry("goal", { condition: "the parent's goal", turns: 0, maxTurns: 20, cost: 0, since: Date.now() });
	await pi.session.reload();
	await pi.session.prompt("review the branch");
	await new Promise((resolve) => setTimeout(resolve, 500));
	assert.deepEqual(goalMessages(pi), []);
	assert.equal(pi.faux.getPendingResponseCount(), 2);
	await pi.dispose();
});
