import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { createLocalBashOperations, type ExtensionAPI, type ExtensionContext, getAgentDir, getMarkdownTheme, parseFrontmatter, stripFrontmatter } from "@earendil-works/pi-coding-agent";
import { Key, Markdown, matchesKey, type TuiMouseEvent, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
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

interface Agent extends Pick<Step, "tools" | "skills" | "check" | "worktree"> {
	name: string;
	description?: string;
	model?: string;
	/** "fork" starts the agent from a copy of this conversation instead of from scratch */
	context?: string;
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
	const { frontmatter, body } = parseFrontmatter<{ description?: string; model?: string; context?: string; tools?: unknown; skills?: unknown; check?: string; worktree?: boolean; steps?: unknown }>(readFileSync(join(getAgentDir(), "agents", `${name}.md`), "utf8"));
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
			const { description, model, context, tools, skills, check, worktree, prompt, steps } = readAgent(name);
			if (steps !== undefined && check) throw new Error("check needs a step that it belongs to, so set it there");
			if (check !== undefined && typeof check !== "string") throw new Error("check needs a command");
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
			return { name, description, model, context, tools, skills, check, worktree, prompt, steps: steps === undefined ? undefined : parseSteps(steps, prompt, other) };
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
const named = (args: string) => `agent ${oneLine(args)}`;
const prompted = (prompt: string) => {
	const text = oneLine(prompt);
	return `agent "${text.length > 50 ? `${text.slice(0, 50)}…` : text}"`;
};

// How to start the Pi that's running: node with Pi's script, or Pi's standalone binary on its own, whose script
// path is a virtual one inside the binary
const self = /\$bunfs|~BUN|%7EBUN/.test(process.argv[1] ?? "") ? [] : [process.argv[1]];

const branchOf = (...names: string[]) => `agent/${names.filter(Boolean).join("-").replace(/[^\w-]+/g, "-")}`;

const elapsed = (run: Run) => {
	const s = Math.round((Date.now() - run.started) / 1000);
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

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
			// join("") is empty for an agent without steps, which runs as one step without a name
			const row = (run: Run, lead: string, width: number) => truncateToWidth(lead + theme.fg("toolTitle", run.label) + theme.fg("dim", `${run.steps.join("") ? ` · ${run.steps.join(", ")}` : ""} · ${elapsed(run)}`), width);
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
					if (live.length < 2) {
						rows = live;
						return live.map((run) => row(run, theme.fg("accent", "▸ "), width));
					}
					const longest = live.reduce((a, b) => (b.started < a.started ? b : a));
					const head = theme.fg("accent", agentsOpen ? "▾ " : "▸ ") + theme.fg("toolTitle", `${live.length} agents`) + theme.fg("dim", ` · ${elapsed(longest)}${agentsOpen ? "" : ` · ${longest.label}`}`);
					rows = ["fold", ...(agentsOpen ? live : [])];
					return [truncateToWidth(head, width), ...(agentsOpen ? live.map((run) => row(run, "  ", width)) : [])];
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
					const title = theme.fg("accent", " ● ") + theme.fg("toolTitle", run.label);
					const status = theme.fg("muted", `running · ${elapsed(run)} `);
					// At most half the terminal, so the conversation above stays in view
					const shown = run.activity.slice(-Math.max(3, Math.floor(tui.terminal.rows / 2)));
					return [
						theme.fg("borderMuted", "─".repeat(width)),
						title + " ".repeat(Math.max(1, width - visibleWidth(title) - visibleWidth(status))) + status,
						...(shown.length ? shown.map((line) => `   ${line}`) : [theme.fg("dim", theme.italic("   starting…"))]),
						theme.fg("dim", " esc to close"),
						theme.fg("borderMuted", "─".repeat(width)),
					].map((line) => truncateToWidth(line, width));
				},
			};
		});

	// Shows a line above the input for as long as the work takes
	async function track<T>(label: string, work: (entry: Run) => Promise<T>, signal?: AbortSignal) {
		const entry: Run = { label, started: Date.now(), controller: new AbortController(), activity: [], steps: [] };
		signal?.addEventListener("abort", () => entry.controller.abort());
		runs.add(entry);
		changed();
		try {
			const done = work(entry);
			entry.done = done;
			return { ...(await done), time: elapsed(entry) };
		} finally {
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
		const log = (line: string) => entry.activity.push(step ? `${step}: ${line}` : line);
		const args = ["--mode", "json", "--session-id", id, "--name", step ? `${entry.label} · ${step}` : entry.label, ...(model ? ["--model", model] : []), ...(fork ? ["--fork", fork] : []), ...(tools ? ["--tools", tools] : tools === "" ? ["--no-tools"] : []), ...(approve ? ["--approve"] : [])];
		const child = spawn(process.execPath, [...self, ...args], { cwd, signal: entry.controller.signal, timeout: TIMEOUT_MS, stdio: ["pipe", "pipe", "pipe"] });
		// Not as an argument, since Windows allows 32k characters of those and the reports of earlier steps can be longer.
		// Writing to a Pi that failed to start is an error of its own, which the exit code already covers
		child.stdin.on("error", () => {}).end(prompt);
		let report = "";
		let error = "";
		let stderr = "";
		let pending = "";
		child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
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
		const code = await new Promise<number | null>((resolve) => child.on("close", resolve).on("error", () => resolve(null)));
		const failed = code !== 0 || !report || !!error;
		const text = failed ? `The agent failed (exit ${code}${entry.controller.signal.aborted ? ", stopped" : ""}): ${(error || stderr || report).trim().slice(-800)}` : report;
		return { id, text, failed };
	}

	// Runs a step's check in the same shell as Pi's bash, and gives its output when it fails
	async function failing(command: string, cwd: string, signal: AbortSignal) {
		const { shellPath, shellCommandPrefix } = pi.getSettings();
		let output = "";
		let ending: string;
		try {
			const { exitCode } = await createLocalBashOperations({ shellPath }).exec(shellCommandPrefix ? `${shellCommandPrefix}\n${command}` : command, cwd, { onData: (data) => (output = (output + data).slice(-6000)), signal, timeout: CHECK_TIMEOUT_S });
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
			// The same way Pi puts in a skill that you start a prompt with
			return `<skill name="${skill}" location="${path}">\nReferences are relative to ${dirname(path)}.\n\n${stripFrontmatter(readFileSync(path, "utf8")).trim()}\n</skill>`;
		});
		const copy = step.worktree ? await openWorktree(shared ?? ctx.cwd) : undefined;
		const cwd = copy?.cwd ?? (step.worktree === false ? undefined : shared) ?? ctx.cwd;
		if (used.length) prompt += `\n\nFollow ${used.length > 1 ? "these skills" : "this skill"} for it:\n\n${used.join("\n\n")}`;
		if (cwd !== ctx.cwd) prompt += `\n\nYou're working in your own copy of the repo, in ${cwd}. Only change files there, also when something above mentions them in ${ctx.cwd}. Your changes are saved for you when you're done, so only commit or push them if your task says so.`;
		const options = {
			cwd,
			model: step.model,
			step: name,
			// A copied session keeps its tools, so a step that goes on from a read-only one couldn't edit. Pi keeps MCP tools anyway
			tools: step.tools ?? (session ? pi.getActiveTools().filter((tool) => tool !== "agent" && !tool.startsWith("mcp__")).join(",") : undefined),
			// The copy is a new folder to Pi, but it's the same project
			approve: cwd !== ctx.cwd && ctx.isProjectTrusted(),
		};
		let result = await run(entry, prompt, { ...options, fork: session ?? (step.context === "fork" ? conversation : undefined) });
		for (let fixes = 0; step.check && !result.failed; fixes++) {
			entry.activity.push(`${name ? `${name}: ` : ""}check: ${step.check}`);
			const output = await failing(step.check, cwd, signal);
			if (output === undefined) {
				result.text += `\n\n\`${step.check}\` passes.`;
				break;
			}
			if (fixes === FIXES || signal.aborted) result = { ...result, failed: true, text: `${result.text}\n\n\`${step.check}\` still fails:\n\n${output}` };
			else result = await run(entry, `\`${step.check}\` has to pass before you're done, but it fails:\n\n${output}\n\nFix the cause, not the check. Then give your whole report again.`, { ...options, resume: result.id });
		}
		return copy ? { ...result, text: `${result.text}\n\n${(await copy.close(branchOf(agent ?? "", name, result.id.slice(0, 8)))).text}` } : result;
	}

	// A report as a row like pi-polish's tool rows, with the text under it as markdown
	pi.registerMessageRenderer("subagent", (message, { expanded }, theme) => {
		const d = message.details as { id?: string; sessions?: { name?: string; id: string }[]; label: string; text: string; failed: boolean; time: string; saved?: Saved };
		const paused = !!d.saved && !d.failed;
		const text = new Markdown(d.text, 0, 0, getMarkdownTheme());
		return {
			invalidate() {},
			render: (width: number) => [
				truncateToWidth(theme.fg(d.failed ? "error" : paused ? "warning" : "success", "● ") + theme.fg("toolTitle", d.label) + theme.fg("dim", ` · ${d.failed ? "failed" : paused ? "paused" : "done"} in ${d.time}`), width),
				...text.render(Math.max(10, width - 4)).map((line, i) => (i === 0 ? theme.fg("dim", "  └ ") : "    ") + line),
				...(d.saved ? ["", truncateToWidth(theme.fg("dim", `    /agent --continue ${d.failed ? "tries again from the step that failed" : "goes on"}, with anything you want to say after it`), width)] : []),
				// The commands that open its sessions, shown with ctrl+o. Reports from before agents had steps have one id
				...(expanded ? (d.sessions ?? [{ id: d.id, name: undefined }]).map(({ name, id }) => theme.fg("dim", `    pi --session ${id}${name ? ` · ${name}` : ""}`)) : []),
			],
		};
	});

	function sendReport(id: string, label: string, { text, state, sessions, saved, time }: Pick<Awaited<ReturnType<typeof runSteps>>, "text" | "state" | "sessions"> & { saved?: Saved; time: string }) {
		// After a reload there's a new copy of this extension, and Pi no longer takes messages from this one
		if (stopped) return;
		continuing.delete(id);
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
				content: `${label} ${next}:\n\n${text}${saved ? "\n\n(the user can let it go on with /agent --continue, with anything they want to say after it)" : ""}${sessions.length ? `\n\n(the user can open its session${sessions.length > 1 ? "s" : ""} with ${sessions.map(({ name, id }) => `pi --session ${id}${name ? ` for ${name}` : ""}`).join(", ")})` : ""}`,
				details: { run: id, sessions, label, text, failed, time, saved },
			},
			// Pi answers the report even when it was idle, so the report doesn't wait for the next prompt
			{ deliverAs: "steer", triggerTurn: true },
		);
	}

	// The runs that paused or failed and haven't gone on since, newest first
	const continuing = new Set<string>();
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
			for (let flag; (flag = /^(?:--model\s+(\S+)|--fork|--continue)(?:\s+|$)/.exec(args)); args = args.slice(flag[0].length)) {
				if (flag[1]) model = flag[1];
				else if (flag[0].startsWith("--continue")) continues = true;
				else forked = true;
			}
			let saved: Saved | undefined;
			if (continues) {
				const waiting = stoppedRuns(ctx);
				const name = args.split(/\s+/)[0];
				const match = waiting.find((run) => run.args.split(/\s+/)[0] === name);
				saved = match ?? waiting[0];
				if (!saved) return ctx.ui.notify("No agent is waiting to continue", "info");
				const says = match ? args.slice(name.length).trim() : args;
				if (says) saved = { ...saved, reports: [...saved.reports, { id: "", name: "you", said: true, text: says, failed: false, before: saved.reports.length }] };
				({ args, forked } = saved);
				model ??= saved.model;
			}
			const [first = "", ...rest] = args.split(/\s+/);
			if (!first) {
				const list = agents().map((agent) => `${agent.name}${agent.description ? ` · ${agent.description}` : ""}`);
				return ctx.ui.notify(list.length ? `Agents:\n${list.join("\n")}` : `No agents yet: add a markdown file to ${join(getAgentDir(), "agents")}`, "info");
			}
			const agent = agents().find((agent) => agent.name === first);
			if (saved && !agent?.steps && !agent?.error) return ctx.ui.notify(`${first} no longer has steps to continue`, "error");
			if (agent?.error) return ctx.ui.notify(agent.error, "error");
			const current = ctx.model && `${ctx.model.provider}/${ctx.model.id}`;
			const label = agent ? named(args) : prompted(args);
			// A plain prompt or an agent without steps runs as one step without a name
			const input = rest.join(" ");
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
			if (!conversation && all.some((step) => step.context === "fork")) return ctx.ui.notify(`${label} starts from this conversation, which isn't saved`, "warning");
			// Pi leaves out a tool it doesn't know without a word, so a typo would give an agent without tools
			const known = new Set(pi.getAllTools().map((tool) => tool.name));
			const typo = all.flatMap((step) => step.tools?.split(",") ?? []).filter(Boolean).find((tool) => !/[*]|^[+-]?mcp__/.test(tool) && !known.has(tool.replace(/^[+-]/, "")));
			if (typo) return ctx.ui.notify(`${label} can't start: there's no tool called ${typo}`, "error");

			const skills = new Map(pi.getCommands().flatMap(({ source, name, sourceInfo }) => (source === "skill" ? [[name.replace(/^skill:/, ""), sourceInfo.path] as const] : [])));
			const missing = all.flatMap((step) => step.skills?.split(",") ?? []).filter(Boolean).find((skill) => !skills.has(skill));
			if (missing) return ctx.ui.notify(`${label} can't start: there's no skill called ${missing}`, "error");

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
					async (step, name, prompt, session) => {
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
			void track(label, work).then((report) => sendReport(id, label, report)).catch((error) => {
				// Or it would take Pi down with it
				continuing.delete(id);
				if (!stopped) ctx.ui.notify(`${label} stopped with an error: ${error.message}`, "error");
			});
		},
	});

	// Prompt templates can hand work to agents with this tool. It's off unless a command or prompt template started
	// the run, so Pi never starts agents on its own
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

	pi.on("session_shutdown", async () => {
		stopped = true;
		for (const run of runs) run.controller.abort();
		clearInterval(ticker);
		// Quitting and reloading wait for them to stop, which includes saving what they changed
		if (runs.size) await Promise.race([Promise.allSettled([...runs].map((run) => run.done)), new Promise((resolve) => setTimeout(resolve, STOP_MS).unref())]);
	});
}
