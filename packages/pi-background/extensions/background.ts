import { randomUUID } from "node:crypto";
import { closeSync, createWriteStream, fstatSync, mkdirSync, openSync, readSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type BashOperations,
	createBashToolDefinition,
	createLocalBashOperations,
	type ExtensionAPI,
	type ExtensionContext,
	type ExtensionToolContext,
} from "@earendil-works/pi-coding-agent";
import { type Component, Key, type KeyId, matchesKey, stripTerminalSequences, truncateToWidth, type TuiMouseEvent, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { shortCommand } from "./command.ts";

// Pi puts a line at the bottom of the stack above the input each time it's set, so setting one sets the lines that
// belong below it again. The same order in every pi-extensions extension that shows a line, so each still works alone
const WIDGET_ORDER = ["pi-polish-turn", "heads-up", "recap", "feedback", "subagents", "background-jobs", "goal", "tasklist"];
type Widget = (tui: any, theme: any) => any;
function setWidgetInOrder(ui: { setWidget(key: string, content: any): void }, key: string, widget: Widget | undefined) {
	// Kept on Pi's ui object, which /reload and session switches replace, so lines from before them aren't set again
	const shown: Map<string, Widget> = ((ui as any)[Symbol.for("pi-extensions.widgets")] ??= new Map());
	if (widget) shown.set(key, widget);
	else shown.delete(key);
	ui.setWidget(key, widget);
	for (const below of WIDGET_ORDER.slice(WIDGET_ORDER.indexOf(key) + 1)) if (shown.has(below)) ui.setWidget(below, shown.get(below));
}

const TAIL_LINES = 20;
const SCROLL_LINES = 1000;
const TAIL_BYTES = 64 * 1024;
// A bash command still running after this long moves to the background, so it no longer blocks the turn
const AUTO_BACKGROUND_SECS = 120;
const WAKE_DEBOUNCE_MS = 1000;
const MAX_WAKES = 10;
// Longer lines, such as JSON without line breaks, are cut in what Pi gets to read
const MAX_LINE = 2000;
const cut = (line: string, from = 0) => (line.length > MAX_LINE ? `${from ? "…" : ""}${line.slice(from, from + MAX_LINE)}…` : line);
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
// How much of a job's last output line its row in the chat shows
const MAX_LAST = 80;
// A script can crash in a command that still exits 0, such as one that ends with a pipe
const ERROR_LINE = /^(\w+\.)*\w*(Error|Exception)\b|^Traceback/;
// How long a stopped job waits for others that Pi stops along with it, to share a row
const STOPS_WITHIN_MS = 500;
// How often that wait looks again, short enough to notice a finishing job straight away
const SETTLE_POLL_MS = 250;

/** What a background-job message carries for the chat: earlier holds exits from the same request that it shows too. */
interface Report {
	headline: string;
	last: string;
	error: boolean;
	name?: string;
	/** Stopped on purpose, so no failure. */
	stopped?: boolean;
	earlier?: Report[];
}

interface Job {
	id: string;
	command: string;
	// A few words the model gave the job, such as "train seed 2", shown in place of the command
	name?: string;
	log: string;
	started: number;
	controller: AbortController;
	status: "running" | "exited" | "killed" | "failed";
	exitCode?: number | null;
	ended?: number;
	lastLine?: string;
	lastOutput?: number;
	// Each counter in its output, such as "fetched 200/2000" or "45%", by its label: the share done at the first and latest
	// reading since it last went back, and how often it went back
	paces: Map<string, Pace>;
	// The request (user prompt or wake-up) that started the job; jobs from the same one are reported together
	group: number;
	// Started with wake_on, so it may run indefinitely and doesn't hold back the others
	watched: boolean;
	// Run by Pi's own bash, in this process, so it can carry on through a /reload; one run through another extension's
	// bash, such as a sandbox's, stops with that extension
	local: boolean;
	// Ended, with its report waiting for the log to close
	reporting?: boolean;
	// The copy of the extension the job reports to, which /reload replaces
	host: Host;
	// The entry in the session it was started at, which tells whether the user is still on its branch
	entry: string | null;
	// What it has to tell once the user is back on its branch, and only set while they're on another one
	held?: ((host: Host) => void)[];
}

/** What a job calls on the extension that runs it, swapped for the new copy's on /reload. */
interface Host {
	wake(content: string, details: Report): void;
	report(job: Job, content: string, details: Report): void;
	changed(): void;
}

// /reload loads a new copy of the extension; the old one leaves its jobs here, and the new one takes them over. The
// version guards against a copy that keeps jobs differently: it stops them instead, as before this existed
const HANDOVER = Symbol.for("pi-background.handover");
const HANDOVER_VERSION = 1;
interface Handover {
	version: number;
	jobs: Job[];
	unshown: [number, Report[]][];
	// What the jobs called while no copy was loaded, for the new one to do
	queued: ((host: Host) => void)[];
	// Stops the jobs, for when no copy takes them over, such as when the extension was removed
	abandon: () => void;
	// Called by the copy that takes them over, so nothing stops them any more
	release: () => void;
}
// Long enough for Pi to load every extension again
const HANDOVER_WAIT_MS = 60_000;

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
			// Unless that line is all there is
			if (text.slice(nl + 1).trim()) text = text.slice(nl + 1);
		}
		// A progress bar redrawn on one line gets long too, and only its latest state matters
		return text.trimEnd().split("\n").slice(-lines).map((line) => (line.length > MAX_LINE ? cut(cleanLine(line)) : line)).join("\n") || "(no output)";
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

/** How a job ended, or that it hasn't, in a word for /bg. */
function ending(job: Job): string {
	return job.status === "running" ? "running" : job.status === "killed" ? "stopped" : job.status === "exited" && job.exitCode === 0 ? "done" : "failed";
}

function dot(theme: any, job: Job): string {
	return theme.fg({ running: "accent", stopped: "muted", done: "success", failed: "error" }[ending(job)]!, "●");
}

/** A frame around lines, with the first of the heads (what's on the left and right of its top line) that fits. */
function card(theme: any, width: number, heads: string[][], lines: string[], foot: string): string[] {
	const frame = (text: string) => theme.fg("border", text);
	const inner = Math.max(0, width - 4);
	const [head, keys] = heads.find((sides) => visibleWidth(sides.join("")) < inner) ?? ["", ""];
	const row = (line: string) => {
		const text = truncateToWidth(line, inner, "…");
		return frame("│ ") + text + " ".repeat(Math.max(0, inner - visibleWidth(text))) + frame(" │");
	};
	return [
		frame("╭─") + head + frame("─".repeat(Math.max(1, inner - visibleWidth(head) - visibleWidth(keys)))) + keys + frame("─╮"),
		...lines.map(row),
		frame(`╰${"─".repeat(Math.max(0, width - 3 - foot.length))}`) + theme.fg("dim", foot) + frame("─╯"),
	].map((line) => truncateToWidth(line, width));
}

function summary(job: Job): string {
	const eta = timeLeft([job]);
	return `${job.id} [${state(job)}, ${elapsed(job)}${eta ? `, ${eta} at its pace so far` : ""}] ${job.command}\n  log: ${job.log}`;
}

// Readings of one counter since it last went back, oldest first, and how often it went back
type Pace = { readings: { at: number; done: number }[]; resets: number };

/** A counter in a line, such as "epoch 2/4 step 100/400" (read outer to inner) or "45%": its label, the words before it, and the share done. */
function counterOf(line: string): { label: string; done: number } | undefined {
	// Only from the start of a number, since trying every digit of a very long one takes seconds
	const pairs = [...line.matchAll(/(?<!\d)(\d+)\s*\/\s*(\d+)/g)].filter((m) => Number(m[2]) > 1 && Number(m[1]) <= Number(m[2]));
	const percent = line.match(/(?<!\d)(\d+(?:\.\d+)?)\s?%/);
	const at = pairs.length ? pairs[0].index : percent && Number(percent[1]) <= 100 ? percent.index : undefined;
	if (at === undefined) return undefined;
	// Only the words, since a progress bar's blocks and timings before the count change with every update
	const label = `${line.slice(0, at).replace(/[^a-z]+/gi, " ").trim().toLowerCase()}#${pairs.length}`;
	// The innermost count is read as halfway through that item, since a script may print "epoch 2/4" as epoch 2 starts or
	// once it's done, which for a short count is a large difference
	const done = pairs.length ? pairs.reduceRight((inner, m, i) => (i === pairs.length - 1 ? (Number(m[1]) - 0.5) / Number(m[2]) : (Number(m[1]) - 1 + inner) / Number(m[2])), 0) : Number(percent![1]) / 100;
	return { label, done };
}

// A counter that went back more than this often is a loop that repeats, such as retries or a batch count per epoch, not the job's progress
const MAX_RESETS = 2;

// A pace is only trusted once this much of the work and this much time went by between readings
const MIN_PROGRESS = 0.02;
const MIN_PACE_MS = 20_000;
const MAX_READINGS = 400;
const OVERRUN_MS = 30_000;

/** The milliseconds a counter has left at its pace over the later half of its readings, which follows a job that slows down
 * or speeds up, once that half spans enough time and work. */
function paceLeft(pace: Pace): number | undefined {
	const latest = pace.readings.at(-1)!;
	const middle = latest.at - (latest.at - pace.readings[0].at) / 2;
	const from = [...pace.readings].reverse().find((reading) => reading.at <= middle) ?? pace.readings[0];
	// A finished counter has nothing left, so a later stage's counter is what counts
	if (latest.done >= 1 || latest.done - from.done < MIN_PROGRESS || latest.at - from.at < MIN_PACE_MS) return undefined;
	const ms = ((1 - latest.done) * (latest.at - from.at)) / (latest.done - from.done) - (Date.now() - latest.at);
	// Running well past its estimate means the estimate was wrong, such as a stage that ended with more to come, so there's none
	return ms < -OVERRUN_MS ? undefined : Math.max(0, ms);
}

/** The milliseconds a running job has left: the longest any of its counters has left, since a counter for an inner loop,
 * such as batches in an epoch, only knows how long its own loop has left. */
function remaining(job: Job): number | undefined {
	if (job.status !== "running") return undefined;
	const times = [...job.paces.values()].filter((pace) => pace.resets < MAX_RESETS).map(paceLeft).filter((ms) => ms !== undefined);
	return times.length ? Math.max(...times) : undefined;
}

/** The share of a running job that's done, by its outer counter, which is the least done of them; undefined without a counter. */
function doneShare(job: Job): number | undefined {
	const done = [...job.paces.values()].filter((pace) => pace.resets < MAX_RESETS).map((pace) => pace.readings.at(-1)!.done);
	return done.length ? Math.min(...done) : undefined;
}

/** The longest time any of the jobs has left, as shown to the user, such as "~4m left" or "<1m left". */
function timeLeft(jobs: Job[]): string | undefined {
	const times = jobs.map(remaining).filter((ms) => ms !== undefined);
	if (!times.length) return undefined;
	const ms = Math.max(...times);
	return ms < 60_000 ? "<1m left" : `~${duration(Math.round(ms / 60_000) * 60_000).replace(/(?<=h)0m$|0s$/, "")} left`;
}

/** An output line as a terminal would last have shown it: without escape codes or control characters, and a progress bar redrawn with \r in its latest state only. */
function cleanLine(line: string): string {
	const shown = stripTerminalSequences(line).split("\r").filter((part) => part.trim()).at(-1) ?? "";
	return shown.replace(/\t/g, "  ").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "").trimEnd();
}

// A text progress bar in any language, by its shape rather than its library: a run of block or line characters, such as
// tqdm's "|████▌     |" or rich's "━━━━╸━━━", or one drawn in brackets with = > # - _, such as "[=====>....]", "<===-->" or
// "[###>---]", or an empty one at 0%. It shows as a row of blocks in the one-line jobs line, and the numbers around it say the same
const PROGRESS_BAR = /[|[⸨<][█▉▊▋▌▍▎▏▓▒░■━╸╺#=>.\-_ ]*[█▉▊▋▌▍▎▏▓▒■━#=>][█▉▊▋▌▍▎▏▓▒░■━╸╺#=>.\-_ ]*[|\]⸩>]|\| {5,}\||[█▉▊▋▌▍▎▏▓▒░■━╸╺─]{3,}|#{10,}/g;

/** A line for the jobs line, without its progress bar. */
function withoutBar(line: string): string {
	return line.replace(PROGRESS_BAR, " ").replace(/ {2,}/g, " ").trim();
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

/** Whether a job's last output line can be its result, unlike a closing bracket, a web page's menu or Node's test timing. */
const saysSomething = (line: string) => /[a-z]{2}/i.test(line) && !/^["'{<]|^ℹ duration_ms|\s{2,}[•|·]\s{2,}/.test(line.trim());

/** How a job is shown: the name the model gave it, or else its command. */
function jobName(job: Job): string {
	return job.name ? (job.name.length > 50 ? `${job.name.slice(0, 49)}…` : job.name) : shownCommand(job.command);
}

/** How a job's report is headed. Pi calls a job without a name by its id. */
const shownAs = (job: Job) => (job.name ? jobName(job) : job.id);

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

	// While Pi is working, the message is steered in before its next step instead of following up after the whole run,
	// which for a long run left results hours late and woke Pi once per stale message when the run ended.
	// triggerWakes counts those that ask for a turn, so a non-interactive run knows one is queued for it
	let triggerWakes = 0;
	const wake = (content: string, details: Report, triggerTurn = true, display = true) => {
		if (triggerTurn) triggerWakes++;
		return pi.sendMessage({ customType: "background-job", content, display, details }, { triggerTurn, deliverAs: "steer" });
	};

	// Jobs started for the same request usually belong together, like several benchmarks to compare, whether Pi starts them
	// in one reply or one per reply. While some of them
	// still run, a successful one's result is added to the conversation without waking Pi, so it answers once at the
	// end instead of after each job. A job that runs on too long doesn't hold the others back for more than GROUP_HOLD_MS.
	let request = 0;
	pi.on("agent_start", async () => {
		request++;
	});
	const holds = new Map<number, NodeJS.Timeout>();
	// Jobs that exited 0 while others from their request still ran: Pi gets each result, but the chat shows them all
	// on one row, with the next report from that request that it shows
	const unshown = new Map<number, Report[]>();
	const withUnshown = (group: number, details: Report): Report => {
		const earlier = unshown.get(group);
		unshown.delete(group);
		return earlier ? { ...details, earlier } : details;
	};
	const runningInGroup = (group: number) => [...jobs.values()].filter((other) => other.group === group && other.status === "running" && !other.watched);
	const hold = (group: number) => {
		if (holds.has(group)) return;
		holds.set(group, setTimeout(() => {
			holds.delete(group);
			const still = runningInGroup(group);
			if (still.length === 0) return;
			still[0].host.wake(`Background jobs from the same request are still running after ${GROUP_HOLD_MS / 60_000} minutes: ${still.map((other) => other.id).join(", ")}. The results of the ones that finished are above; you'll get a message when each of these finishes.`, withUnshown(group, {
				headline: `${still.map((other) => other.id).join(", ")} still running`,
				last: "",
				error: false,
			}));
		}, GROUP_HOLD_MS));
	};
	// Jobs that Pi stops one after another share a row, drawn with the last of them
	const stops: { content: string; details: Report }[] = [];
	let stopTimer: NodeJS.Timeout | undefined;
	let isTui = false;
	const reportStops = () => {
		const all = stops.splice(0);
		const last = all.pop()!;
		for (const { content, details } of all) wake(content, details, false, false);
		const earlier = [...all, last].flatMap(({ details: { earlier = [], ...own } }) => [...earlier, own]).slice(0, -1);
		wake(last.content, { ...last.details, ...(earlier.length && { earlier }) }, false);
	};
	pi.on("session_shutdown", async () => {
		clearTimeout(stopTimer);
		if (stops.length) reportStops();
	});
	const report = (job: Job, content: string, details: Report) => {
		const others = job.watched ? [] : runningInGroup(job.group);
		if (others.length === 0 || details.error || job.status === "killed") details = withUnshown(job.group, details);
		// Only Pi stops jobs, with bg_kill, so it already knows; the message is added without waking it again
		if (job.status === "killed") {
			if (others.length === 0) {
				clearTimeout(holds.get(job.group));
				holds.delete(job.group);
			}
			stops.push({ content, details });
			clearTimeout(stopTimer);
			// Only the chat has rows; elsewhere the run may end before the timer does
			if (isTui) stopTimer = setTimeout(reportStops, STOPS_WITHIN_MS);
			else reportStops();
			return;
		}
		// A failure wakes Pi straight away, so it can react before the rest of the group finishes
		if (others.length === 0 || details.error) {
			clearTimeout(holds.get(job.group));
			holds.delete(job.group);
			return wake(content, details);
		}
		unshown.set(job.group, [...(unshown.get(job.group) ?? []), details]);
		wake(`${content}\n(Still running from the same request: ${others.map((other) => other.id).join(", ")}; you'll be woken when they finish.)`, details, false, false);
		hold(job.group);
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
			job.host.wake(`Background job ${job.id} output matched /${pattern.source}/ (still running):\n${pending.slice(-TAIL_LINES).join("\n")}${capped}`, {
				headline: "matched",
				name: shownAs(job),
				last: pending[pending.length - 1] ?? "",
				error: false,
			});
			pending = [];
		};
		return (data: Buffer) => {
			if (wakes >= MAX_WAKES) return;
			const lines = (partial + data.toString("utf8")).split(/\r?\n|\r/);
			partial = lines.pop() ?? "";
			const hits = lines.filter((line) => pattern.test(line)).map((line) => cut(line, Math.max(0, line.search(pattern) - 100)));
			if (hits.length === 0) return;
			pending.push(...hits);
			timer ??= setTimeout(flush, WAKE_DEBOUNCE_MS);
		};
	};

	const running = () => [...jobs.values()].filter((job) => job.status === "running");
	// The job that's open, or "all" with the list open
	let viewing: Job | "all" | undefined;
	// The jobs line leaves out what an open card already shows
	const lined = () => (viewing === "all" ? [] : running().filter((job) => job !== viewing));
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
	// With Pi's own "terminal": { "showTerminalProgress": true }, Pi shows a spinner on the terminal tab while it works. While
	// it waits for you, the tab shows how far jobs with a counter have got instead, by the least done one
	let tabProgress = () => {};
	let ticker: NodeJS.Timeout | undefined;
	const showJobs = () => {
		if (running().length > 0)
			ticker ??= setInterval(() => {
				redrawJobs();
				tabProgress();
			}, 1000);
		else {
			clearInterval(ticker);
			ticker = undefined;
		}
		redrawJobs();
		tabProgress();
	};
	const host: Host = {
		wake: (content, details) => void wake(content, details),
		report: (job, content, details) => {
			// A kill from session shutdown has no session left to notify
			if (job.status === "killed" && !jobs.has(job.id)) return;
			report(job, content, details);
		},
		changed: showJobs,
	};
	// On another branch than the one that started it, a job keeps what it has to tell
	const away = (job: Job, notify: (text: string) => void = () => {}, changed = () => {}): Host => ({
		// By the time the user is back, a job that ended only needs its report
		wake: (content, details) => job.held?.push((next) => job.status === "running" && next.wake(content, details)),
		report: (_job, content, details) => {
			job.held?.push((next) => next.report(job, content, details));
			if (job.status !== "killed") notify(`${shownAs(job)} ${details.error ? "failed" : "finished"}. Pi gets its result once you're back on the branch that started it`);
		},
		changed,
	});
	let leaf = (): string | null => null;
	let placing: NodeJS.Timeout | undefined;
	/** Connects each job to Pi or holds its messages, by whether the branch that started it is open. */
	const place = (ctx: ExtensionContext) => {
		const branch = new Set(ctx.sessionManager.getBranch().map((entry) => entry.id));
		for (const job of jobs.values()) {
			if (job.entry && !branch.has(job.entry)) {
				job.held ??= [];
				job.host = away(job, (text) => ctx.ui.notify(text, "info"), showJobs);
				continue;
			}
			const held = job.held ?? [];
			job.held = undefined;
			job.host = host;
			for (const call of held) call(host);
		}
	};
	// Pi draws the chat again after this event, which a run that starts before then would be missing from
	pi.on("session_tree", async (_event, ctx) => {
		clearTimeout(placing);
		placing = setTimeout(() => place(ctx), 0);
	});
	// Running bash commands that the move shortcut can push to the background now, by tool call id, once they have run for
	// HINT_AFTER_MS. Shared so pi-polish can show the hint under the command's row instead of in the jobs line.
	const hinted = new Map<string, () => void>();
	(globalThis as any)[Symbol.for("pi-background.movable")] = hinted;
	(globalThis as any)[Symbol.for("pi-background.running")] = () => running().filter((job) => !job.held).length;
	(globalThis as any)[Symbol.for("pi-background.moveKey")] = moveKey;
	// Whether the jobs line shows, so the agents' line above it leaves the empty line to this one
	(globalThis as any)[Symbol.for("pi-background.shown")] = () => jobsLine() !== "off" && lined().length > 0;
	let stopMoveKey = () => {};
	// Whether several jobs show a row each, kept outside the line so it stays when the line is set again
	let jobsOpen = false;
	const jobsWidget = (theme: any, ctx: ExtensionContext) => {
		// Maps each rendered row index to a job id, or "" for the "N jobs" line, which folds and unfolds the list
		let rowTargets: string[] = [];
		return {
			invalidate() {},
			handleMouse(event: TuiMouseEvent) {
				if (event.type !== "click" || event.button !== "left" || viewerOpen) return undefined;
				const target = rowTargets[event.y];
				if (target === undefined) return undefined;
				if (target) void showJob(target, ctx);
				else jobsOpen = !jobsOpen;
				return { handled: true };
			},
			render(width: number) {
				if (jobsLine() === "off") {
					rowTargets = [];
					return [];
				}
				const live = lined();
				const silentFor = (job: Job) => Date.now() - (job.lastOutput ?? job.started);
				// The time stays at the right edge when the rest has to be cut
				const spread = (left: string, right: string) => {
					const cut = truncateToWidth(left, Math.max(0, width - visibleWidth(right) - 2), theme.fg("dim", "…"));
					return truncateToWidth(cut + " ".repeat(Math.max(1, width - visibleWidth(cut) - visibleWidth(right))) + right, width);
				};
				// ▸ on every line that a click opens
				const row = (job: Job, indent = "") => {
					const silent = silentFor(job);
					const detail = silent >= SILENT_AFTER_MS ? ` · no output for ${duration(silent)}` : jobsLine() === "full" && job.lastLine ? ` · ${job.lastLine}` : "";
					const eta = timeLeft([job]);
					return spread(`${indent}${theme.fg("muted", "▸ ")}${theme.fg("toolTitle", jobName(job))}${theme.fg("muted", `  ${job.id}${detail}`)}`, theme.fg("dim", elapsed(job) + (eta ? ` · ${eta}` : "")));
				};
				let lines: string[];
				if (live.length === 1) {
					rowTargets = [live[0].id];
					lines = [row(live[0])];
				} else if (live.length > 1) {
					// Several jobs share one line with the count, the time left and their names, or a warning when
					// some have gone quiet, since they may be stuck. A click on it unfolds a row per job, and another folds them
					const silent = live.filter((job) => silentFor(job) >= SILENT_AFTER_MS);
					const left = timeLeft(live);
					const detail = silent.length > 1 ? theme.fg("warning", `  ${silent.length} silent for ${SILENT_AFTER_MS / 60_000}m+`) : silent.length ? theme.fg("warning", `  ${jobName(silent[0])}: no output for ${duration(silentFor(silent[0]))}`) : !jobsOpen ? theme.fg("dim", `  ${live.map(shownAs).join(", ")}`) : "";
					const head = theme.fg("muted", jobsOpen ? "▾ " : "▸ ") + theme.fg("toolTitle", `${live.length} jobs`) + detail;
					rowTargets = ["", ...(jobsOpen ? live.map((job) => job.id) : [])];
					lines = [spread(head, theme.fg("dim", left ?? "")), ...(jobsOpen ? live.map((job) => row(job, "  ")) : [])];
				} else {
					rowTargets = [];
					lines = [];
				}
				const key = moveKey();
				if (key && hinted.size > 0 && !(globalThis as any)[Symbol.for("pi-polish.showsMoveHint")]) lines.push(theme.fg("muted", `  ${key} to run in background`));
				// An empty line below the last of the agents, jobs and goal, apart from the task list or the input
				return lines.length && !(ctx.ui as any)[Symbol.for("pi-extensions.widgets")]?.has("goal") ? [...lines, ""] : lines;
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
			...(text ? wrapTextWithAnsi(text, Math.max(10, width - 4)) : []).map((line, i) => theme.fg("dim", `${i === 0 ? "  └ " : "    "}${line}`)),
		],
	});
	pi.registerMessageRenderer("background-job", (message, { expanded }, theme) => {
		const d = (message.details ?? {}) as Partial<Report>;
		let isOpen = expanded;
		// Collapsed, a report is a row like pi-custom-agents' ones: the job's name and how it went. It ends with the last line
		// of output, often the result, which a failure keeps under its red row. A click or ctrl+o shows the whole report
		const one = (r: Partial<Report>, text?: string) => {
			// Reports from before 2027 start with the job's id
			const last = (r.last ?? "").trim().replace(/\s+/g, " ");
			const how = (r.headline ?? "")
				.replace(/^bg\d+ (exited 0 · )?/, (_, done) => (done ? "finished in " : ""))
				.replace(/^finished in (.*)/, (done, time) => (ERROR_LINE.test(last) ? `ended after ${time} (exit 0)` : done));
			const name = r.name ?? /^bg\d+/.exec(r.headline ?? "")?.[0];
			const title = `${r.error ? theme.fg("error", "● ") : "  "}${name ? `${theme.fg("toolTitle", name)}  ` : ""}${theme.fg("dim", how)}`;
			if (text !== undefined || r.error) return branch(theme, text ?? r.last ?? "", title);
			const result = saysSomething(r.last ?? "") ? theme.fg("dim", " · ") + theme.fg(ERROR_LINE.test(last) ? "error" : "muted", truncateToWidth(last, MAX_LAST, "…")) : "";
			return { invalidate() {}, render: (width: number) => [truncateToWidth(title + result, width, theme.fg("dim", "…"))] };
		};
		const all = [...(d.earlier ?? []), d];
		// Collapsed, jobs that were stopped together share a row ("2 background jobs stopped · server, watcher")
		const stopped = all.filter((r) => r.stopped);
		const rows = () => all.flatMap((r): Component[] => {
			if (isOpen || !r.stopped || stopped.length < 2) return [one(r, r === d && isOpen ? String(message.content) : undefined)];
			if (r !== stopped.at(-1)) return [];
			return [{ invalidate() {}, render: (w) => [truncateToWidth(`  ${theme.fg("dim", `${stopped.length} background jobs stopped · ${stopped.map((r) => r.name ?? r.headline).join(", ")}`)}`, w)] }];
		});
		return {
			invalidate() {},
			render: (width: number) => rows().flatMap((r) => r.render(width)),
			handleMouse(event: TuiMouseEvent) {
				if (event.type !== "click" || event.button !== "left") return undefined;
				isOpen = !isOpen;
				return { handled: true };
			},
		};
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

	// bg_run calls in a row share a row ("Started 3 jobs · bg1 train · bg2 eval"), also when Pi makes one per reply;
	// text, another tool call or a new request ends the row. ctrl+o shows each
	const startRuns = new Map<string, { id: string; args: any }[]>();
	const startedAs = new Map<string, string>();
	const failedStarts = new Set<string>();
	const redraw = new Map<string, () => void>();
	let run: { id: string; args: any }[] = [];
	const groupStarts = (content: any[]) => {
		for (const part of content ?? []) {
			if (part.type === "text" && part.text.trim()) run = [];
			if (part.type !== "toolCall") continue;
			if (part.name !== "bg_run") run = [];
			else startRuns.set(part.id, run).get(part.id)!.push({ id: part.id, args: part.arguments });
		}
	};
	const startRun = (id: string) => {
		const run = startRuns.get(id);
		return run && run.length > 1 && !run.some((m) => failedStarts.has(m.id)) ? run : undefined;
	};
	const redrawRun = (id: string) => {
		for (const m of startRuns.get(id) ?? []) redraw.get(m.id)?.();
	};
	pi.on("message_end", async (event) => {
		const msg = event.message as any;
		if (msg.role === "toolResult") return;
		if (msg.role !== "assistant") {
			run = [];
			return;
		}
		groupStarts(msg.content);
		// The whole row redraws, since its first call may have come in an earlier reply
		for (const part of msg.content ?? []) if (part.type === "toolCall" && part.name === "bg_run") redrawRun(part.id);
	});
	pi.on("tool_execution_end", async (event) => {
		if (event.toolName !== "bg_run") return;
		if (event.isError) failedStarts.add(event.toolCallId);
		redrawRun(event.toolCallId);
	});
	const none: Component = { invalidate() {}, render: () => [] };

	// A bash command that moves to the background brings its start time and the output it printed before.
	const startJob = (
		command: string,
		pattern: RegExp | undefined,
		controller: AbortController,
		run: (onData: (d: Buffer) => void) => Promise<{ exitCode: number | null }>,
		local: boolean,
		earlier?: { started: number; output: Buffer; lastOutput?: number },
	) => {
		const id = `bg${next++}`;
		const dir = join(tmpdir(), "pi-bg");
		mkdirSync(dir, { recursive: true });
		// Several sessions can run in one process, and each one numbers its jobs from bg1.
		const log = join(dir, `${process.pid}-${id}-${randomUUID().slice(0, 8)}.log`);
		const out = createWriteStream(log);
		const job: Job = { id, command, log, started: earlier?.started ?? Date.now(), controller, status: "running", group: request, watched: Boolean(pattern), paces: new Map(), local, host, entry: leaf() };
		jobs.set(id, job);

		const watch = pattern ? watcher(job, pattern) : undefined;
		// A job that hangs without output would otherwise go unnoticed until the user looks, and pi-goal-loop waits for it.
		// Pi is woken once per quiet spell; output starts the count again
		const silence = setTimeout(() => {
			const quiet = `${SILENT_AFTER_MS / 60_000} minutes`;
			job.host.wake(`Background job ${id} is still running but has printed nothing for ${quiet}. Check whether it's stuck, with bg_status or its CPU use in ps: if it is, stop it with bg_kill and fix the cause; if it's working, carry on, and you'll be woken when it exits.`, {
				headline: `silent for ${quiet}`,
				name: shownAs(job),
				last: "",
				error: false,
			});
		}, SILENT_AFTER_MS);
		const onData = (d: Buffer) => {
			silence.refresh();
			out.write(d);
			watch?.(d);
			job.lastOutput = Date.now();
			const shown = d.toString("utf8").split("\n").map(cleanLine).filter((line) => line.trim());
			const last = shown.length ? withoutBar(shown.at(-1)!) : "";
			if (last) job.lastLine = last;
			for (const counter of shown.map(counterOf)) {
				if (!counter) continue;
				const pace = job.paces.get(counter.label);
				const reading = { at: Date.now(), done: counter.done };
				// A counter that goes back starts over, such as the same step run again, so its pace does too
				if (pace && counter.done >= pace.readings.at(-1)!.done) {
					pace.readings.push(reading);
					// A job that prints thousands of updates keeps every other one, which leaves the pace the same
					if (pace.readings.length > MAX_READINGS) pace.readings = pace.readings.filter((_, i) => i % 2 === 0 || i === pace.readings.length - 1);
				}
				else job.paces.set(counter.label, { readings: [reading], resets: pace ? pace.resets + 1 : 0 });
			}
		};
		if (earlier?.output.length) {
			onData(earlier.output);
			job.lastOutput = earlier.lastOutput;
		}

		run(onData)
			.then(({ exitCode }) => {
				job.status = "exited";
				job.exitCode = exitCode;
			})
			.catch((err: Error) => {
				job.status = controller.signal.aborted ? "killed" : "failed";
				out.write(`\n[bg] ${err.message}\n`);
			})
			.finally(() => {
				clearTimeout(silence);
				job.ended = Date.now();
				job.reporting = true;
				job.host.changed();
				const isKilled = job.status === "killed";
				out.end(() => {
					job.reporting = false;
					job.host.report(job, `Background job finished: ${summary(job)}\nLast lines:\n${tail(log, TAIL_LINES)}`, {
						headline: `${isKilled ? "stopped after" : job.status === "exited" && job.exitCode === 0 ? "finished in" : "failed after"} ${elapsed(job)}${job.status === "exited" && job.exitCode ? ` (exit ${job.exitCode})` : ""}`,
						last: isKilled ? "" : tail(log, 1),
						error: !isKilled && (job.status !== "exited" || job.exitCode !== 0),
						name: shownAs(job),
						stopped: isKilled || undefined,
					});
				});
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
			const running = local.exec(command, cwd, { onData: (d) => sink(d), signal: controller.signal, env });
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
					const output = earlier;
					const job = startJob(command, undefined, controller, (onData) => {
						sink = onData;
						return running;
					}, true, { started, output, lastOutput });
					reject(new MovedToBackground(job, output.toString("utf8")));
				};
				timer = setTimeout(move, after * 1000);
				hint = setTimeout(() => {
					if (!moveKey()) return;
					hinted.set(toolCallId, move);
					redrawJobs();
				}, HINT_AFTER_MS);
				running.then(resolve, reject).finally(settle);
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
			redraw.set(context.toolCallId, context.invalidate);
			const command = String(args?.command ?? "");
			// Collapsed, without leading settings such as PYTHONPATH=/some/src, like the jobs line; ctrl+o shows them
			const short = (a: any) => shortCommand(String(a?.command ?? ""), a?.cwd ?? process.cwd()).replace(/^(\w+=("[^"]*"|'[^']*'|\S*)\s+)+/, "");
			const run = context.expanded ? undefined : startRun(context.toolCallId);
			if (!run) return row(theme, `Background $ ${short(args)}`, context, `Background $ ${command.trim()}`);
			if (run[0].id !== context.toolCallId) return none;
			const started = run.every((m) => startedAs.has(m.id));
			const names = run.map((m) => `${startedAs.get(m.id) ?? ""} ${String(m.args?.name ?? "").trim() || short(m.args)}`.trim());
			const text = `${started ? "Started" : "Starting"} ${run.length} jobs · ${names.join(" · ")}`;
			return { invalidate() {}, render: (width: number) => [`  ${theme.fg("dim", truncateToWidth(text, Math.max(10, width - 2)))}`] };
		},
		renderResult: (result, { expanded }, theme, context) => (!expanded && startRun(context.toolCallId) ? none : note(theme, result, expanded)),
		parameters: Type.Object({
			command: Type.String({ description: "Shell command to run" }),
			name: Type.Optional(Type.String({ description: "A few words naming the job for the user, shown in place of the command, e.g. 'train seed 2' or 'unit tests'" })),
			cwd: Type.Optional(Type.String({ description: "Working directory (defaults to the session cwd)" })),
			wake_on: Type.Optional(
				Type.String({
					description: `Regex; also wake you while the job runs whenever an output line matches, e.g. 'listening on|ready'. Matches within a second are batched; at most ${MAX_WAKES} wake-ups per job.`,
				}),
			),
		}),
		async execute(toolCallId, params, _signal, _onUpdate, ctx) {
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
			const { id, log } = startJob(params.command, pattern, controller, (onData) =>
				foreignBash
					? throughBash(ctx, params.cwd ? `cd '${params.cwd.replace(/'/g, `'\\''`)}' || exit 1; ${command}` : command, controller.signal, onData)
					: ops.exec(shellCommandPrefix ? `${shellCommandPrefix}\n${command}` : command, params.cwd ?? ctx.cwd, { onData, signal: controller.signal }),
				!foreignBash,
			);
			if (params.name?.trim()) jobs.get(id)!.name = params.name.trim();
			startedAs.set(toolCallId, id);
			redrawRun(toolCallId);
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

	/** The list of jobs, which gives the one to show. */
	const pickJob = (listed: Job[], last: Job | undefined, ctx: ExtensionContext) =>
		ctx.ui.custom<Job | undefined>((tui, theme, _kb, done) => {
			let at = Math.max(0, last ? listed.indexOf(last) : 0);
			let top = 0;
			let gap: string[] = [];
			let confirmStop = false;
			const page = () => Math.min(listed.length, Math.max(3, Math.floor(tui.terminal.rows / 2)));
			const move = (to: number) => {
				at = Math.max(0, Math.min(listed.length - 1, to));
				tui.requestRender();
			};
			const timer = setInterval(() => tui.requestRender(), 1000);
			return {
				dispose: () => clearInterval(timer),
				invalidate() {},
				handleInput(data: string) {
					const job = listed[at];
					if (data === "x" && job.status === "running") {
						if (confirmStop) job.controller.abort();
						confirmStop = !confirmStop;
						return tui.requestRender();
					}
					if (confirmStop) {
						confirmStop = false;
						return tui.requestRender();
					}
					if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c")) || data === "q") return done(undefined);
					if (matchesKey(data, Key.enter) || matchesKey(data, Key.space) || matchesKey(data, Key.right)) return done(job);
					if (matchesKey(data, Key.up)) return move(at - 1);
					if (matchesKey(data, Key.down)) return move(at + 1);
				},
				handleMouse(event: TuiMouseEvent) {
					confirmStop = false;
					if (event.type === "wheel" && event.wheelDelta) move(at + Math.sign(event.wheelDelta));
					else if (event.type !== "click" || event.button !== "left") return undefined;
					else if (event.y === 0) done(undefined);
					else {
						const row = event.y - 1 - gap.length;
						if (row < 0 || row >= page()) return undefined;
						done(listed[top + row]);
					}
					return { handled: true };
				},
				render(width: number) {
					if (listed[at].status !== "running") confirmStop = false;
					gap = tui.terminal.rows < 24 ? [] : [""];
					const rows = page();
					top = Math.max(at - rows + 1, Math.min(top, at));
					const inner = width - 4;
					const cut = (text: string, to: number) => stripTerminalSequences(truncateToWidth(text, Math.max(0, to), "…"));
					const pad = (text: string, to: number) => text + " ".repeat(Math.max(0, to - visibleWidth(text)));
					const names = Math.min(Math.max(...listed.map((job) => visibleWidth(jobName(job)))), Math.max(8, Math.floor(inner * 0.4)));
					const ids = Math.max(...listed.map((job) => job.id.length));
					const states = Math.max(...listed.map((job) => ending(job).length));
					const lines = listed.slice(top, top + rows).map((job, i) => {
						const selected = top + i === at;
						const name = pad(cut(jobName(job), names), names);
						const start = `${selected ? theme.fg("accent", "▸ ") : "  "}${dot(theme, job)} ${selected ? theme.bold(theme.fg("accent", name)) : theme.fg("toolTitle", name)}  ${theme.fg("dim", job.id.padEnd(ids))}  ${theme.fg(ending(job) === "failed" ? "error" : "muted", ending(job).padEnd(states))}`;
						const eta = inner > 70 ? timeLeft([job]) : undefined;
						const end = `${eta ? theme.fg("dim", `${eta}  `) : ""}${theme.fg("muted", elapsed(job))}`;
						const room = inner - visibleWidth(start) - visibleWidth(end) - 4;
						const line = pad(room > 12 && job.lastLine ? `${start}  ${theme.fg("muted", cut(job.lastLine, room))}` : start, inner - visibleWidth(end)) + end;
						return selected ? theme.bg("selectedBg", line) : line;
					});
					const count = running().length;
					const name = ` ${theme.bold(theme.fg("toolTitle", "Background jobs"))} `;
					const total = count ? theme.fg("muted", ` ${count} running `) : "";
					const keys = `enter open${listed[at].status === "running" ? " · x stop" : ""}`;
					const heads = confirmStop
						? [[name, theme.fg("warning", ` press x again to stop ${listed[at].id} `)], ["", theme.fg("warning", ` x again to stop ${listed[at].id} `)]]
						: [[name + total, theme.fg("dim", ` ↑↓ move · ${keys} · esc close `)], [name + total, theme.fg("dim", ` ${keys} · esc close `)], [name + total, theme.fg("dim", ` ${keys} `)], [name, theme.fg("dim", ` ${keys} `)], [name, ""]];
					return card(theme, width, heads, [...gap, ...lines, ...gap], rows < listed.length ? ` ${top + 1}–${top + rows} of ${listed.length} ` : "");
				},
			};
		});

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
		let last: Job | undefined;
		viewerOpen = true;
		try {
			while (true) {
				if (!job) {
					const all = [...jobs.values()].reverse();
					// Running jobs first, then the latest finished ones
					const listed = [...all.filter((other) => other.status === "running"), ...all.filter((other) => other.status !== "running").slice(0, MAX_LISTED_FINISHED)];
					viewing = "all";
					redrawJobs();
					job = await pickJob(listed, last, ctx);
					if (!job) return;
				}
				last = job;
				const shown = job;
				viewing = shown;
				redrawJobs();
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
						// Clicking its top line closes it again, like a click opened it from the jobs line
						handleMouse: (event: TuiMouseEvent) => {
							if (event.type === "wheel" && event.wheelDelta) {
								scroll(event.wheelDelta);
								return { handled: true };
							}
							if (event.type !== "click" || event.button !== "left" || event.y !== 0) return undefined;
							done("close");
							return { handled: true };
						},
						render(width: number) {
							if (confirmKill && shown.status !== "running") confirmKill = false;
							const lines = readLines();
							const page = pageHeight();
							const maxTop = Math.max(0, lines.length - page);
							const top = scrollTop === null ? maxTop : Math.min(scrollTop, maxTop);
							const slice = lines.slice(top, top + page);
							const output = slice.length === 0 ? [theme.fg("dim", theme.italic("no output yet"))] : slice.map(cleanLine);
							const title = (name: string) => ` ${dot(theme, shown)} ${theme.bold(theme.fg("toolTitle", name))} ${theme.fg("dim", ` ${shown.id} `)}`;
							const how = ending(shown);
							const status = (...more: (string | undefined)[]) => theme.fg("muted", ` ${[how === "failed" && shown.exitCode ? `failed · exit ${shown.exitCode}` : how, ...more].filter(Boolean).join(" · ")} `);
							const name = title(jobName(shown));
							const short = title(truncateToWidth(jobName(shown), 16, "…"));
							const keys = [how === "running" && "x stop", jobs.size > 1 && "← jobs"].filter(Boolean).join(" · ");
							const hint = (...parts: string[]) => theme.fg("dim", ` ${parts.filter(Boolean).join(" · ")} `);
							const scrolls = maxTop > 0 ? "↑↓ scroll" : "";
							const confirm = theme.fg("warning", ` press x again to stop ${shown.id} `);
							const heads = confirmKill
								? [[name, confirm], [short, confirm], ["", confirm]]
								: [
										[name + status(elapsed(shown), timeLeft([shown])), hint(scrolls, keys, "esc close")],
										[name + status(elapsed(shown)), hint(keys, "esc close")],
										[short + status(elapsed(shown)), hint(keys, "esc close")],
										[short + status(), hint(keys, "esc")],
										[short, hint(keys, "esc")],
										[short, ""],
									];
							const gap = tui.terminal.rows < 24 ? [] : [""];
							const command = theme.fg("muted", truncateToWidth(`$ ${shown.command.trim().replace(/\s*\n\s*/g, " ")}`, Math.max(1, width - 4), "…"));
							return card(theme, width, heads, [...gap, command, ...gap, ...output, ...gap], maxTop > 0 ? ` ${top + 1}–${top + slice.length} of ${lines.length} ` : "");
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
				return matching.length ? matching.map((job) => ({ value: `kill ${job.id}`, label: `kill ${job.id}`, description: jobName(job) })) : null;
			}
			const matching = [...jobs.values()].filter((job) => job.id.startsWith(lower.trim()));
			const items = matching.map((job) => ({ value: job.id, label: job.id, description: `${jobName(job)} · ${state(job)}` }));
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
		isTui = ctx.mode === "tui";
		leaf = () => ctx.sessionManager.getLeafId();
		if (isTui) {
			setWidgetInOrder(ctx.ui, "background-jobs", (tui, theme) => {
				redrawJobs = () => tui.requestRender();
				return jobsWidget(theme, ctx);
			});
			let shown = false;
			tabProgress = () => {
				const done = running().map(doneShare).filter((share) => share !== undefined);
				const on = (pi.getSettings() as { terminal?: { showTerminalProgress?: boolean } }).terminal?.showTerminalProgress === true;
				// While Pi works, its spinner owns the tab
				if (!ctx.isIdle()) shown = false;
				else if (on && done.length) {
					process.stdout.write(`\x1b]9;4;1;${Math.floor(Math.min(...done) * 100)}\x07`);
					shown = true;
				} else if (shown) {
					process.stdout.write("\x1b]9;4;0\x07");
					shown = false;
				}
			};
			stopMoveKey();
			stopMoveKey = ctx.ui.onTerminalInput((data) => {
				const key = moveKey();
				if (!key || hinted.size === 0 || !matchesKey(data, key)) return undefined;
				for (const move of [...hinted.values()]) move();
				return { consume: true };
			});
		}
		// After /reload or a resume, carry on after the ids already in the conversation so "bg3" keeps meaning one job
		startRuns.clear();
		run = [];
		startedAs.clear();
		failedStarts.clear();
		for (const entry of ctx.sessionManager.getBranch()) {
			const msg = entry.type === "message" ? (entry.message as any) : undefined;
			if (msg?.role === "assistant") groupStarts(msg.content);
			// A message of any other kind ends the row, as it does live; entries that aren't messages don't
			else if (msg ? msg.role !== "toolResult" : entry.type === "custom_message") run = [];
			if (msg?.role === "toolResult" && msg.toolName === "bg_run") {
				if (msg.isError) failedStarts.add(msg.toolCallId);
				else if (msg.details?.id) startedAs.set(msg.toolCallId, msg.details.id);
			}
			const n = Number(/^bg(\d+)$/.exec(msg?.role === "toolResult" && msg.toolName === "bg_run" ? String(msg.details?.id) : "")?.[1]);
			if (n >= next) next = n + 1;
		}
		takeOver();
		place(ctx);
	});

	// After /reload, the jobs the previous copy left running report here, under the same ids and groups
	const takeOver = () => {
		const handover = (globalThis as any)[HANDOVER] as Handover | undefined;
		if (!handover) return;
		delete (globalThis as any)[HANDOVER];
		if (handover.version !== HANDOVER_VERSION) return handover.abandon();
		handover.release();
		for (const job of handover.jobs) {
			job.host = host;
			jobs.set(job.id, job);
			const n = Number(job.id.slice(2));
			if (n >= next) next = n + 1;
			// New requests after the reload don't join the groups from before it
			if (job.group > request) request = job.group;
		}
		for (const [group, reports] of handover.unshown) {
			unshown.set(group, reports);
			if (runningInGroup(group).length) hold(group);
		}
		for (const call of handover.queued) call(host);
		showJobs();
	};

	// pi -p and --mode json exit as soon as the agent settles, and session_shutdown stops the jobs with it, so wait for
	// them here instead: a queued wake makes Pi continue and read the result. RPC and the TUI wait too when the process
	// that started Pi asked for it with PI_BACKGROUND_SETTLE_WAIT=1, as a host that ends the run on its settle does;
	// otherwise they never wait, someone may be chatting there
	// Jobs started with wake_on, such as a dev server, may never end, so they never hold the exit
	pi.on("agent_before_settle", async (_event, ctx) => {
		if (ctx.mode !== "print" && ctx.mode !== "json" && process.env.PI_BACKGROUND_SETTLE_WAIT !== "1") return;
		const seen = triggerWakes;
		const until = Date.now() + exitWaitMs();
		while ([...jobs.values()].some((job) => (job.status === "running" && !job.watched) || job.reporting) && triggerWakes === seen && Date.now() < until) {
			await new Promise((resolve) => setTimeout(resolve, SETTLE_POLL_MS));
		}
	});

	pi.on("session_shutdown", async (event) => {
		clearInterval(ticker);
		clearTimeout(placing);
		// Its ctx goes stale with the session, and the jobs it aborts below still end after that
		tabProgress = () => {};
		for (const timer of holds.values()) clearTimeout(timer);
		holds.clear();
		// /reload keeps Pi's process, so the jobs it runs itself carry on, and finished ones stay listed. Quitting, or
		// switching to another session, stops them as before
		const kept = event.reason === "reload" ? [...jobs.values()].filter((job) => job.status !== "running" || job.local) : [];
		for (const job of jobs.values()) {
			if (job.status === "running" && !kept.includes(job)) job.controller.abort();
		}
		jobs.clear();
		if (kept.length) handOver(kept, [...unshown]);
	});

	// Until the new copy takes the jobs over, what they call waits for it
	const handOver = (kept: Job[], unshownNow: [number, Report[]][]) => {
		const queued: ((host: Host) => void)[] = [];
		const waiting: Host = {
			wake: (content, details) => queued.push((next) => next.wake(content, details)),
			report: (job, content, details) => queued.push((next) => next.report(job, content, details)),
			changed: () => {},
		};
		for (const job of kept) job.host = job.held ? away(job) : waiting;
		const release = () => {
			clearTimeout(timer);
			process.off("exit", abandon);
		};
		const abandon = () => {
			release();
			for (const job of kept) if (job.status === "running") job.controller.abort();
		};
		const handover: Handover = { version: HANDOVER_VERSION, jobs: kept, unshown: unshownNow, queued, abandon, release };
		// If no copy takes them, such as when the extension was removed, they stop, as they would have before; also
		// when Pi exits first, since no session is left to stop them
		const timer = setTimeout(() => {
			if ((globalThis as any)[HANDOVER] === handover) delete (globalThis as any)[HANDOVER];
			abandon();
		}, HANDOVER_WAIT_MS);
		timer.unref();
		process.once("exit", abandon);
		(globalThis as any)[HANDOVER] = handover;
	};
}
