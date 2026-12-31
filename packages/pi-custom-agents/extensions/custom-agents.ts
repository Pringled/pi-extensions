import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { createLocalBashOperations, type ExtensionAPI, type ExtensionContext, getAgentDir, getMarkdownTheme, parseFrontmatter, stripFrontmatter } from "@earendil-works/pi-coding-agent";
import { Key, Markdown, matchesKey, stripTerminalSequences, type TuiMouseEvent, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { nameList, parseSteps, type Progress, type Result, runSteps, type Step } from "./steps.ts";
import { openWorktree, type SavedCopy } from "./worktree.ts";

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

const TIMEOUT_MS = 60 * 60_000;
const CHECK_TIMEOUT_S = 15 * 60;
// How often an agent gets to fix what its check says
const FIXES = 3;
// How long quitting waits for agents to stop and for their changes to be saved
const STOP_MS = 10_000;
// How many lines of a finished report show in the chat before a click or ctrl+o
const FOLDED_LINES = 8;
// Set for the agents themselves, which don't get to start others
const INSIDE = "PI_CUSTOM_AGENTS_INSIDE";

interface Agent extends Pick<Step, "tools" | "skills" | "check" | "worktree"> {
	name: string;
	description?: string;
	model?: string;
	/** "fork" starts the agent from a copy of this conversation instead of from scratch */
	context?: string;
	/** Whether Pi may start it itself, with the run_agent tool */
	auto?: boolean;
	prompt: string;
	/** The agents to run one after another or at the same time, when the file has steps */
	steps?: Step[][];
	/** Why its file can't be used, such as frontmatter that isn't valid YAML */
	error?: string;
}

/** A run that paused or failed, kept in its report's message, so it can continue after a restart too */
interface Saved extends Progress {
	run: string;
	/** What was typed after /agent, without its flags */
	args: string;
	model?: string;
	forked: boolean;
	copy?: SavedCopy;
}

interface Run {
	label: string;
	started: number;
	controller: AbortController;
	/** What the agent did so far, a line per tool call or reply */
	activity: string[];
	/** When something last came in from it, so one that hangs stands out */
	heard: number;
	/** The steps running now, for an agent with steps */
	steps: string[];
	/** Its work, which ends once what it changed is saved */
	done?: Promise<unknown>;
	/** Closes its view when it's open */
	close?: () => void;
}

// Each agent is a markdown file in ~/.pi/agent/agents: the body is its prompt, or its steps' prompts, and the
// frontmatter can set a description, model, context and steps
function readAgent(name: string) {
	const { frontmatter, body } = parseFrontmatter<{ description?: string; model?: string; context?: string; auto?: boolean; tools?: unknown; skills?: unknown; check?: string; worktree?: boolean; steps?: unknown }>(readFileSync(join(getAgentDir(), "agents", `${name}.md`), "utf8"));
	return { ...frontmatter, tools: nameList(frontmatter.tools), skills: nameList(frontmatter.skills), prompt: body.trim() };
}
function agents(): Agent[] {
	const dir = join(getAgentDir(), "agents");
	let files: string[];
	try {
		files = readdirSync(dir).filter((file) => file.endsWith(".md"));
	} catch {
		return [];
	}
	return files.map((file) => {
		const name = basename(file, ".md");
		try {
			const { description, model, context, auto, tools, skills, check, worktree, prompt, steps } = readAgent(name);
			if (steps !== undefined && check) throw new Error("check needs a step that it belongs to, so set it there");
			if (check !== undefined && typeof check !== "string") throw new Error("check needs a command");
			if (model !== undefined && typeof model !== "string") throw new Error("model needs a string");
			for (const [setting, value] of [["worktree", worktree], ["auto", auto]] as const) {
				if (value !== undefined && typeof value !== "boolean") throw new Error(`${setting} needs a boolean`);
			}
			// A step can be another agent's file, as long as that has no steps of its own
			const other = (step: string) => {
				if (!files.includes(`${step}.md`)) return undefined;
				let agent: ReturnType<typeof readAgent>;
				try {
					agent = readAgent(step);
				} catch (error) {
					// Or what's wrong would be reported as being in this file
					throw new Error(`step ${step}, from ${step}.md: ${(error as Error).message}`);
				}
				if (agent.steps) throw new Error(`step ${step} is an agent with steps of its own`);
				return agent;
			};
			return { name, description, model, context, auto: auto === true, tools, skills, check, worktree, prompt, steps: steps === undefined ? undefined : parseSteps(steps, prompt, other) };
		} catch (error) {
			// A broken file still shows, with what's wrong, instead of breaking the other agents
			const message = `${file} can't be read: ${String((error as Error).message ?? error).split("\n")[0]}`;
			return { name, description: message, prompt: "", error: message };
		}
	});
}

// Arguments go where the prompt says $ARGUMENTS, or after it. The function keeps a $& in them as it is
const fill = (prompt: string, args: string) =>
	prompt.includes("$ARGUMENTS") ? prompt.replaceAll("$ARGUMENTS", () => args) : args ? `${prompt}\n\n${args}` : prompt;

// A tool call as one line: the command, path or pattern it was given
const call = (name: string, args: any) => {
	const main = args?.command ?? args?.path ?? args?.pattern ?? args?.query ?? args?.url;
	const text = (typeof main === "string" ? main : JSON.stringify(args ?? {})).replace(/\s+/g, " ");
	return name === "bash" ? `$ ${text}` : `${name} ${text}`;
};

// How an agent shows in the jobs line and its report: agent review, or agent "the prompt…" for one without a file
const oneLine = (text: string) => text.trim().replace(/\s+/g, " ");
const short = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);
const named = (args: string) => `agent ${short(oneLine(args), 60)}`;
const prompted = (prompt: string) => `agent "${short(oneLine(prompt), 50)}"`;

// How to start the Pi that's running: node with Pi's script, or Pi's standalone binary on its own, whose script
// path is a virtual one inside the binary
const self = /\$bunfs|~BUN|%7EBUN/.test(process.argv[1] ?? "") ? [] : [process.argv[1]];

const branchOf = (...names: string[]) => `agent/${names.filter(Boolean).join("-").replace(/[^\w-]+/g, "-")}`;

const QUIET_MS = 3 * 60_000;
const elapsed = (run: Run) => {
	const s = Math.round((Date.now() - run.started) / 1000);
	return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${s % 60}s`;
};
const timing = (run: Run) => {
	const quiet = Date.now() - run.heard;
	return `${elapsed(run)}${quiet >= QUIET_MS ? ` · quiet for ${Math.floor(quiet / 60_000)} min` : ""}`;
};

/** An agent's name on screen. In reports to Pi it keeps the word "agent" before it. */
const shortName = (label: string) => label.replace(/^agent /, "");

/** One line with something at its right edge, which stays when the left part has to be cut. */
function spread(theme: any, left: string, right: string, width: number): string {
	const cut = truncateToWidth(left, Math.max(0, width - visibleWidth(right) - 2), theme.fg("dim", "…"));
	return truncateToWidth(cut + " ".repeat(Math.max(1, width - visibleWidth(cut) - visibleWidth(right))) + right, width);
}

/** The first line of each heading, paragraph and top-level list item in a report, and whether there's more under it. */
function pointsOf(text: string): { line: string; more: boolean }[] {
	const points: { line: string; more: boolean }[] = [];
	let fenced = false;
	let open = false;
	for (const line of text.split("\n")) {
		const fence = /^\s*(```|~~~)/.test(line);
		if (fence) fenced = !fenced;
		// Code, tables and rules only show in the whole report
		if (fence || fenced || !line.trim() || /^\s*(\||([-*_] ?){3,}$)/.test(line)) open = false;
		else if (/^(#{1,6}|[-*+]|\d+[.)]) /.test(line) || (!open && !/^\s/.test(line))) {
			points.push({ line, more: false });
			open = !line.startsWith("#");
		} else if (points.length) points.at(-1)!.more = true;
	}
	return points;
}

export default function (pi: ExtensionAPI) {
	const runs = new Set<Run>();
	let stopped = false;
	let redraw = () => {};
	let ticker: ReturnType<typeof setInterval> | undefined;

	// Whether several agents show a row each, kept outside the line so it stays when the line is set again
	let agentsOpen = false;
	// A running agent gets a line above the input, like pi-background's jobs. Several share one "▸ N agents" line, with the
	// one running longest, which a click unfolds into a row each and another click folds again
	pi.on("session_start", (_event, ctx) => {
		if (!ctx.hasUI) return;
		setWidgetInOrder(ctx.ui, "subagents", (tui, theme) => {
			redraw = () => tui.requestRender();
			// The agent on each rendered row, or "fold" for the "N agents" line
			let rows: (Run | "fold")[] = [];
			// The step that's running and the last thing it did, or only the names of several side by side. An agent without steps
			// runs as one step without a name, so join("") is empty for it
			const doing = (run: Run) => {
				const steps = run.steps.join("") ? run.steps.join(", ") : "";
				const own = steps ? `${steps}: ` : "";
				const last = run.steps.length > 1 ? undefined : run.activity.filter((line) => line.startsWith(own)).at(-1)?.slice(own.length).replace(/\s+/g, " ");
				return steps || last ? `  ${[steps, last].filter(Boolean).join(" · ")}` : "";
			};
			// ▸ on every line that a click opens
			const row = (run: Run, width: number, indent = "") => spread(theme, `${indent}${theme.fg("muted", "▸ ")}${theme.fg("toolTitle", shortName(run.label))}${theme.fg("muted", doing(run))}`, theme.fg("dim", timing(run)), width);
			return {
				invalidate() {},
				// Clicking an agent's line shows what it's doing
				handleMouse(event: TuiMouseEvent) {
					const target = rows[event.y];
					if (event.type !== "click" || event.button !== "left" || !target) return undefined;
					if (target === "fold") {
						agentsOpen = !agentsOpen;
						tui.requestRender();
					} else void show(target, ctx);
					return { handled: true };
				},
				render(width: number) {
					const live = listed();
					// An empty line below the last of the agents, jobs and goal, apart from the task list or the input
					const followed = (globalThis as any)[Symbol.for("pi-background.shown")]?.() || (ctx.ui as any)[Symbol.for("pi-extensions.widgets")]?.has("goal");
					const space = followed ? [] : [""];
					if (live.length < 2) {
						rows = live;
						return live.length ? [row(live[0], width), ...space] : [];
					}
					const longest = live.reduce((a, b) => (b.started < a.started ? b : a));
					const head = theme.fg("muted", agentsOpen ? "▾ " : "▸ ") + theme.fg("toolTitle", `${live.length} agents`) + theme.fg("dim", agentsOpen ? "" : `  ${shortName(longest.label)}`);
					rows = ["fold", ...(agentsOpen ? live : [])];
					return [spread(theme, head, theme.fg("dim", elapsed(longest)), width), ...(agentsOpen ? live.map((run) => row(run, width, "  ")) : []), ...space];
				},
			};
		});
	});
	// The agent open in its view is left out, so it isn't shown twice
	const listed = () => [...runs].filter((run) => !run.close);
	const changed = () => {
		if (runs.size && !ticker) ticker = setInterval(redraw, 1000);
		if (!runs.size) ticker = (clearInterval(ticker), undefined);
		redraw();
	};

	// An agent's latest activity in place of the input, until esc, a click on its title or the agent finishing
	const show = (run: Run, ctx: ExtensionContext) =>
		ctx.ui.custom<void>((tui, theme, _kb, done) => {
			run.close = done;
			const timer = setInterval(() => tui.requestRender(), 1000);
			return {
				dispose: () => {
					clearInterval(timer);
					run.close = undefined;
				},
				invalidate() {},
				handleInput: (data: string) => {
					if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c")) || data === "q") done();
				},
				handleMouse: (event: TuiMouseEvent) => {
					if (event.type !== "click" || event.button !== "left" || event.y !== 1) return undefined;
					done();
					return { handled: true };
				},
				render(width: number) {
					const title = theme.fg("accent", " ● ") + theme.fg("toolTitle", shortName(run.label));
					const status = theme.fg("muted", `running · ${timing(run)} `);
					// At most half the terminal, so the conversation above stays in view
					const shown = run.activity.slice(-Math.max(3, Math.floor(tui.terminal.rows / 2)));
					return [
						theme.fg("borderMuted", "─".repeat(width)),
						title + " ".repeat(Math.max(1, width - visibleWidth(title) - visibleWidth(status))) + status,
						...(shown.length ? shown.map((line) => `   ${line}`) : [theme.fg("dim", theme.italic("   starting…"))]),
						theme.fg("muted", " esc to close"),
						theme.fg("borderMuted", "─".repeat(width)),
					].map((line) => truncateToWidth(line, width));
				},
			};
		});

	// Shows a line above the input for as long as the work takes
	async function track<T>(label: string, work: (entry: Run) => Promise<T>, signal?: AbortSignal) {
		const entry: Run = { label, started: Date.now(), controller: new AbortController(), activity: [], heard: Date.now(), steps: [] };
		const abort = () => entry.controller.abort();
		if (signal?.aborted) abort();
		else signal?.addEventListener("abort", abort, { once: true });
		runs.add(entry);
		changed();
		try {
			const done = work(entry);
			entry.done = done;
			return { ...(await done), time: elapsed(entry) };
		} finally {
			signal?.removeEventListener("abort", abort);
			runs.delete(entry);
			entry.close?.();
			changed();
		}
	}

	// A fresh Pi, the same one that's running, without this conversation. Its session is saved, so you can open it
	// afterwards and carry on there. Its JSON events show what it's doing meanwhile, and its last reply is the report
	async function run(entry: Run, prompt: string, options: { cwd: string; model?: string; fork?: string; resume?: string; step?: string; tools?: string; approve?: boolean }) {
		const { cwd, model, fork, resume, step, tools, approve } = options;
		const id = resume ?? randomUUID();
		if (entry.controller.signal.aborted) return { id, text: "The agent was stopped before it started.", failed: true };
		const log = (line: string) => entry.activity.push(step ? `${step}: ${line}` : line);
		const args = ["--mode", "json", "--session-id", id, "--name", step ? `${entry.label} · ${step}` : entry.label, ...(model ? ["--model", model] : []), ...(fork ? ["--fork", fork] : []), ...(tools ? ["--tools", tools] : tools === "" ? ["--no-tools"] : []), ...(approve ? ["--approve"] : [])];
		const child = spawn(process.execPath, [...self, ...args], { cwd, signal: entry.controller.signal, timeout: TIMEOUT_MS, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, [INSIDE]: "1" } });
		// Not as an argument, since Windows allows 32k characters of those and the reports of earlier steps can be longer.
		// Writing to a Pi that failed to start is an error of its own, which the exit code already covers
		child.stdin.on("error", () => {}).end(prompt);
		let report = "";
		let error = "";
		let stderr = "";
		let pending = "";
		child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
			entry.heard = Date.now();
			const lines = (pending + chunk).split("\n");
			pending = lines.pop()!;
			for (const line of lines) {
				let event: any;
				try {
					event = JSON.parse(line);
				} catch {
					continue;
				}
				if (event.type === "tool_execution_start") log(call(event.toolName, event.args));
				if (event.type === "message_end" && event.message?.role === "assistant") {
					const text = (event.message.content ?? []).filter((part: any) => part.type === "text").map((part: any) => part.text).join("\n").trim();
					if (text) log(text.split("\n")[0]);
					report = text || report;
					error = event.message.stopReason === "error" ? (event.message.errorMessage ?? "error") : "";
				}
			}
		});
		child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
		// An abort emits an error before the child closes. Wait for it to finish writing before saving its worktree.
		const code = await new Promise<number | null>((resolve) => {
			let kill: ReturnType<typeof setTimeout> | undefined;
			child.on("error", () => {
				if (entry.controller.signal.aborted) kill = setTimeout(() => child.kill("SIGKILL"), 2_000).unref();
			});
			child.on("close", (code) => { clearTimeout(kill); resolve(code); });
		});
		const failed = entry.controller.signal.aborted || code !== 0 || !report || !!error;
		const text = failed ? `The agent failed (exit ${code}${entry.controller.signal.aborted ? ", stopped" : ""}): ${(error || stderr || report).trim().slice(-800)}` : report;
		return { id, text, failed };
	}

	// Runs a step's check in the same shell as Pi's bash, and gives its output when it fails
	async function failing(command: string, cwd: string, entry: Run) {
		const { shellPath, shellCommandPrefix } = pi.getSettings();
		let output = "";
		let ending: string;
		const onData = (data: Buffer) => {
			entry.heard = Date.now();
			output = (output + data).slice(-6000);
		};
		try {
			const { exitCode } = await createLocalBashOperations({ shellPath }).exec(shellCommandPrefix ? `${shellCommandPrefix}\n${command}` : command, cwd, { onData, signal: entry.controller.signal, timeout: CHECK_TIMEOUT_S });
			if (exitCode === 0) return undefined;
			ending = `(exit ${exitCode})`;
		} catch (error) {
			ending = (error as Error).message;
		}
		return `${output.trim()}\n${ending}`.trim();
	}

	// One step of an agent: its own copy of the repo when it asks for one, and then its check until that passes
	async function runStep(entry: Run, step: Step, name: string, prompt: string, from: { ctx: ExtensionContext; agent?: string; skills: Map<string, string>; conversation?: string; shared?: string; session?: string }): Promise<Result> {
		const { ctx, agent, skills, conversation, shared, session } = from;
		const { signal } = entry.controller;
		if (signal.aborted) return { id: "", text: "It was stopped before it started.", failed: true };
		// Read before there's a copy, so a skill that's gone doesn't leave one behind
		const used = (step.skills?.split(",").filter(Boolean) ?? []).map((skill) => {
			const path = skills.get(skill)!;
			// The same way Pi puts in a skill that you start a prompt with. Pi lists it for the agent as well, which would load it twice
			return `<skill name="${skill}" location="${path}">\nReferences are relative to ${dirname(path)}.\n\n${stripFrontmatter(readFileSync(path, "utf8")).trim()}\n</skill>`;
		});
		const copy = step.worktree ? await openWorktree(shared ?? ctx.cwd) : undefined;
		const cwd = copy?.cwd ?? (step.worktree === false ? undefined : shared) ?? ctx.cwd;
		if (used.length) prompt += `\n\nFollow ${used.length > 1 ? "these skills" : "this skill"} for it. The full instructions are here, so don't read ${used.length > 1 ? "their files" : "its file"} again:\n\n${used.join("\n\n")}`;
		if (cwd !== ctx.cwd) prompt += `\n\nYou're working in your own copy of the repo, in ${cwd}. Only change files there, also when something above mentions them in ${ctx.cwd}. Don't use git stash, since the copy shares its stashes with the user's repo. Your changes are saved for you when you're done, so only commit or push them if your task says so.`;
		const options = {
			cwd,
			model: step.model,
			step: name,
			// A copied session keeps its tools, so a step that goes on from a read-only one couldn't edit. Pi keeps MCP tools anyway
			tools: step.tools ?? (session ? pi.getActiveTools().filter((tool) => tool !== "agent" && !tool.startsWith("mcp__")).join(",") : undefined),
			// The copy is a new folder to Pi, but it's the same project
			approve: cwd !== ctx.cwd && ctx.isProjectTrusted(),
		};
		// Pi only writes a new conversation's file once it has answered, and until then there's nothing to copy
		const copied = step.context === "fork" && conversation && existsSync(conversation) ? conversation : undefined;
		let result = await run(entry, prompt, { ...options, fork: session ?? copied });
		for (let fixes = 0; step.check && !result.failed; fixes++) {
			entry.activity.push(`${name ? `${name}: ` : ""}check: ${step.check}`);
			const output = await failing(step.check, cwd, entry);
			if (output === undefined) {
				result.text += `\n\n\`${step.check}\` passes.`;
				break;
			}
			if (fixes === FIXES || signal.aborted) result = { ...result, failed: true, text: `${result.text}\n\n\`${step.check}\` still fails:\n\n${output}` };
			else result = await run(entry, `\`${step.check}\` has to pass before you're done, but it fails:\n\n${output}\n\nFix the cause, not the check. Then give your whole report again.`, { ...options, resume: result.id });
		}
		return copy ? { ...result, text: `${result.text}\n\n${(await copy.close(branchOf(agent ?? "", name, result.id.slice(0, 8)))).text}` } : result;
	}

	// Reports opened or closed with a click, until ctrl+o opens or closes them all
	const clicked = new WeakMap<object, { open: boolean; under: boolean }>();
	// A report as a row like pi-polish's tool rows, with the text under it as markdown. A long one shows a line for each point
	pi.registerMessageRenderer("subagent", (message, { expanded }, theme) => {
		const d = message.details as { id?: string; sessions?: { name?: string; id: string }[]; label: string; text: string; failed: boolean; time: string; saved?: Saved };
		const paused = !!d.saved && !d.failed;
		const text = new Markdown(d.text, 0, 0, getMarkdownTheme());
		const isOpen = () => {
			const click = clicked.get(d);
			return click?.under === expanded ? click.open : expanded;
		};
		let cached: { width: number; lines: string[] | undefined } | undefined;
		/** The folded report, or nothing when it's shown whole: a short one, or one that failed or waits for an answer. */
		const folded = (width: number) => {
			if (d.failed || paused || width < 4) return undefined;
			if (cached?.width === width) return cached.lines;
			const whole = text.render(width);
			const filled = (line: string) => stripTerminalSequences(line).trim();
			const points = pointsOf(d.text).slice(0, FOLDED_LINES);
			// A heading with nothing below it says little
			while (points.at(-1)?.line.startsWith("#")) points.pop();
			const hidden = whole.filter(filled).length - points.length;
			const lines = points.map(({ line, more }) => {
				const point = (new Markdown(line, 0, 0, getMarkdownTheme()).render(10_000).find(filled) ?? "").trimEnd();
				if (visibleWidth(point) <= (more ? width - 2 : width)) return more ? `${point} …` : point;
				// Cut between two words, unless that leaves little
				const fits = stripTerminalSequences(truncateToWidth(point, width - 1, ""));
				const end = visibleWidth(fits.slice(0, fits.lastIndexOf(" ")));
				return `${truncateToWidth(point, end > width / 2 ? end : width - 2, "")} …`;
			});
			const fold = points.length > 0 && whole.length > FOLDED_LINES && hidden > 2;
			cached = { width, lines: fold ? [...lines, theme.fg("dim", `⋯ ${hidden} lines hidden`)] : undefined };
			return cached.lines;
		};
		let foldable = false;
		return {
			invalidate() {},
			// A click opens a folded report, and one on its first line folds it again
			handleMouse(event: TuiMouseEvent) {
				if (event.type !== "click" || event.button !== "left" || !foldable || (isOpen() && event.y !== 0)) return undefined;
				clicked.set(d, { open: !isOpen(), under: expanded });
				return { handled: true };
			},
			render(width: number) {
				const indent = width > 2 ? "  " : "";
				const inner = Math.max(1, width - indent.length);
				const short = folded(inner);
				foldable = short !== undefined;
				return [
					truncateToWidth(`${d.failed ? theme.fg("error", "● ") : "  "}${theme.fg("toolTitle", shortName(d.label))}  ${d.failed ? theme.bold(theme.fg("error", "failed")) : theme.fg(paused ? "warning" : "dim", paused ? "paused" : "done")}${theme.fg("dim", ` ${d.failed ? "after" : "in"} ${d.time}`)}`, width),
					...(short && !isOpen() ? short : text.render(inner)).map((line) => truncateToWidth(indent + line, width, "")),
					...(d.saved ? ["", truncateToWidth(theme.fg("muted", `  /agent --continue ${d.failed ? "tries again from the step that failed" : "goes on"}, with anything you want to say after it`), width)] : []),
					// The commands that open its sessions, shown with ctrl+o. Reports from before agents had steps have one id
					...(expanded ? (d.sessions ?? [{ id: d.id, name: undefined }]).flatMap(({ name, id }) => wrapTextWithAnsi(`pi --session ${id}${name ? ` · ${name}` : ""}`, inner).map((line) => theme.fg("dim", indent + line))) : []),
				];
			},
		};
	});

	function sendReport(id: string, label: string, asked: string, { text, state, sessions, saved, time }: Pick<Awaited<ReturnType<typeof runSteps>>, "text" | "state" | "sessions"> & { saved?: Saved; time: string }) {
		// After a reload there's a new copy of this extension, and Pi no longer takes messages from this one
		if (stopped) return;
		continuing.delete(id);
		if (saved) unanswered.add(id);
		const failed = state === "failed";
		const next = {
			done: "finished. Check its report where it matters, then tell the user what you agree with and what you'd suggest doing",
			failed: "failed",
			paused: "paused for the user to look at this report. Check it where it matters, tell the user what they have to decide, and leave the rest of its work to it",
		}[state];
		pi.sendMessage(
			{
				customType: "subagent",
				display: true,
				// With all that was asked, since Pi doesn't see what you type after /agent
				content: `${asked} ${next}:\n\n${text}${/on the branch agent\//.test(text) ? "\n\n(the user may be working in this folder, so don't switch branches or stash here. Read its branch with git diff or git show, and test it in a git worktree of its own)" : ""}${saved ? `\n\n(the user can let it go on with /agent --continue, with anything they want to say after it${auto.length ? ", or you can with run_agent once they've answered" : ""})` : ""}${sessions.length ? `\n\n(the user can open its session${sessions.length > 1 ? "s" : ""} with ${sessions.map(({ name, id }) => `pi --session ${id}${name ? ` for ${name}` : ""}`).join(", ")})` : ""}`,
				details: { run: id, sessions, label, text, failed, time, saved },
			},
			// Pi answers the report even when it was idle, so the report doesn't wait for the next prompt
			{ deliverAs: "steer", triggerTurn: true },
		);
	}

	// The runs that paused or failed and haven't gone on since, newest first
	const continuing = new Set<string>();
	// The ones you haven't typed anything after yet, which Pi can't continue itself
	const unanswered = new Set<string>();
	const stoppedRuns = (ctx: ExtensionContext) => {
		const latest = new Map<string, Saved>();
		for (const entry of ctx.sessionManager.getBranch()) {
			const details = (entry.type === "custom_message" && entry.customType === "subagent" ? entry.details : entry.type === "custom" && entry.customType === "subagent-stopped" ? entry.data : undefined) as { run?: string; saved?: Saved } | undefined;
			if (!details?.run) continue;
			// Deleted first, so a run that stopped again moves to the end
			latest.delete(details.run);
			if (details.saved) latest.set(details.run, details.saved);
		}
		return [...latest.values()].reverse().filter((saved) => !continuing.has(saved.run));
	};

	// Starts a run or goes on with one, for /agent and for Pi's run_agent tool
	function begin(ctx: ExtensionContext, { args, model, forked = false, continues }: { args: string; model?: string; forked?: boolean; continues?: "user" | "pi" }): { label: string } | { problem: string; type: "info" | "warning" | "error" } {
		let saved: Saved | undefined;
		if (continues) {
			const waiting = stoppedRuns(ctx);
			const name = args.split(/\s+/)[0];
			const match = waiting.find((run) => run.args.split(/\s+/)[0] === name);
			saved = match ?? waiting[0];
			if (!saved) return { problem: "No agent is waiting to continue", type: "info" };
			const says = match ? args.slice(name.length).trim() : args;
			if (says) saved = { ...saved, reports: [...saved.reports, { id: "", name: "you", said: continues, text: says, failed: false, before: saved.reports.length }] };
			({ args, forked } = saved);
			model ??= saved.model;
		}
		const [first] = args.split(/\s+/);
		const agent = agents().find((agent) => agent.name === first);
		if (saved && !agent?.steps && !agent?.error) return { problem: `${first} no longer has steps to continue`, type: "error" };
		if (agent?.error) return { problem: agent.error, type: "error" };
		if (agent?.context != null && agent.context !== "" && agent.context !== "fork") return { problem: `${first}.md: context must be fork when run directly; step names work only in a workflow`, type: "error" };
		const current = ctx.model && `${ctx.model.provider}/${ctx.model.id}`;
		const label = agent ? named(args) : prompted(args);
		// A plain prompt or an agent without steps runs as one step without a name
		const input = args.slice(first.length).trim();
		// What a step doesn't set comes from the file it's in
		const inherit = (step: Step): Step => ({
			...step,
			model: model ?? step.model ?? agent?.model ?? current,
			tools: step.tools ?? agent?.tools,
			skills: step.skills ?? agent?.skills,
			context: step.context ?? (forked || agent?.context === "fork" ? "fork" : undefined),
		});
		const groups: Step[][] = agent?.steps?.map((group) => group.map((step) => inherit({ ...step, prompt: fill(step.prompt, input) }))) ?? [[inherit({ name: "", prompt: agent ? fill(agent.prompt, input) : args.trim(), check: agent?.check })]];
		const all = groups.flat();
		const conversation = ctx.sessionManager.getSessionFile();
		if (!conversation && all.some((step) => step.context === "fork")) return { problem: `${label} starts from this conversation, which isn't saved`, type: "warning" };
		// Pi leaves out a tool it doesn't know without a word, so a typo would give an agent without tools
		const known = new Set(pi.getAllTools().map((tool) => tool.name));
		const typo = all.flatMap((step) => step.tools?.split(",") ?? []).filter(Boolean).find((tool) => !/[*]|^[+-]?mcp__/.test(tool) && !known.has(tool.replace(/^[+-]/, "")));
		if (typo) return { problem: `${label} can't start: there's no tool called ${typo}`, type: "error" };

		const skills = new Map(pi.getCommands().flatMap(({ source, name, sourceInfo }) => (source === "skill" ? [[name.replace(/^skill:/, ""), sourceInfo.path] as const] : [])));
		const missing = all.flatMap((step) => step.skills?.split(",") ?? []).filter(Boolean).find((skill) => !skills.has(skill));
		if (missing) return { problem: `${label} can't start: there's no skill called ${missing}`, type: "error" };

		const id = saved?.run ?? randomUUID();
		const work = async (entry: Run) => {
			// One copy for the whole run, which is opened again when it continues
			let copy: Awaited<ReturnType<typeof openWorktree>> | undefined;
			if (agent?.worktree) {
				try {
					copy = await openWorktree(ctx.cwd, saved?.copy);
				} catch (error) {
					return { text: `It didn't start, since ${(error as Error).message}`, state: "failed" as const, sessions: [], saved };
				}
			}
			const { text, state, sessions, progress } = await runSteps(
				groups,
				async (step, prompt, session) => {
					const { name } = step;
					entry.steps.push(name);
					// Whatever goes wrong fails the step, so the work before it is still reported and saved
					const result = await runStep(entry, step, name, prompt, { ctx, agent: agent?.name, skills, conversation, shared: copy?.cwd, session }).catch((error) => ({ id: "", text: `It stopped with an error: ${error.message}`, failed: true }));
					entry.steps.splice(entry.steps.indexOf(name), 1);
					return result;
				},
				saved,
			);
			const closed = await copy?.close(branchOf(agent!.name, id.slice(0, 8)));
			const stop: Saved | undefined = state !== "done" && agent?.steps ? { ...progress, run: id, args, model, forked, copy: closed?.saved } : undefined;
			// Pi is quitting or reloading, so there's no report to keep this in
			if (stopped && stop) pi.appendEntry("subagent-stopped", { run: id, saved: stop });
			return { text: closed ? `${text}\n\n${closed.text}` : text, state, sessions, saved: stop };
		};
		continuing.add(id);
		void track(label, work).then((report) => sendReport(id, label, agent ? `agent ${oneLine(args)}` : label, report)).catch((error) => {
			// Or it would take Pi down with it
			continuing.delete(id);
			if (!stopped) ctx.ui.notify(`${label} stopped with an error: ${error.message}`, "error");
		});
		return { label };
	}

	pi.registerCommand("agent", {
		description: "Run an agent from ~/.pi/agent/agents, or any prompt, in the background: /agent [--model <model>] [--fork] <name> [arguments] or <prompt>, or go on with one that stopped: /agent --continue [name] [message]",
		getArgumentCompletions: (prefix) => {
			const matches = agents().filter((agent) => agent.name.startsWith(prefix.trim()));
			return matches.length ? matches.map((agent) => ({ value: agent.name, label: agent.name, description: agent.description })) : null;
		},
		handler: async (line, ctx) => {
			// Leading --model <model> and --fork apply to this run, over what the agent's file says
			let args = line.trim();
			let model: string | undefined;
			let forked = false;
			let continues = false;
			while (args) {
				if (/^--model(?:\s+(?=--|$)|$)/.test(args)) return ctx.ui.notify("--model needs a model", "error");
				const flag = /^(?:--model\s+(\S+)|--fork|--continue)(?:\s+|$)/.exec(args);
				if (!flag) break;
				if (flag[1]) model = flag[1];
				else if (flag[0].startsWith("--continue")) continues = true;
				else forked = true;
				args = args.slice(flag[0].length);
			}
			if (!args && !continues) {
				const list = agents().map((agent) => `${agent.name}${agent.description ? ` · ${agent.description}` : ""}`);
				return ctx.ui.notify(list.length ? `Agents:\n${list.join("\n")}` : `No agents yet: add a markdown file to ${join(getAgentDir(), "agents")}`, "info");
			}
			const started = begin(ctx, { args, model, forked, continues: continues ? "user" : undefined });
			if ("problem" in started) ctx.ui.notify(started.problem, started.type);
		},
	});

	// Prompt templates can hand work to agents with this tool. It's off unless a command or prompt template started
	// the run, so Pi only starts agents on its own with run_agent
	const setTool = (on: boolean) => {
		const active = pi.getActiveTools().filter((name) => name !== "agent");
		pi.setActiveTools(on ? [...active, "agent"] : active);
	};
	// Set when each run starts, so a template typed while Pi is busy doesn't hand the tool to the run already going
	let armed = false;
	pi.on("session_start", (_event, ctx) => {
		setTool(false);
		const last = ctx.sessionManager.getBranch().filter((entry) => entry.type === "custom" && entry.customType === "subagent-stopped").at(-1) as { data?: { run: string } } | undefined;
		const run = stoppedRuns(ctx).find((run) => run.run === last?.data?.run);
		if (run) ctx.ui.notify(`${named(run.args)} was still working when Pi stopped. /agent --continue goes on with it`, "info");
	});
	pi.on("input", (event) => {
		if (event.source !== "extension") unanswered.clear();
		armed = event.source === "extension" || event.text.trimStart().startsWith("/");
		return { action: "continue" };
	});
	pi.on("before_agent_start", () => {
		setTool(armed);
		armed = false;
	});
	// Not at agent_end, which also comes before Pi retries after an error
	pi.on("agent_settled", () => setTool(false));

	pi.registerTool({
		name: "agent",
		label: "Agent",
		description:
			"Run a prompt in a fresh Pi agent that starts without this conversation, optionally with another model, and return its final report. Give it everything it needs in the prompt. Several calls in one turn run at the same time.",
		promptSnippet: "Run a prompt in a fresh Pi agent and get its report",
		promptGuidelines: ["Use agent only as the command or prompt template you were given says to."],
		parameters: Type.Object({
			prompt: Type.String({ description: "The whole task, self-contained" }),
			model: Type.Optional(Type.String({ description: "provider/model, with an optional :thinking level; defaults to Pi's default model" })),
		}),
		async execute(_id, params, signal, _onUpdate, ctx) {
			const { id, text } = await track(prompted(params.prompt), (entry) => run(entry, params.prompt, { cwd: ctx.cwd, model: params.model }), signal);
			return { content: [{ type: "text", text: `${text}\n\n(session: pi --session ${id})` }], details: { id } };
		},
	});

	// Read once, since a tool that changes during a conversation would undo Pi's prompt cache
	const auto = process.env[INSIDE] ? [] : agents().filter((agent) => agent.auto);
	if (auto.length)
		pi.registerTool({
			name: "run_agent",
			label: "Run agent",
			description: `Start one of the user's agents in the background, or let one that paused or failed go on. It returns right away, and the report comes in as a message when it's done. The agents:\n${auto.map(({ name, description }) => `- ${name}${description ? `: ${description}` : ""}`).join("\n")}`,
			promptSnippet: "Start one of the user's agents in the background, or let a paused one go on",
			promptGuidelines: [
				"Use run_agent when the user asks for work that one of its agents is for, and pass the task on in the user's own words. Don't wait for the report or do the work yourself meanwhile.",
				"Let a paused agent go on with run_agent only when the user says so. Put what they decided in message, and also what you found wrong in its report, since it doesn't see this conversation. Keep the two apart: only call something the user's decision when they said it, and say how you checked what you found.",
			],
			parameters: Type.Object({
				agent: Type.String({ description: "The agent's name" }),
				message: Type.Optional(Type.String({ description: "The task, with everything it needs to know, or what to tell an agent that goes on" })),
				continue: Type.Optional(Type.Boolean({ description: "true lets the agent that paused or failed go on, instead of starting a new run" })),
			}),
			async execute(_id, params, _signal, _onUpdate, ctx) {
				const waiting = stoppedRuns(ctx).find((run) => run.args.split(/\s+/)[0] === params.agent);
				if (params.continue && !waiting) throw new Error(`No agent called ${params.agent} is waiting to continue`);
				if (params.continue && unanswered.has(waiting!.run)) throw new Error("The user hasn't answered its report yet. Tell them what they have to decide, and wait for their answer");
				if (!params.continue && !auto.some(({ name }) => name === params.agent)) throw new Error(`There's no agent called ${params.agent} that you can start`);
				const started = begin(ctx, { args: `${params.agent} ${params.message ?? ""}`.trim(), continues: params.continue ? "pi" : undefined });
				if ("problem" in started) throw new Error(started.problem);
				return { content: [{ type: "text", text: `${started.label} is running. Its report comes in as a message, so there's nothing to wait for` }], details: undefined };
			},
		});

	pi.on("session_shutdown", async () => {
		stopped = true;
		for (const run of runs) run.controller.abort();
		clearInterval(ticker);
		// Quitting and reloading wait for them to stop, which includes saving what they changed
		if (runs.size) await Promise.race([Promise.allSettled([...runs].map((run) => run.done)), new Promise((resolve) => setTimeout(resolve, STOP_MS).unref())]);
	});
}
