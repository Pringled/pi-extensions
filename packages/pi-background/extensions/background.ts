import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, closeSync, createWriteStream, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	type BashOperations,
	createBashToolDefinition,
	createLocalBashOperations,
	type ExtensionAPI,
	type ExtensionContext,
	type ExtensionToolContext,
	getAgentDir,
} from "@earendil-works/pi-coding-agent";
import { Key, type KeyId, matchesKey, stripTerminalSequences, truncateToWidth, type TuiMouseEvent, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { shortCommand } from "./command.ts";

const TAIL_LINES = 20;
const SCROLL_LINES = 1000;
const TAIL_BYTES = 64 * 1024;
// A bash command still running after this long moves to the background, so it no longer blocks the turn
const AUTO_BACKGROUND_SECS = 120;
const WAKE_DEBOUNCE_MS = 1000;
const MAX_WAKES = 10;
const MAX_SHOWN_JOBS = 3;
// A running job silent this long shows how long it has been quiet, since it may be stuck, and wakes Pi to check on it
const SILENT_AFTER_MS = 10 * 60_000;
// Finished jobs listed by /bg; older ones stay reachable as /bg <id>
const MAX_LISTED_FINISHED = 10;
// How long a bash command runs before the jobs line offers ctrl+b, so quick commands don't flash it
const HINT_AFTER_MS = 3000;
// How long finished results wait for jobs started alongside them before Pi is woken anyway
const GROUP_HOLD_MS = 2 * 60_000;
// Minutes a non-interactive run waits for running jobs before it exits anyway, unless settings.json sets "exitWait"
const EXIT_WAIT_MINUTES = 30;
// How often that wait looks again, short enough to notice a finishing job straight away
const SETTLE_POLL_MS = 250;
// A job with no output and no CPU use for this long is hung and gets killed, unless settings.json sets "stall" (minutes; 0 for never)
const STALL_MINUTES = 15;
// How often running jobs are checked for that, and the share of one CPU below which a job counts as idle
const STALL_CHECK_MS = 10_000;
const IDLE_CPU = 0.01;
// How often the log of a job that runs on its own is read
const FOLLOW_MS = 250;
// Jobs outlive Pi where their shell can record its own pid and exit code, and ps can show their CPU use
const DETACHABLE = process.platform !== "win32";

interface Job {
	id: string;
	command: string;
	log: string;
	started: number;
	controller: AbortController;
	status: "running" | "exited" | "killed" | "failed";
	exitCode?: number | null;
	ended?: number;
	lastLine?: string;
	lastOutput?: number;
	// The turn that started the job; jobs from the same turn are reported together
	group: number;
	// Started with wake_on, so it may run indefinitely and doesn't hold back the others
	watched: boolean;
	// Its shell writes the log and its exit code itself, so it outlives Pi and a restart can pick it up again
	persisted: boolean;
	// The file its shell wrote its pid to, and the pid once read
	pidFile?: string;
	pid?: number;
	// Total CPU seconds and the pids of its processes at the last check, and when they last did anything
	cpu?: { seconds: number; at: number; pids: Set<number> };
	lastBusy?: number;
	// The wake_on pattern it was started with
	wakeOn?: RegExp;
	// Set to the minutes it was quiet when it was killed for being hung
	stalled?: number;
	// Pi has been told how it ended, so its record can go
	reported?: boolean;
}

/** What is kept of a job in the session's file, to find it again after Pi restarts. */
interface Saved {
	id: string;
	command: string;
	log: string;
	started: number;
	status: Job["status"];
	pid?: number;
	exitCode?: number | null;
	wakeOn?: [source: string, flags: string];
}

const quote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;

/** The script a persisted job runs: its shell sends all output to the log, writes its pid, and leaves the exit code beside the log when the command ends. */
function detached(log: string, prefix: string | undefined, command: string): string {
	const beside = (extension: string) => quote(`${log}${extension}`);
	return [
		`exec >>${quote(log)} 2>&1; echo $$ > ${beside(".pid")}`,
		// Outside the subshell below, since bash reads all of that before running any of it, so an alias set here wouldn't reach it
		...(prefix ? [prefix] : []),
		`(${command}`,
		")",
		"code=$?",
		`echo $code > ${beside(".exit.tmp")} && mv ${beside(".exit.tmp")} ${beside(".exit")}`,
		"exit $code",
	].join("\n");
}

function readNumber(path: string): number | undefined {
	try {
		const n = Number.parseInt(readFileSync(path, "utf8"), 10);
		return Number.isNaN(n) ? undefined : n;
	} catch {
		return undefined;
	}
}

/** Returns a function that passes whatever the file has gained since offset to onData; the file may not exist yet. */
function follow(path: string, offset: number, onData: (d: Buffer) => void): () => void {
	return () => {
		let fd: number;
		try {
			fd = openSync(path, "r");
		} catch {
			return;
		}
		try {
			for (const size = fstatSync(fd).size; offset < size; ) {
				const buf = Buffer.alloc(Math.min(size - offset, 1 << 20));
				const read = readSync(fd, buf, 0, buf.length, offset);
				if (read === 0) break;
				offset += read;
				onData(buf.subarray(0, read));
			}
		} finally {
			closeSync(fd);
		}
	};
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === "EPERM";
	}
}

function killGroup(pid: number) {
	try {
		process.kill(-pid, "SIGKILL");
	} catch {
		// Already gone
	}
}

const ps = (args: string[]) =>
	new Promise<string>((resolve, reject) => execFile("ps", args, { maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(stdout))));

/** CPU seconds from ps's TIME column: [[dd-]hh:]mm:ss on Linux, [hh:]mm:ss.cc on macOS. */
function cpuSeconds(time: string): number {
	const [days, rest] = time.includes("-") ? time.split("-") : ["0", time];
	return rest.split(":").reduce((sum, part) => sum * 60 + Number.parseFloat(part), 0) + Number(days) * 86400;
}

interface Proc {
	pid: number;
	ppid: number;
	pgid: number;
	cpu: number;
}

/** Every process with the CPU seconds it has used, or undefined without ps. */
async function processes(): Promise<Proc[] | undefined> {
	try {
		const table = await ps(["-A", "-o", "pid=,ppid=,pgid=,time="]);
		return table.split("\n").flatMap((line) => {
			const [pid, ppid, pgid, time] = line.trim().split(/\s+/);
			return time ? [{ pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), cpu: cpuSeconds(time) }] : [];
		});
	} catch {
		return undefined;
	}
}

/** The CPU seconds used so far and the pids of a job's process group and everything started from its shell. */
function tree(all: Proc[], root: number): { seconds: number; pids: Set<number> } {
	// A process whose parent has exited belongs to init now, but stays in the job's group
	const pids = new Set(all.filter((p) => p.pid === root || p.pgid === root).map((p) => p.pid));
	for (let grew = true; grew; ) {
		grew = false;
		for (const p of all) {
			if (!pids.has(p.pid) && pids.has(p.ppid)) {
				pids.add(p.pid);
				grew = true;
			}
		}
	}
	return { seconds: all.filter((p) => pids.has(p.pid)).reduce((sum, p) => sum + p.cpu, 0), pids };
}

/** Whether a pid is still the shell of the job with this log, not another process that took the pid after a restart. */
async function runs(pid: number, log: string): Promise<boolean> {
	if (!alive(pid)) return false;
	try {
		return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(log);
	} catch {
		// Not Linux
	}
	try {
		return (await ps(["-ww", "-o", "args=", "-p", String(pid)])).includes(log);
	} catch {
		return false;
	}
}

/** Reads up to the last lines from the final TAIL_BYTES of a log file without loading the whole file. */
function tail(path: string, lines: number): string {
	let fd: number;
	try {
		fd = openSync(path, "r");
	} catch {
		return "(no output)";
	}
	try {
		const size = fstatSync(fd).size;
		if (size === 0) return "(no output)";
		const start = Math.max(0, size - TAIL_BYTES);
		const buf = Buffer.alloc(size - start);
		let text = buf.subarray(0, readSync(fd, buf, 0, buf.length, start)).toString("utf8");
		// Start on a full line when the read began mid-line
		if (start > 0) {
			const nl = text.indexOf("\n");
			if (nl >= 0) text = text.slice(nl + 1);
		}
		return text.trimEnd().split("\n").slice(-lines).join("\n") || "(no output)";
	} finally {
		closeSync(fd);
	}
}

/** 45s, 12m30s, or 1h20m once seconds no longer matter. */
function duration(ms: number): string {
	const s = Math.round(ms / 1000);
	if (s < 60) return `${s}s`;
	if (s < 3600) return `${Math.floor(s / 60)}m${s % 60}s`;
	return `${Math.floor(s / 3600)}h${Math.floor(s / 60) % 60}m`;
}

function elapsed(job: Job): string {
	return duration((job.ended ?? Date.now()) - job.started);
}

function state(job: Job): string {
	return job.status === "exited" ? `exit ${job.exitCode}` : job.status;
}

function summary(job: Job): string {
	return `${job.id} [${state(job)}, ${elapsed(job)}] ${job.command}\n  log: ${job.log}`;
}

/** An output line as a terminal would last have shown it: without escape codes or control characters, and a progress bar redrawn with \r in its latest state only. */
function cleanLine(line: string): string {
	const shown = stripTerminalSequences(line).split("\r").filter((part) => part.trim()).at(-1) ?? "";
	return shown.replace(/\t/g, "  ").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "").trimEnd();
}

/** The part of a command worth showing: its first line, without a leading cd, with a script path shortened to its name and at most 50 characters. */
function shownCommand(command: string): string {
	const shown = command
		.split("\n")[0]
		.replace(/^\s*(cd\s+("[^"]*"|'[^']*'|\S+)\s*(&&|;)\s*)+/, "")
		// Leading settings such as PYTHONPATH=/some/src, which the path shortening below would cut at their last /
		.replace(/^(\w+=("[^"]*"|'[^']*'|\S*)\s+)+/, "")
		.replace(/^\S*\/(?=[^\s/]+(\s|$))/, "");
	return shown.length > 50 ? `${shown.slice(0, 49)}…` : shown;
}

/** Compiles wake_on, accepting Python's (?i) prefix that models often write but JavaScript only takes as a flag. */
function wakePattern(source: string): RegExp {
	const insensitive = source.startsWith("(?i)");
	return new RegExp(insensitive ? source.slice(4) : source, insensitive ? "i" : "");
}

/** Runs a command through the registered bash tool, such as a sandbox's, which another extension can't reach directly. */
async function throughBash(ctx: ExtensionToolContext, command: string, signal: AbortSignal, onData: (d: Buffer) => void): Promise<{ exitCode: number | null }> {
	let seen = "";
	let sent = 0;
	let full: string | undefined;
	const pass = (d: Buffer) => {
		sent += d.length;
		if (d.length) onData(d);
	};
	// Once output outgrows the tail an update holds, bash saves all of it to a file, which is read from where the updates left off
	const fromFile = () => {
		if (!full) return;
		let fd: number;
		try {
			fd = openSync(full, "r");
		} catch {
			// Not created yet; a later update or the read at the end gets it
			return;
		}
		try {
			const d = Buffer.alloc(Math.max(0, fstatSync(fd).size - sent));
			pass(d.subarray(0, readSync(fd, d, 0, d.length, sent)));
		} finally {
			closeSync(fd);
		}
	};
	const outcome = await ctx.executeTool("bash", { command }, {
		signal,
		onUpdate: (partial) => {
			full ??= (partial.details as any)?.fullOutputPath;
			if (full) return fromFile();
			// Each update holds the output so far, or only its tail from a bash without the file; what follows the previous one is new
			const text = partial.content.map((c: any) => c.text ?? "").join("");
			const anchor = seen.slice(-256);
			const found = text.lastIndexOf(anchor);
			const at = text.startsWith(seen) ? seen.length : found < 0 ? 0 : found + anchor.length;
			pass(Buffer.from(text.slice(at)));
			seen = text;
		},
	});
	// The file is complete only once bash has finished
	fromFile();
	if (signal.aborted) throw new Error("killed");
	const text = outcome.result.content.map((c: any) => c.text ?? "").join("");
	const code = (outcome.result.structuredContent as any)?.exit_code ?? /Command exited with code (\d+)$/.exec(text)?.[1];
	if (code !== undefined) return { exitCode: Number(code) };
	if (outcome.isError) throw new Error(text.trimEnd().split("\n").at(-1) || "bash failed");
	return { exitCode: 0 };
}

/** Thrown by the bash operations below when a command moves to the background, carrying the job and its output so far. */
class MovedToBackground extends Error {
	constructor(readonly job: { id: string; log: string; started: number }, readonly output: string) {
		super(`moved to background as ${job.id}`);
	}
}

export default function (pi: ExtensionAPI) {
	const jobs = new Map<string, Job>();
	let next = 1;
	// Where this session's jobs are recorded, so a restarted Pi can find them again; they are left alone once Pi is shutting down
	let sessionFile: string | undefined;
	let sessionId = String(process.pid);
	let closing = false;
	// Rewrites the session's file with the jobs Pi hasn't reported yet, or removes it when there are none. A losing it only costs the restart report
	const persist = (stopping = false) => {
		if (!sessionFile || closing) return;
		const saved: Saved[] = [...jobs.values()]
			.filter((job) => job.persisted && !job.reported)
			.map(({ id, command, log, started, status, pid, exitCode, wakeOn }) => ({ id, command, log, started, pid, exitCode, wakeOn: wakeOn && [wakeOn.source, wakeOn.flags] as [string, string], status: stopping && status === "running" ? "killed" : status }));
		try {
			if (saved.length === 0) return rmSync(sessionFile, { force: true });
			mkdirSync(dirname(sessionFile), { recursive: true });
			writeFileSync(`${sessionFile}.tmp`, JSON.stringify(saved));
			renameSync(`${sessionFile}.tmp`, sessionFile);
		} catch {
			// The jobs themselves are unaffected
		}
	};

	// While Pi is working, the message is steered in before its next step instead of following up after the whole run,
	// which for a long run left results hours late and woke Pi once per stale message when the run ended.
	// triggerWakes counts those that ask for a turn, so a non-interactive run knows one is queued for it
	let triggerWakes = 0;
	// Jobs that have ended but not reported yet: the report waits for the log to close, so the exit wait must too
	let ending = 0;
	const wake = (content: string, details: { headline: string; last: string; error: boolean }, triggerTurn = true) => {
		if (triggerTurn) triggerWakes++;
		return pi.sendMessage({ customType: "background-job", content, display: true, details }, { triggerTurn, deliverAs: "steer" });
	};

	// Jobs started in the same turn usually belong together, like several benchmarks to compare. While some of them
	// still run, a successful one's result is added to the conversation without waking Pi, so it answers once at the
	// end instead of after each job. A job that runs on too long doesn't hold the others back for more than GROUP_HOLD_MS.
	let turn = 0;
	pi.on("turn_start", async () => {
		turn++;
	});
	const holds = new Map<number, NodeJS.Timeout>();
	const runningInGroup = (job: Job) =>
		[...jobs.values()].filter((other) => other !== job && other.group === job.group && other.status === "running" && !other.watched);
	const report = (job: Job, content: string, details: { headline: string; last: string; error: boolean }) => {
		const others = job.watched ? [] : runningInGroup(job);
		// Pi stops jobs with bg_kill, so it already knows; the message is added without waking it again
		if (job.status === "killed" && !job.stalled) {
			if (others.length === 0) {
				clearTimeout(holds.get(job.group));
				holds.delete(job.group);
			}
			return wake(content, details, false);
		}
		// A failure wakes Pi straight away, so it can react before the rest of the group finishes
		if (others.length === 0 || details.error) {
			clearTimeout(holds.get(job.group));
			holds.delete(job.group);
			return wake(content, details);
		}
		wake(`${content}\n(Still running from the same turn: ${others.map((other) => other.id).join(", ")}; you'll be woken when they finish.)`, details, false);
		if (holds.has(job.group)) return;
		holds.set(job.group, setTimeout(() => {
			holds.delete(job.group);
			const still = runningInGroup(job);
			if (still.length === 0) return;
			wake(`Background jobs from the same turn are still running after ${GROUP_HOLD_MS / 60_000} minutes: ${still.map((other) => other.id).join(", ")}. The results of the ones that finished are above; you'll get a message when each of these finishes.`, {
				headline: `${still.map((other) => other.id).join(", ")} still running`,
				last: "",
				error: false,
			});
		}, GROUP_HOLD_MS));
	};

	// Wakes the agent with output lines matching pattern, batched per second and capped per job
	const watcher = (job: Job, pattern: RegExp) => {
		let partial = "";
		let pending: string[] = [];
		let timer: NodeJS.Timeout | undefined;
		let wakes = 0;
		const flush = () => {
			timer = undefined;
			// Once the job has ended, its final message carries the log tail instead
			if (job.status !== "running") return;
			wakes++;
			const capped = wakes === MAX_WAKES ? `\n(Reached ${MAX_WAKES} wake-ups; further matches are ignored, use bg_status to check.)` : "";
			wake(`Background job ${job.id} output matched /${pattern.source}/ (still running):\n${pending.slice(-TAIL_LINES).join("\n")}${capped}`, {
				headline: `${job.id} matched /${pattern.source}/`,
				last: pending[pending.length - 1] ?? "",
				error: false,
			});
			pending = [];
		};
		return (data: Buffer) => {
			if (wakes >= MAX_WAKES) return;
			const lines = (partial + data.toString("utf8")).split(/\r?\n|\r/);
			partial = lines.pop() ?? "";
			const hits = lines.filter((line) => pattern.test(line));
			if (hits.length === 0) return;
			pending.push(...hits);
			timer ??= setTimeout(flush, WAKE_DEBOUNCE_MS);
		};
	};

	const running = () => [...jobs.values()].filter((job) => job.status === "running");
	let viewing: Job | undefined;
	// "full" (the default), "compact" without the output, or "off", set with "background": { "jobs": ... } in pi's settings.json
	const jobsLine = () => (pi.getSettings() as { background?: { jobs?: string } }).background?.jobs ?? "full";
	// Set with "background": { "exitWait": <minutes> }; 0 waits with no limit, for very long jobs, as opencode run does
	const exitWaitMs = () => {
		const minutes = (pi.getSettings() as { background?: { exitWait?: unknown } }).background?.exitWait;
		if (typeof minutes !== "number" || minutes < 0) return EXIT_WAIT_MINUTES * 60_000;
		return minutes === 0 ? Infinity : minutes * 60_000;
	};
	// Shortcut that moves a running bash command to the background, set with "background": { "key": ... } ("off" disables it)
	const moveKey = (): KeyId | undefined => {
		const raw = (pi.getSettings() as { background?: { key?: unknown } }).background?.key;
		if (raw === false) return undefined;
		if (typeof raw !== "string") return Key.ctrl("b");
		const key = raw.trim().toLowerCase();
		if (!key || key === "off") return undefined;
		return key as KeyId;
	};
	// The widget is set once per session and redrawn in place: setting it again would move it below the widgets other
	// extensions added since, while running jobs belong at the top, next to what Pi is doing now
	let redrawJobs = () => {};
	let ticker: NodeJS.Timeout | undefined;
	// Set with "background": { "stall": <minutes> }; 0 never kills a quiet job
	const stallMs = () => {
		const minutes = (pi.getSettings() as { background?: { stall?: unknown } }).background?.stall;
		if (typeof minutes !== "number" || minutes < 0) return STALL_MINUTES * 60_000;
		return minutes === 0 ? Infinity : minutes * 60_000;
	};
	// Kills a job whose processes have used no CPU and which has printed nothing for stallMs(), since a hung job
	// would otherwise leave Pi waiting for it for good; Pi is woken with the reason when the job has stopped
	let checking = false;
	const checkStalls = async () => {
		const limit = stallMs();
		// A job started with wake_on, such as a dev server, is expected to sit idle
		const live = running().filter((job) => job.pidFile && !job.watched);
		if (checking || live.length === 0 || limit === Infinity) return;
		checking = true;
		try {
			const all = await processes();
			for (const job of live) {
				job.pid ??= readNumber(job.pidFile!);
				if (!all || !job.pid || job.status !== "running") continue;
				const { seconds, pids } = tree(all, job.pid);
				const now = Date.now();
				const before = job.cpu;
				// CPU used, or a process started or ended since the last check, is work, which starts the count again
				const worked = !before || seconds - before.seconds > IDLE_CPU * ((now - before.at) / 1000) || pids.size !== before.pids.size || [...pids].some((pid) => !before.pids.has(pid));
				if (worked) job.lastBusy = now;
				job.cpu = { seconds, at: now, pids };
				if (now - Math.max(job.lastOutput ?? job.started, job.lastBusy ?? job.started) < limit) continue;
				job.stalled = limit / 60_000;
				job.controller.abort();
			}
		} finally {
			checking = false;
		}
	};
	let stallTicker: NodeJS.Timeout | undefined;
	const showJobs = () => {
		if (running().length > 0) {
			ticker ??= setInterval(() => redrawJobs(), 1000);
			stallTicker ??= setInterval(checkStalls, Math.min(STALL_CHECK_MS, stallMs() / 4));
		} else {
			clearInterval(ticker);
			clearInterval(stallTicker);
			ticker = stallTicker = undefined;
		}
		redrawJobs();
	};
	// Running bash commands that the move shortcut can push to the background now, by tool call id, once they have run for
	// HINT_AFTER_MS. Shared so pi-polish can show the hint under the command's row instead of in the jobs line.
	const hinted = new Map<string, () => void>();
	(globalThis as any)[Symbol.for("pi-background.movable")] = hinted;
	(globalThis as any)[Symbol.for("pi-background.running")] = () => running().length;
	(globalThis as any)[Symbol.for("pi-background.moveKey")] = moveKey;
	let stopMoveKey = () => {};
	const jobsWidget = (theme: any, ctx: ExtensionContext) => {
		// Maps each rendered job row index to a job id (or "" for the collapsed summary line) so clicks open /bg
		let rowTargets: string[] = [];
		return {
			invalidate() {},
			handleMouse(event: TuiMouseEvent) {
				if (event.type !== "click" || event.button !== "left" || viewerOpen) return undefined;
				const target = rowTargets[event.y];
				if (target === undefined) return undefined;
				void showJob(target, ctx);
				return { handled: true };
			},
			render(width: number) {
				if (jobsLine() === "off") {
					rowTargets = [];
					return [];
				}
				const live = running().filter((job) => job !== viewing);
				const silentFor = (job: Job) => Date.now() - (job.lastOutput ?? job.started);
				let lines: string[];
				if (live.length <= MAX_SHOWN_JOBS) {
					rowTargets = live.map((job) => job.id);
					lines = live.map((job) => {
						const silent = silentFor(job);
						const detail = silent >= SILENT_AFTER_MS ? ` · no output for ${duration(silent)}` : jobsLine() === "full" && job.lastLine ? ` · ${job.lastLine}` : "";
						const text = theme.fg("accent", "⏵ ") + theme.fg("toolTitle", `${job.id} ${shownCommand(job.command)}`) + theme.fg("dim", ` · ${elapsed(job)}${detail}`);
						return truncateToWidth(text, width);
					});
				} else {
					// Past a few jobs, a line each crowds the input, so they share one with just the count, and a warning when
					// some have gone quiet, since they may be stuck; /bg has the rest
					rowTargets = [""];
					const silent = live.filter((job) => silentFor(job) >= SILENT_AFTER_MS).length;
					const warning = silent ? theme.fg("warning", ` · ${silent} silent for ${SILENT_AFTER_MS / 60_000}m+`) : "";
					lines = [truncateToWidth(theme.fg("accent", "⏵ ") + theme.fg("toolTitle", `${live.length} jobs`) + warning, width)];
				}
				const key = moveKey();
				if (key && hinted.size > 0 && !(globalThis as any)[Symbol.for("pi-polish.showsMoveHint")]) lines.push(theme.fg("dim", `  ${key} to run in background`));
				return lines;
			},
		};
	};

	const noJob = (id: string, lead: string) => `No background job ${id}; ${lead} ${[...jobs.keys()].join(", ") || "none"}`;
	const find = (id: string): Job => {
		const job = jobs.get(id);
		if (!job) throw new Error(noJob(id, "known:"));
		return job;
	};
	const stop = (job: Job) => {
		if (job.status !== "running") return `${job.id} already ${job.status}`;
		job.controller.abort();
		return `Stopping ${job.id}`;
	};

	// Compact, Claude-Code-style rows instead of pi's default boxes: quiet grey once done, with a dot only while running
	// or failed. A branch is "  └ text" in dim, with long and extra lines wrapped under the text instead of at the left edge
	const branch = (theme: any, text: string, head?: string) => ({
		invalidate() {},
		render: (width: number) => [
			...(head ? [truncateToWidth(head, width)] : []),
			...wrapTextWithAnsi(text, Math.max(10, width - 4)).map((line, i) => theme.fg("dim", `${i === 0 ? "  └ " : "    "}${line}`)),
		],
	});
	pi.registerMessageRenderer("background-job", (message, { expanded }, theme) => {
		const d = (message.details ?? {}) as { headline?: string; last?: string; error?: boolean };
		const title = `Background ${d.headline ?? ""}`;
		const head = d.error ? theme.fg("error", "● ") + theme.fg("toolTitle", title) : `  ${theme.fg("dim", title)}`;
		return branch(theme, expanded ? String(message.content) : (d.last ?? ""), head);
	});
	// One line, like pi-polish's shell rows; expanded (ctrl+o) shows the whole text, wrapped under the row
	const row = (theme: any, text: string, context: any, full = text) => ({
		invalidate() {},
		render(width: number) {
			const color = context.isError ? "error" : context.executionStarted && context.isPartial ? "accent" : undefined;
			const mark = color ? theme.fg(color, "● ") : "  ";
			const paint = (line: string) => theme.fg(color ? "toolTitle" : "dim", line);
			if (!context.expanded) return [mark + paint(truncateToWidth(text, Math.max(10, width - 2)))];
			return wrapTextWithAnsi(full, Math.max(10, width - 2)).map((line, i) => (i === 0 ? mark : "  ") + paint(line));
		},
	});
	const note = (theme: any, result: any, expanded: boolean) => {
		const text = result.content?.map((c: any) => c.text ?? "").join("\n") ?? "";
		// Collapsed: first sentence only ("Started bg1"), without the log path
		const short = text.split("\n")[0].split(";")[0];
		return branch(theme, expanded ? text : short);
	};

	// A bash command that moves to the background brings its start time and the output it printed before.
	const startJob = (
		command: string,
		pattern: RegExp | undefined,
		controller: AbortController,
		run: (onData: (d: Buffer) => void, job: Job) => Promise<{ exitCode: number | null }>,
		earlier?: { started: number; output: Buffer; lastOutput?: number },
		// A persisted job, or one found again after a restart, or the file a moved bash command's shell wrote its pid to
		kept?: { persisted?: boolean; saved?: Saved; pidFile?: string },
	) => {
		const id = kept?.saved?.id ?? `bg${next++}`;
		const dir = join(tmpdir(), "pi-bg");
		mkdirSync(dir, { recursive: true });
		const persisted = Boolean(kept?.persisted || kept?.saved);
		// A persisted job's files are named by session and by chance, so neither a later Pi with the same pid nor a second Pi in the session shares them
		const log = kept?.saved?.log ?? join(dir, persisted ? `${sessionId}-${id}-${randomUUID().slice(0, 8)}.log` : `${process.pid}-${id}.log`);
		// A persisted job's own shell writes its log; Pi only reads it
		if (persisted && !kept?.saved) {
			// Nothing of an earlier job with this name, such as another Pi's with the same pid, is taken for this one's
			for (const stale of [".pid", ".exit"]) rmSync(`${log}${stale}`, { force: true });
			writeFileSync(log, "");
		}
		const out = persisted ? undefined : createWriteStream(log);
		const job: Job = {
			id,
			command,
			log,
			started: kept?.saved?.started ?? earlier?.started ?? Date.now(),
			controller,
			status: "running",
			group: turn,
			watched: Boolean(pattern),
			wakeOn: pattern,
			persisted,
			pidFile: persisted ? `${log}.pid` : kept?.pidFile,
			pid: kept?.saved?.pid,
		};
		if (kept?.saved) job.lastOutput = statSync(log, { throwIfNoEntry: false })?.mtimeMs;
		jobs.set(id, job);
		persist();
		// A job found again after a restart was not spawned here, so only its group can be stopped
		controller.signal.addEventListener("abort", () => job.pid && killGroup(job.pid), { once: true });

		const watch = pattern ? watcher(job, pattern) : undefined;
		// A job that hangs without output would otherwise go unnoticed until the user looks, and pi-goal-loop waits for it.
		// Pi is woken once per quiet spell; output starts the count again
		const silence = setTimeout(() => {
			const quiet = `${SILENT_AFTER_MS / 60_000} minutes`;
			wake(`Background job ${id} is still running but has printed nothing for ${quiet}. Check whether it's stuck, with bg_status or its CPU use in ps: if it is, stop it with bg_kill and fix the cause; if it's working, carry on, and you'll be woken when it exits.`, {
				headline: `${id} silent for ${quiet}`,
				last: "",
				error: false,
			});
		}, SILENT_AFTER_MS);
		const onData = (d: Buffer) => {
			silence.refresh();
			out?.write(d);
			watch?.(d);
			job.lastOutput = Date.now();
			const last = d.toString("utf8").split("\n").map(cleanLine).filter((line) => line.trim()).at(-1)?.trim();
			if (last) job.lastLine = last;
		};
		if (earlier?.output.length) {
			onData(earlier.output);
			job.lastOutput = earlier.lastOutput;
		}

		run(onData, job)
			.then(({ exitCode }) => {
				job.status = "exited";
				job.exitCode = exitCode;
			})
			.catch((err: Error) => {
				job.status = controller.signal.aborted ? "killed" : "failed";
				const message = `\n[bg] ${job.stalled ? "killed: hung" : err.message}\n`;
				if (out) out.write(message);
				else appendFileSync(log, message);
			})
			.finally(() => {
				clearTimeout(silence);
				job.ended = Date.now();
				if (!job.persisted && job.pidFile) rmSync(job.pidFile, { force: true });
				persist();
				showJobs();
				ending++;
				const done = () => {
					ending--;
					// A kill from session shutdown has no session left to notify
					if (job.status === "killed" && !jobs.has(id)) return;
					const result = job.stalled
						? `${id} hung (no output and no CPU for ${job.stalled} min), killed; log: ${log}`
						: `Background job finished: ${summary(job)}`;
					report(job, `${result}\nLast lines:\n${tail(log, TAIL_LINES)}`, {
						headline: job.stalled ? `${id} hung, killed · ${elapsed(job)}` : `${id} ${job.status === "exited" ? `exited ${job.exitCode}` : job.status} · ${elapsed(job)}`,
						last: tail(log, 1),
						error: Boolean(job.stalled) || job.status !== "exited" || job.exitCode !== 0,
					});
					job.reported = true;
					persist();
				};
				if (out) out.end(done);
				else done();
			});

		showJobs();
		return job;
	};

	// Pi's bash, except that a command still running after AUTO_BACKGROUND_SECS becomes a background job
	// instead of blocking the turn until it ends or times out. The command keeps running in the same
	// process; its output so far goes to the job's log, and Pi gets the usual message when it exits.
	const handoff = (local: BashOperations, toolCallId: string): BashOperations => ({
		exec(command, cwd, options) {
			// Pi's own check, which its exec would otherwise have made
			if (options.timeout !== undefined && !(Number.isFinite(options.timeout) && options.timeout > 0)) {
				return Promise.reject(new Error("Invalid timeout: must be a finite number of seconds"));
			}
			const started = Date.now();
			// Its own signal, so a job outlives the turn; until then the turn's abort is passed on
			const controller = new AbortController();
			const forward = () => controller.abort();
			if (options.signal?.aborted) controller.abort();
			options.signal?.addEventListener("abort", forward, { once: true });
			// The output so far goes to the job's log; only its last TAIL_BYTES are kept, like the log tails
			let earlier = Buffer.alloc(0);
			let lastOutput: number | undefined;
			let sink = (d: Buffer) => {
				earlier = Buffer.concat([earlier, d]).subarray(-TAIL_BYTES);
				lastOutput = Date.now();
				options.onData(d);
			};
			const env = { ...(options.env ?? process.env), PYTHONUNBUFFERED: "1" };
			// A timeout moves the command to the background sooner rather than stopping it, so its work isn't lost
			const after = Math.min(options.timeout ?? AUTO_BACKGROUND_SECS, AUTO_BACKGROUND_SECS);
			// The shell writes its pid first, so a command that hangs once it is a job can be seen to be idle
			const pidFile = join(tmpdir(), "pi-bg", `${randomUUID()}.pid`);
			mkdirSync(dirname(pidFile), { recursive: true });
			const running = local.exec(DETACHABLE ? `echo $$ > ${quote(pidFile)}; ${command}` : command, cwd, { onData: (d) => sink(d), signal: controller.signal, env });
			let moved = false;
			return new Promise((resolve, reject) => {
				let timer: NodeJS.Timeout | undefined;
				let hint: NodeJS.Timeout | undefined;
				const settle = () => {
					clearTimeout(timer);
					clearTimeout(hint);
					options.signal?.removeEventListener("abort", forward);
					if (hinted.delete(toolCallId)) redrawJobs();
				};
				const move = () => {
					settle();
					moved = true;
					const output = earlier;
					const job = startJob(command, undefined, controller, (onData) => {
						sink = onData;
						return running;
					}, { started, output, lastOutput }, DETACHABLE ? { pidFile } : undefined);
					reject(new MovedToBackground(job, output.toString("utf8")));
				};
				timer = setTimeout(move, after * 1000);
				hint = setTimeout(() => {
					if (!moveKey()) return;
					hinted.set(toolCallId, move);
					redrawJobs();
				}, HINT_AFTER_MS);
				running.then(resolve, reject).finally(() => {
					settle();
					if (!moved) rmSync(pidFile, { force: true });
				});
			});
		},
	});
	// Only Pi's own bash is wrapped; one that another extension replaced, such as a sandbox's, is left alone. By
	// session_start every extension has registered its tools, whichever order they loaded in.
	let wrapped = false;
	// bg_run then runs its jobs through that bash, so they stay inside such a sandbox
	let foreignBash = false;
	pi.on("session_start", async () => {
		if (wrapped) return;
		foreignBash = !pi.getAllTools().find((tool) => tool.name === "bash")?.sourceInfo.path.startsWith("builtin:");
		if (foreignBash) return;
		wrapped = true;
		const pisBash = createBashToolDefinition(process.cwd());
		pi.registerTool({
			...pisBash,
			promptGuidelines: [
				...(pisBash.promptGuidelines ?? []),
				`A bash command still running after ${AUTO_BACKGROUND_SECS} seconds, or after its timeout if that is shorter, moves to the background on its own, as if started with bg_run, and you get its job id instead of its output; it is not stopped. Still start a command you expect to take that long with bg_run, so you choose wake_on and the turn isn't held up first.`,
			],
			async execute(toolCallId, params, signal, onUpdate, ctx) {
				// Built per call from the same settings Pi builds its own bash from
				const { shellPath, shellCommandPrefix } = pi.getSettings();
				const bash = createBashToolDefinition(ctx.cwd, { commandPrefix: shellCommandPrefix, operations: handoff(createLocalBashOperations({ shellPath }), toolCallId) });
				try {
					return await bash.execute(toolCallId, params, signal, onUpdate, ctx);
				} catch (err) {
					if (!(err instanceof MovedToBackground)) throw err;
					const { id, log, started } = err.job;
					const soFar = err.output.trimEnd().split("\n").slice(-TAIL_LINES).join("\n") || "(no output)";
					const text = `Still running after ${duration(Date.now() - started)}, so it moved to the background as ${id}. You will be notified when it exits; check it with bg_status, or stop it with bg_kill if it shouldn't take this long.\nOutput so far:\n${soFar}\nlog: ${log}`;
					return { content: [{ type: "text", text }], details: undefined };
				}
			},
		});
	});

	pi.registerTool({
		name: "bg_run",
		label: "Background",
		description:
			"Start a shell command in the background and return immediately with a job id. Output goes to a log file. " +
			"When the command exits you automatically receive a message with its exit code and the last log lines, so do not poll or sleep waiting for it.",
		promptSnippet: "Run long shell commands (downloads, builds, long test suites) in the background",
		promptGuidelines: [
			"Use bg_run instead of bash for any command that may take longer than about 30 seconds, in particular: downloading large files, datasets, dumps or model weights; " +
				"installing heavy packages (torch, tensorflow, CUDA libraries, transformers, large requirement sets) or creating environments with them; cloning large repositories; " +
				"builds, compiles and docker builds; full test suites of non-trivial projects; training, evaluation, benchmark and data-processing scripts; and anything that sleeps, waits or polls.",
			"Run quick checks, short scripts and test files that likely finish within a minute with bash, even when you're not sure: their result is needed now, and each bg_run job reports back as a separate message.",
			"After bg_run, continue with independent work or end your turn; a message with the exit code and log tail arrives automatically when the job exits, so never sleep, poll or tail the log to wait for it.",
			"Keep using bash for quick commands whose output you need right away, such as git, ls, cat, grep, find, file inspection and short checks.",
			"Pass wake_on only when you must act before a bg_run job ends, such as a server becoming ready to test against, or when the user asked to follow its progress. Make it a pattern for that one event, which matches once, not a line the job prints for every item, file, epoch or step. To report a job's result, leave wake_on out: the exit message already brings the exit code and last lines.",
			"Don't redirect a bg_run command's output to a file (> file, 2>&1, nohup): bg_run already saves all of it to the job's log, and redirecting hides the job's progress from the user and from wake_on. If the output should be kept, tell the user where the job's log is.",
			"bg_run starts only after the other tool calls in the same reply have finished, so editing a file and starting a job that uses it in one reply is safe.",
			"Use bg_status to check progress of a bg_run job and bg_kill to stop one.",
			"Unless the user explicitly asks for that bash command, never wait, poll or sleep in bash (while/until loops with sleep, watch, repeated status checks), not even as part of a larger command; start the wait with bg_run and pass wake_on to be woken when the awaited output appears.",
			"Unless the user explicitly asks otherwise, start long-running processes (training or evaluation runs, servers, watchers) with bg_run, not with & or nohup in bash followed by sleep.",
		],
		// Runs after the edits in the same reply, so the job starts from the code pi just wrote
		executionMode: "sequential",
		renderShell: "self",
		renderCall: (args: any, theme, context) => {
			const command = String(args?.command ?? "");
			// Collapsed, without leading settings such as PYTHONPATH=/some/src, like the jobs line; ctrl+o shows them
			const short = shortCommand(command, args?.cwd ?? process.cwd()).replace(/^(\w+=("[^"]*"|'[^']*'|\S*)\s+)+/, "");
			return row(theme, `Background $ ${short}`, context, `Background $ ${command.trim()}`);
		},
		renderResult: (result, { expanded }, theme) => note(theme, result, expanded),
		parameters: Type.Object({
			command: Type.String({ description: "Shell command to run" }),
			cwd: Type.Optional(Type.String({ description: "Working directory (defaults to the session cwd)" })),
			wake_on: Type.Optional(
				Type.String({
					description: `Regex; also wake you while the job runs whenever an output line matches, e.g. 'listening on|ready'. Matches within a second are batched; at most ${MAX_WAKES} wake-ups per job.`,
				}),
			),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			// Models use a job that sleeps first as a timer, to wait for another job, although they're woken when it exits
			if (/^\s*sleep\s+[\d.]+[smh]?\s*($|;|&&|\n)/.test(params.command)) {
				throw new Error("Don't start a job with sleep to wait: you're woken automatically when a background job exits or its output matches wake_on. Run the command itself, or end your turn to wait.");
			}
			const pattern = params.wake_on ? wakePattern(params.wake_on) : undefined;
			const controller = new AbortController();
			// The same shell and command prefix as Pi's own bash, from settings.json; without shellPath, Windows can pick WSL's bash
			const { shellPath, shellCommandPrefix } = pi.getSettings();
			const ops = createLocalBashOperations({ shellPath });
			// Output goes to a pipe, where Python would buffer prints until it exits; unbuffered, the latest line and wake_on stay live
			const command = `export PYTHONUNBUFFERED=1; ${params.command}`;
			const { id, log } = startJob(params.command, pattern, controller, (onData, job) => {
				if (foreignBash) return throughBash(ctx, params.cwd ? `cd ${quote(params.cwd)} && ${command}` : command, controller.signal, onData);
				if (!job.persisted) return ops.exec(shellCommandPrefix ? `${shellCommandPrefix}\n${command}` : command, params.cwd ?? ctx.cwd, { onData, signal: controller.signal });
				// The job's shell writes the log and its exit code, so it carries on if Pi dies; Pi follows the log
				const drain = follow(job.log, 0, onData);
				const timer = setInterval(() => {
					drain();
					// Recorded as soon as the shell has written it, for a Pi that dies before the first stall check
					if (!job.pid && (job.pid = readNumber(`${job.log}.pid`))) persist();
				}, FOLLOW_MS);
				return ops
					.exec(detached(job.log, shellCommandPrefix, command), params.cwd ?? ctx.cwd, { onData: (d) => appendFileSync(job.log, d), signal: controller.signal })
					.finally(() => {
						clearInterval(timer);
						drain();
					});
			}, undefined, { persisted: !foreignBash && DETACHABLE });
			return { content: [{ type: "text", text: `Started ${id}; log: ${log}. You will be notified when it exits.` }], details: { id, log } };
		},
	});

	pi.registerTool({
		name: "bg_status",
		label: "Background status",
		description: "List background jobs, or show one job's state and the tail of its log.",
		renderShell: "self",
		renderCall: (args: any, theme, context) => row(theme, `Background status ${args?.id ?? "(all)"}`, context),
		renderResult: (result, { expanded }, theme) => note(theme, result, expanded),
		parameters: Type.Object({
			id: Type.Optional(Type.String({ description: "Job id such as bg1; omit to list all jobs" })),
			lines: Type.Optional(Type.Number({ description: `Log lines to show (default ${TAIL_LINES})` })),
		}),
		async execute(_toolCallId, params) {
			if (!params.id) {
				const text = [...jobs.values()].map(summary).join("\n") || "No background jobs.";
				return { content: [{ type: "text", text }], details: {} };
			}
			const job = find(params.id);
			return { content: [{ type: "text", text: `${summary(job)}\n${tail(job.log, params.lines ?? TAIL_LINES)}` }], details: {} };
		},
	});

	pi.registerTool({
		name: "bg_kill",
		label: "Background kill",
		description: "Stop a running background job and its child processes.",
		renderShell: "self",
		renderCall: (args: any, theme, context) => row(theme, `Background kill ${args?.id ?? ""}`, context),
		renderResult: (result, { expanded }, theme) => note(theme, result, expanded),
		parameters: Type.Object({ id: Type.String({ description: "Job id such as bg1" }) }),
		async execute(_toolCallId, params) {
			const job = find(params.id);
			return { content: [{ type: "text", text: stop(job) }], details: {} };
		},
	});

	const normalizeJobId = (raw: string) => raw.trim().toLowerCase().replace(/^(\d+)$/, "bg$1");

	let viewerOpen = false;
	const showJob = async (args: string, ctx: ExtensionContext) => {
		if (!ctx.hasUI || viewerOpen) return;
		const trimmed = args.trim();
		const killMatch = /^kill(?:\s+(.+))?$/i.exec(trimmed);
		if (killMatch) {
			const idArg = killMatch[1]?.trim();
			if (!idArg) return ctx.ui.notify("Usage: /bg kill <id>", "info");
			const target = jobs.get(normalizeJobId(idArg));
			if (!target) return ctx.ui.notify(noJob(idArg, "there's"), "warning");
			return ctx.ui.notify(stop(target), "info");
		}
		if (jobs.size === 0) return ctx.ui.notify("No background jobs yet", "info");
		const wanted = trimmed ? normalizeJobId(trimmed) : "";
		let job: Job | undefined = wanted ? jobs.get(wanted) : jobs.size === 1 ? [...jobs.values()][0] : undefined;
		if (wanted && !job) return ctx.ui.notify(noJob(trimmed, "there's"), "warning");
		viewerOpen = true;
		try {
			while (true) {
				if (!job) {
					const all = [...jobs.values()].reverse();
					// Running jobs first, then the latest finished ones
					const listed = [...all.filter((other) => other.status === "running"), ...all.filter((other) => other.status !== "running").slice(0, MAX_LISTED_FINISHED)];
					// Matched by position, since the elapsed time in a label changes while the list is open
					// Ids and commands padded to one width, so the states and times line up
					const idWidth = Math.max(...listed.map((other) => other.id.length));
					const commandWidth = Math.max(...listed.map((other) => shownCommand(other.command).length));
					const options = listed.map((other) => `${other.id.padEnd(idWidth)} ${shownCommand(other.command).padEnd(commandWidth)} · ${state(other)} · ${elapsed(other)}`);
					job = listed[options.indexOf((await ctx.ui.select("Background jobs", options)) ?? "")];
					if (!job) return;
				}
				const shown = job;
				viewing = shown;
				redrawJobs();
				const log = shown.log.replace(homedir(), "~");
				const action = await ctx.ui.custom<"back" | "close">((tui, theme, _kb, done) => {
					// null follows the bottom as new output arrives; a number pins the top visible line while scrolling
					let scrollTop: number | null = null;
					let confirmKill = false;
					const readLines = () => {
						const text = tail(shown.log, SCROLL_LINES);
						return text === "(no output)" ? [] : text.split("\n");
					};
					// At most half the terminal, so the conversation above stays in view
					const pageHeight = () => Math.max(3, Math.min(TAIL_LINES, Math.floor(tui.terminal.rows / 2)));
					const scroll = (delta: number) => {
						const maxTop = Math.max(0, readLines().length - pageHeight());
						const current = scrollTop === null ? maxTop : Math.min(scrollTop, maxTop);
						const target = Math.max(0, Math.min(maxTop, current + delta));
						scrollTop = target >= maxTop ? null : target;
						tui.requestRender();
					};
					const timer = setInterval(() => tui.requestRender(), 1000);
					return {
						dispose: () => clearInterval(timer),
						invalidate() {},
						handleInput: (data: string) => {
							if (confirmKill) {
								confirmKill = false;
								if (data === "x" && shown.status === "running") shown.controller.abort();
								return tui.requestRender();
							}
							if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c")) || data === "q") return done("close");
							if ((matchesKey(data, Key.left) || matchesKey(data, Key.backspace)) && jobs.size > 1) return done("back");
							if (data === "x" && shown.status === "running") {
								confirmKill = true;
								return tui.requestRender();
							}
							const page = pageHeight();
							if (matchesKey(data, Key.up)) return scroll(-1);
							if (matchesKey(data, Key.down)) return scroll(1);
							if (matchesKey(data, Key.pageUp)) return scroll(-page);
							if (matchesKey(data, Key.pageDown)) return scroll(page);
							if (matchesKey(data, Key.home)) {
								scrollTop = readLines().length > page ? 0 : null;
								return tui.requestRender();
							}
							if (matchesKey(data, Key.end)) {
								scrollTop = null;
								return tui.requestRender();
							}
						},
						// Clicking the title row closes it again, like a click opened it from the jobs line
						handleMouse: (event: TuiMouseEvent) => {
							if (event.type === "wheel" && event.wheelDelta) {
								scroll(event.wheelDelta);
								return { handled: true };
							}
							if (event.type !== "click" || event.button !== "left" || event.y !== 1) return undefined;
							done("close");
							return { handled: true };
						},
						render(width: number) {
							if (confirmKill && shown.status !== "running") confirmKill = false;
							const color = shown.status === "running" ? "accent" : shown.status === "exited" && shown.exitCode === 0 ? "success" : "error";
							const title = theme.fg(color, " ● ") + theme.fg("toolTitle", `${shown.id} ${shownCommand(shown.command)}`);
							const status = theme.fg("muted", `${state(shown)} · ${elapsed(shown)} `);
							const gap = Math.max(1, width - visibleWidth(title) - visibleWidth(status));
							const lines = readLines();
							const page = pageHeight();
							const maxTop = Math.max(0, lines.length - page);
							const top = scrollTop === null ? maxTop : Math.min(scrollTop, maxTop);
							const slice = lines.slice(top, top + page);
							const output = slice.length === 0 ? [theme.fg("dim", theme.italic("   no output yet"))] : slice.map((line) => `   ${cleanLine(line)}`);
							const footer = confirmKill
								? theme.fg("warning", ` press x again to kill ${shown.id}`)
								: theme.fg(
										"dim",
										` ${[
											maxTop > 0 ? `↑↓ ${top + 1}–${top + slice.length}/${lines.length}` : "",
											shown.status === "running" ? "x kill" : "",
											jobs.size > 1 ? "← list" : "",
											"esc close",
											log,
										]
											.filter(Boolean)
											.join(" · ")}`,
									);
							return [
								theme.fg("borderMuted", "─".repeat(width)),
								title + " ".repeat(gap) + status,
								...output,
								footer,
								theme.fg("borderMuted", "─".repeat(width)),
							].map((line) => truncateToWidth(line, width));
						},
					};
				});
				viewing = undefined;
				redrawJobs();
				if (action !== "back") return;
				job = undefined;
			}
		} finally {
			viewerOpen = false;
			viewing = undefined;
			redrawJobs();
		}
	};
	pi.registerCommand("bg", {
		description: "Show or stop a background job",
		getArgumentCompletions: (prefix) => {
			const lower = prefix.trimStart().toLowerCase();
			if (lower.startsWith("kill ")) {
				const rest = lower.slice(5).trim();
				const matching = running().filter((job) => job.id.startsWith(rest));
				return matching.length ? matching.map((job) => ({ value: `kill ${job.id}`, label: `kill ${job.id}`, description: shownCommand(job.command) })) : null;
			}
			const matching = [...jobs.values()].filter((job) => job.id.startsWith(lower.trim()));
			const items = matching.map((job) => ({ value: job.id, label: job.id, description: `${shownCommand(job.command)} · ${state(job)}` }));
			if ("kill".startsWith(lower.trim()) && running().length > 0) {
				items.push({ value: "kill ", label: "kill <id>", description: "Stop a running background job" });
			}
			return items.length ? items : null;
		},
		handler: showJob,
	});
	// "/bg3" without the space isn't a command, so pi would send it to the model as a message; open the job instead
	pi.on("input", async (event, ctx) => {
		const id = event.text.trim().match(/^\/(bg\d+)$/i)?.[1];
		if (!id || !jobs.has(id.toLowerCase())) return { action: "continue" };
		await showJob(id, ctx);
		return { action: "handled" };
	});

	pi.on("session_start", async (_event, ctx) => {
		if (ctx.mode === "tui") {
			ctx.ui.setWidget("background-jobs", (tui, theme) => {
				redrawJobs = () => tui.requestRender();
				return jobsWidget(theme, ctx);
			});
			stopMoveKey();
			stopMoveKey = ctx.ui.onTerminalInput((data) => {
				const key = moveKey();
				if (!key || hinted.size === 0 || !matchesKey(data, key)) return undefined;
				for (const move of [...hinted.values()]) move();
				return { consume: true };
			});
		}
		// After /reload or a resume, carry on after the ids already in the conversation so "bg3" keeps meaning one job
		for (const entry of ctx.sessionManager.getBranch()) {
			const msg = entry.type === "message" ? (entry.message as any) : undefined;
			const n = Number(/^bg(\d+)$/.exec(msg?.role === "toolResult" && msg.toolName === "bg_run" ? String(msg.details?.id) : "")?.[1]);
			if (n >= next) next = n + 1;
		}
		closing = false;
		sessionId = ctx.sessionManager.getSessionId();
		sessionFile = join(getAgentDir(), "background", `${sessionId}.json`);
		await resume(sessionFile);
	});

	// Jobs of this session recorded by a Pi that is gone. Pi would otherwise wait for them for good: those that ended
	// meanwhile are reported with their exit code, and those still running are followed again like the ones Pi started
	const resume = async (file: string) => {
		let saved: Saved[];
		try {
			saved = JSON.parse(readFileSync(file, "utf8"));
		} catch {
			return;
		}
		const ended: { text: string; last: string; error: boolean; stopped: boolean }[] = [];
		for (const record of saved) {
			const n = Number(/^bg(\d+)$/.exec(record.id)?.[1]);
			if (n >= next) next = n + 1;
			if (jobs.has(record.id)) continue;
			const pid = record.pid ?? readNumber(`${record.log}.pid`);
			const code = readNumber(`${record.log}.exit`) ?? (record.status === "exited" ? record.exitCode : undefined);
			if (code === undefined && record.status === "running" && pid && (await runs(pid, record.log))) {
				const controller = new AbortController();
				startJob(record.command, record.wakeOn && new RegExp(...record.wakeOn), controller, (onData, job) => outlive(job, onData), undefined, { saved: { ...record, pid } });
				continue;
			}
			const how = code !== undefined && code !== null ? `ended while Pi was down, exit ${code}` : record.status === "killed" ? "was stopped when Pi shut down" : "died while Pi was down, with no exit code recorded";
			// Known to bg_status and /bg like the rest
			jobs.set(record.id, {
				id: record.id,
				command: record.command,
				log: record.log,
				started: record.started,
				pid,
				controller: new AbortController(),
				status: code === undefined || code === null ? (record.status === "killed" ? "killed" : "failed") : "exited",
				exitCode: code,
				ended: statSync(`${record.log}.exit`, { throwIfNoEntry: false })?.mtimeMs ?? Date.now(),
				group: turn,
				watched: false,
				persisted: true,
				reported: true,
			});
			ended.push({ text: `${record.id} ${how}: ${record.command}\n  log: ${record.log}\nLast lines:\n${tail(record.log, TAIL_LINES)}`, last: tail(record.log, 1), error: code !== 0, stopped: record.status === "killed" && code === undefined });
		}
		persist();
		// Jobs Pi stopped itself on shutdown, like those it stops with bg_kill, are added without waking it; the rest are news it has to act on
		for (const stopped of [false, true]) {
			const jobs = ended.filter((job) => job.stopped === stopped);
			if (jobs.length === 0) continue;
			wake(`Background job ${jobs.map((job) => job.text).join("\n\nBackground job ")}`, {
				headline: jobs.length === 1 ? jobs[0].text.split(":")[0] : `${jobs.length} jobs ${stopped ? "stopped when Pi shut down" : "ended while Pi was down"}`,
				last: jobs.at(-1)!.last,
				error: jobs.some((job) => job.error),
			}, !stopped);
		}
	};

	// Follows a job Pi didn't start until it ends, by the exit code its shell left beside the log, or its pid going away
	const outlive = async (job: Job, onData: (d: Buffer) => void): Promise<{ exitCode: number | null }> => {
		const drain = follow(job.log, statSync(job.log, { throwIfNoEntry: false })?.size ?? 0, onData);
		for (;;) {
			const gone = !alive(job.pid!);
			drain();
			const code = readNumber(`${job.log}.exit`);
			if (code !== undefined) return { exitCode: code };
			if (job.controller.signal.aborted) throw new Error("killed");
			if (gone) throw new Error("the process is gone and left no exit code");
			await new Promise((resolve) => setTimeout(resolve, FOLLOW_MS));
		}
	};

	// pi -p and --mode json exit as soon as the agent settles, and session_shutdown stops the jobs with it, so wait for
	// them here instead: a queued wake makes Pi continue and read the result. RPC waits too when its caller asked for it
	// with PI_BACKGROUND_SETTLE_WAIT=1; the TUI never waits, someone is chatting there
	// Jobs started with wake_on, such as a dev server, may never end, so they never hold the exit
	pi.on("agent_before_settle", async (_event, ctx) => {
		if (ctx.mode !== "print" && ctx.mode !== "json" && !(ctx.mode === "rpc" && process.env.PI_BACKGROUND_SETTLE_WAIT === "1")) return;
		const seen = triggerWakes;
		const until = Date.now() + exitWaitMs();
		while ((running().some((job) => !job.watched) || ending > 0) && triggerWakes === seen && Date.now() < until) {
			await new Promise((resolve) => setTimeout(resolve, SETTLE_POLL_MS));
		}
	});

	pi.on("session_shutdown", async () => {
		clearInterval(ticker);
		clearInterval(stallTicker);
		// The jobs are stopped below, which a restart should report rather than mistake for a job that is still running
		persist(true);
		closing = true;
		for (const timer of holds.values()) clearTimeout(timer);
		holds.clear();
		for (const job of jobs.values()) {
			if (job.status === "running") job.controller.abort();
		}
		jobs.clear();
	});
}
