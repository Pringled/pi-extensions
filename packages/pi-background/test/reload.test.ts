import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall, shortenTimers, startPi, until } from "../../../test/harness.mts";
import { bgRun, extensions, last, text } from "./helpers.mts";

test("a running job carries on through /reload: the jobs line shows it again, and Pi gets its result", async () => {
	const pi = await bgRun("./scripts/slow.sh", ["Started it.", "It finished."]);
	writeFileSync(join(pi.cwd, "scripts/slow.sh"), "#!/bin/sh\necho started\nsleep 1.5\necho finished\n");
	chmodSync(join(pi.cwd, "scripts/slow.sh"), 0o755);
	await pi.session.prompt("run it");
	await until(() => pi.ui.widget("background-jobs")?.some((line) => line.includes("started")));

	await pi.session.reload();
	await until(() => pi.ui.widget("background-jobs")?.some((line) => line.startsWith("▸ slow.sh  bg1")));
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

const fakeBash = () => {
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
	return fake;
};

test("a job for a folder that doesn't exist doesn't run somewhere else, with another extension's bash", unix, async () => {
	const pi = await startPi({ extensions: [fakeBash(), ...extensions], replies: [fauxAssistantMessage(fauxToolCall("bg_run", { command: "touch ran.txt", cwd: "missing" })), fauxAssistantMessage("Started it."), fauxAssistantMessage("It failed.")] });
	await pi.session.prompt("run it");
	await until(() => text(last(pi, "assistant")) === "It failed.");
	assert.match(text(pi.session.messages.find((m: any) => m.customType === "background-job")), /exit 1/);
	assert.ok(!existsSync(join(pi.cwd, "ran.txt")));
	await pi.dispose();
});

test("a reload stops jobs run through another extension's bash, which reloads with it", unix, async () => {
	const pi = await bgRun("./scripts/later.sh", ["Started it."], { extensions: [fakeBash(), ...extensions] });
	assert.ok(await stops(pi, () => pi.session.reload()));
	assert.ok(existsSync(join(pi.cwd, "used-fake-bash")));
	await pi.dispose();
});
