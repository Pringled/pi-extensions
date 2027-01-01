import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { normalizeContext } from "@earendil-works/pi-ai";
import { convertToLlm, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, type TuiMouseEvent, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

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

// Cost is what Pi's model calls toward the goal cost in dollars, turns counts the checks that sent Pi back to work, and
// since is when the goal was set, and warned whether Pi was told to wrap up
type Goal = { condition: string; turns: number; maxTurns?: number; cost: number; maxCost?: number; since: number; maxTime?: number; warned?: boolean };

// Checks that may send Pi back before the goal stops, unless /goal --turns or settings.json's "goal": { "maxTurns": ... }
// says otherwise. A backstop for a goal that has no cost or time limit and keeps being judged unmet
const MAX_TURNS = 20;
// Share of a cost or time limit at which Pi is told once to wrap up, so a goal that stops at its limit leaves the work saved
const WRAP_UP = 0.9;

// 8h, 90m or 1.5h, in ms
const time = (text: string) => {
	const match = /^(\d+(?:\.\d+)?)([hm])$/i.exec(text);
	return match ? Math.round(Number(match[1]) * (match[2].toLowerCase() === "h" ? 3_600_000 : 60_000)) : undefined;
};
const clock = (ms: number) => {
	const m = Math.floor(ms / 60_000);
	return m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? `${m % 60}m` : ""}` : `${m}m`;
};

const judgePrompt = (condition: string) =>
	`[Goal check] The user set this goal for the work in this conversation: "${condition}". The user's later messages count too, where they add to it or change it. Judge only from what the conversation shows, such as commands that were run and their output, not from what the assistant says it did or says is left to try. Open items on the assistant's task list are unfinished work. Check the outcome the goal asks for, using the latest evidence: instructions about how to do the work aren't part of the check, since earlier steps may have been summarized away, but what the user said about when to stop is. A goal to keep going until nothing more can be tried isn't met because the assistant has run out of ideas: there are always more to find, such as related work to search for or approaches from neighbouring problems. Has the goal been met? Reply with one of these on the first line, then one or two plain sentences: MET, with the evidence in one short sentence of at most 15 words; NOT MET, with what's still missing or failing, or for such an open-ended goal the directions not yet tried, so the assistant knows what to do next; or STUCK, if the work can't go on without the user, such as a decision only they can make or access the assistant doesn't have, with what's needed from them. A target the assistant argues is out of reach is NOT MET, with the directions not yet tried, since such an argument is often wrong.`;
// Runs in a row without a single tool call before the goal pauses, since Pi is then talking rather than working
const QUIET_RUNS = 3;
// Waits before trying a failed check again
const RETRY_DELAYS = [10_000, 30_000, 90_000];
// How providers say that the usage has run out, such as "The usage limit has been reached" or "429 quota exceeded", and how
// long a goal then waits between tries
const USAGE_LIMIT = /(usage|rate|session|daily|weekly|monthly).?limit|quota|too many requests|\b429\b/i;
const LIMIT_WAIT = 10 * 60_000;

const KEEP_WORKING = "\nKeep working toward the goal: ";

export default function (pi: ExtensionAPI) {
	let goal: Goal | undefined;
	let checking: AbortController | undefined;
	// Runs in a row in which Pi used no tools
	let quiet = 0;
	let lastRequest: AgentMessage[] | undefined;
	let lastReply: AgentMessage | undefined;

	// pi-heads-up leaves its second look to the goal check while a goal is active
	(globalThis as any)[Symbol.for("pi-goal-loop.active")] = () => Boolean(goal);

	// Local models and some subscriptions have no price, so their cost stays at 0
	const free = (ctx: ExtensionContext) => !ctx.model?.cost?.input && !ctx.model?.cost?.output;
	// Looked up each time, since a cost limit no longer stops the goal once you switch to a model without a price
	const maxTurns = (g: Goal, ctx: ExtensionContext) => {
		const n = (pi.getSettings() as { goal?: { maxTurns?: unknown } }).goal?.maxTurns;
		return g.maxTurns ?? (typeof n === "number" && n > 0 ? n : g.maxTime || (g.maxCost && !free(ctx)) ? Infinity : MAX_TURNS);
	};
	// Off unless settings.json sets "goal": { "retryOnUsageLimit": true }, since Pi then goes on by itself, maybe hours later
	const waitsFor = (error: string | undefined) =>
		(pi.getSettings() as { goal?: { retryOnUsageLimit?: unknown } }).goal?.retryOnUsageLimit === true && USAGE_LIMIT.test(error ?? "");
	const elapsed = (g: Goal) => Date.now() - g.since;
	const dollars = (n: number) => `$${n < 10 ? n.toFixed(2) : Math.round(n)}`;
	// Cost and time, each out of its limit when one is set. The cost only shows when the model has a price
	const usage = (g: Goal) =>
		`${g.cost || g.maxCost ? `${dollars(g.cost)}${g.maxCost ? `/${dollars(g.maxCost)}` : ""} · ` : ""}${clock(elapsed(g))}${g.maxTime ? `/${clock(g.maxTime)}` : ""}`;
	// The limit the goal has reached, if any
	const limit = (g: Goal, ctx: ExtensionContext) =>
		g.maxCost && g.cost >= g.maxCost ? "its cost limit" : g.maxTime && elapsed(g) >= g.maxTime ? "its time limit" : g.turns >= maxTurns(g, ctx) ? `${g.turns} ${g.turns === 1 ? "check" : "checks"}` : undefined;
	// The limit the goal is close to, if any
	const near = (g: Goal) => (g.maxCost && g.cost >= WRAP_UP * g.maxCost ? "cost" : g.maxTime && elapsed(g) >= WRAP_UP * g.maxTime ? "time" : undefined);
	// pi-tasklist shows the goal on its card
	(globalThis as any)[Symbol.for("pi-goal-loop.goal")] = () => goal && { condition: goal.condition, usage: usage(goal) };
	// One line above the input while a goal is set: the goal, then its usage, or what it's waiting on. A click unfolds the
	// whole goal under it, and another folds it again
	let unfolded = false;
	const status = (ctx: ExtensionContext, phase?: "checking" | "paused" | "waiting") => {
		if (ctx.mode !== "tui") return;
		const shown = goal;
		if (!shown) return setWidgetInOrder(ctx.ui, "goal", undefined);
		setWidgetInOrder(ctx.ui, "goal", (tui, theme) => ({
			invalidate() {},
			handleMouse(event: { type: string; button?: string }) {
				if (event.type !== "click" || event.button !== "left") return undefined;
				unfolded = !unfolded;
				tui.requestRender();
				return { handled: true };
			},
			render(width: number) {
				// ▸ when the goal is cut to one line, ▾ when it shows in full under it, like pi-background's jobs line. An empty
				// line below keeps it apart from the task list or the input
				const mark = theme.fg("muted", unfolded ? "▾ " : "▸ ") + theme.fg("toolTitle", "Goal");
				const right = theme.fg(phase === "paused" ? "warning" : "dim", phase === "checking" ? "checking…" : phase === "paused" ? "paused, waiting for you" : phase === "waiting" ? "usage limit, waiting for the reset" : usage(shown));
				const head = (text: string) => {
					const left = truncateToWidth(`${mark}${text}`, Math.max(0, width - visibleWidth(right) - 2), theme.fg("dim", "…"));
					return truncateToWidth(left + " ".repeat(Math.max(1, width - visibleWidth(left) - visibleWidth(right))) + right, width);
				};
				if (unfolded) {
					const full = shown.condition.split("\n").flatMap((text) => wrapTextWithAnsi(text, Math.max(10, width - 2)));
					return [head(""), ...full.map((text) => "  " + theme.fg("muted", text)), ""];
				}
				// A goal written over several lines still shows on one
				return [head(`  ${theme.fg("muted", shown.condition.replace(/\s+/g, " "))}`), ""];
			},
		}));
	};
	// Saved in the session, so the goal comes back with /resume and follows /tree
	const save = (ctx: ExtensionContext, next: Goal | undefined) => {
		goal = next;
		// A copy, since the cost on the live goal keeps counting
		pi.appendEntry("goal", next ? { ...next } : null);
		status(ctx);
	};
	const say = (content: string, details: { kind: "set" | "continue" | "met" | "stopped" }, triggerTurn = false) =>
		pi.sendMessage({ customType: "goal", content, display: true, details }, { triggerTurn });

	pi.registerMessageRenderer("goal", (message, { expanded }, theme) => {
		let isOpen = expanded;
		return {
			invalidate() {},
			render(width: number) {
				const { kind } = (message.details ?? {}) as { kind?: string };
				// The goal itself is above the input, so sending Pi back to work only shows why until a click or ctrl+o
				const said = isOpen ? String(message.content) : String(message.content).split(KEEP_WORKING)[0];
				const content = said.replace(/\*\*(.+?)\*\*/g, (_, bold: string) => theme.bold(bold));
				// The label up to the first colon stands out, the rest is softer, in the same columns as pi-heads-up's note
				const cut = Math.max(0, content.indexOf(":"));
				const label = `${(kind === "continue" ? content.slice(0, cut).replace("Goal not met yet", "Goal unmet") : content.slice(0, cut)).padEnd(11)} `;
				const color = kind === "met" ? "success" : kind === "stopped" ? "warning" : "toolTitle";
				const indent = label.length > 12 ? 2 : label.length + 2;
				const text = theme.fg("muted", content.slice(cut).replace(/^:\s*/, ""));
				if (indent === 2) return wrapTextWithAnsi(theme.fg(color, label) + text, Math.max(10, width - 2)).map((line) => `  ${line}`);
				return wrapTextWithAnsi(text, Math.max(10, width - indent)).map((line, i) => (i ? " ".repeat(indent) : `  ${theme.fg(color, label)}`) + line);
			},
			handleMouse(event: TuiMouseEvent) {
				if (event.type !== "click" || event.button !== "left" || !String(message.content).includes(KEEP_WORKING)) return undefined;
				isOpen = !isOpen;
				return { handled: true };
			},
		};
	});

	// pi-background wakes Pi when a job ends, and pi-custom-agents when an agent reports, so the check waits for that
	let waiting = false;
	const waits = () => (waiting = ["pi-background.running", "pi-custom-agents.running"].some((name) => (globalThis as any)[Symbol.for(name)]?.()));

	// A check still running when Pi reloads can't answer to the session it was started in, so the new copy runs it again. One
	// that waits for an agent is run too, since a reload stops the agent without a report
	const RECHECK = Symbol.for("pi-goal-loop.recheck");
	pi.on("session_shutdown", async (event) => {
		if ((waiting || (checking && !checking.signal.aborted)) && event.reason === "reload") (globalThis as any)[RECHECK] = true;
		checking?.abort();
	});
	const restore = async (event: { type: string; reason?: string }, ctx: ExtensionContext) => {
		checking?.abort();
		goal = undefined;
		quiet = 0;
		paused = false;
		lastRequest = undefined;
		lastReply = undefined;
		const recheck = event.reason === "reload" && (globalThis as any)[RECHECK] === true;
		delete (globalThis as any)[RECHECK];
		// A background agent started from a copy of this session inherits its goal, and must not be sent back to work on it
		if (!ctx.hasUI) return;
		for (const entry of ctx.sessionManager.getBranch()) if (entry.type === "custom" && entry.customType === "goal") goal = (entry.data as Goal | null) ?? undefined;
		// A goal saved by an earlier version, which counted tokens instead, counts cost and time from now
		if (goal) {
			goal.cost ??= 0;
			goal.since ??= Date.now();
		}
		status(ctx);
		if (recheck && goal && !waits()) start(ctx, goal);
	};
	pi.on("session_start", restore);
	pi.on("session_tree", restore);

	pi.registerCommand("goal", {
		description: "Keep Pi working until a condition is met: /goal [--cost 10] [--time 8h] <condition>, /goal to see it, /goal clear to stop",
		handler: async (args, ctx) => {
			let condition = args.trim();
			const limits: { turns?: number; time?: number; cost?: number } = {};
			for (let flag; (flag = /^--(turns|tokens|time|cost)\s+(\S+)\s*/.exec(condition)); condition = condition.slice(flag[0].length)) {
				if (flag[1] === "tokens") return ctx.ui.notify("--tokens was replaced by --cost and --time, such as --cost 10 --time 8h.", "error");
				const name = flag[1] as "turns" | "time" | "cost";
				const n = name === "time" ? time(flag[2]) : Number(flag[2].replace(/^\$/, "")) || undefined;
				if (!n || n < 0 || (name === "turns" && !Number.isInteger(n))) {
					const example = { time: "hours or minutes, such as 8h or 90m", cost: "dollars, such as 10", turns: "a whole number, such as 50" }[name];
					return ctx.ui.notify(`--${name} takes ${example}.`, "error");
				}
				limits[name] = n;
			}
			if (!condition) return ctx.ui.notify(goal ? `Goal: ${goal.condition} (${usage(goal)})` : "No goal set. Use /goal <condition>.", "info");
			if (condition === "clear") {
				checking?.abort();
				if (goal) save(ctx, undefined);
				return ctx.ui.notify("Goal cleared.", "info");
			}
			quiet = 0;
			paused = false;
			unfolded = false;
			if (limits.cost && ctx.model && free(ctx)) ctx.ui.notify(`${ctx.model.id} has no price, so --cost won't stop the goal; use --time.`, "warning");
			save(ctx, { condition, turns: 0, maxTurns: limits.turns, cost: 0, maxCost: limits.cost, since: Date.now(), maxTime: limits.time });
			say(`Goal: ${condition}`, { kind: "set" }, true);
		},
	});

	const spend = (u: { cost?: { total: number } } | undefined) => {
		if (goal && u?.cost) goal.cost += u.cost.total;
	};
	pi.on("message_end", async (event, ctx) => {
		if (!goal || event.message.role !== "assistant") return;
		spend(event.message.usage);
		status(ctx);
	});

	const judge = async (ctx: ExtensionContext, condition: string, signal: AbortSignal) => {
		// Your current model unless settings.json sets "goal": { "checkModel": "provider/model" }, such as a cheaper or more careful one
		const setting = (pi.getSettings() as { goal?: { checkModel?: unknown } }).goal?.checkModel;
		const [provider, ...id] = typeof setting === "string" ? setting.split("/") : [];
		// After a run that hit the usage limit, the check is on that run's model, so an answer means Pi can go on
		const limited = lastReply?.role === "assistant" && waitsFor(lastReply.errorMessage);
		const model = (!limited && provider && ctx.modelRegistry.find(provider, id.join("/"))) || ctx.model!;
		const level = pi.getThinkingLevel();
		const ask: AgentMessage = { role: "user", content: [{ type: "text", text: judgePrompt(condition) }], timestamp: Date.now() };
		const messages = lastRequest && lastReply ? [...lastRequest, lastReply, ask] : [...ctx.sessionManager.buildSessionProjection().messages, ask];
		// The conversation as Pi last sent it, at the same thinking level, so on Pi's own model the check reuses its prompt cache
		const answer = await ctx.modelRegistry
			.streamSimple(model, normalizeContext({ messages: convertToLlm(messages) }), {
				reasoning: model.reasoning && level !== "off" ? level : undefined,
				maxTokens: 2000,
				sessionId: ctx.sessionManager.getSessionId(),
				signal,
			})
			.result();
		spend(answer.usage);
		if (answer.stopReason !== "stop") throw new Error(answer.errorMessage ?? "The goal check failed");
		const text = answer.content.map((part) => (part.type === "text" ? part.text : "")).join("").trim();
		const verdict = /^\W*(NOT MET|MET|STUCK)\b[\s:.,—–-]*/i.exec(text);
		return { verdict: verdict?.[1].toUpperCase() ?? "NOT MET", reason: (verdict ? text.slice(verdict[0].length) : text).replace(/`/g, "").replace(/\s+/g, " ").trim() };
	};

	// A new run, such as the user's next message, makes a check still in flight out of date: that run's own end is checked
	// instead. A continuation the goal sent itself starts only after its check is done, so aborting it then changes nothing
	pi.on("agent_start", async (_event, ctx) => {
		waiting = false;
		checking?.abort();
		status(ctx);
	});
	// The messages pi last sent, so the check starts with the same prefix and reuses its prompt cache
	pi.on("context_with_system", async (event) => {
		lastRequest = event.messages;
	});
	// A message from the user steers the work, so the count of runs without tools starts again. Only runs the goal started
	// count: one woken by something else, such as a pi-background job ending, may rightly just report without tools
	let started = false;
	pi.on("before_agent_start", async (event) => {
		if (event.messageType === "user") quiet = 0;
		started = event.messageType === "custom" && event.message.customType === "goal";
	});
	pi.on("agent_end", async (event, ctx) => {
		lastReply = event.messages.at(-1);
		if (!goal) return;
		// Saved after every run, so the cost so far survives a crash or a restart
		save(ctx, goal);
		if (!started) return;
		const worked = event.messages.some((m) => m.role === "assistant" && m.content.some((part) => part.type === "toolCall"));
		quiet = worked ? 0 : quiet + 1;
	});
	// Paused, the goal stays set and is checked again after the user's next message, not after a job or an agent wakes Pi
	let paused = false;
	pi.on("input", async (event) => {
		if (event.source !== "extension") paused = false;
	});
	const pause = (ctx: ExtensionContext, why: string) => {
		quiet = 0;
		paused = true;
		// Saved with the cost so far, so a limit still holds after /resume
		if (goal) save(ctx, goal);
		status(ctx, "paused");
		say(`Goal paused: ${why} Reply to carry on, or /goal clear to drop it.`, { kind: "stopped" });
	};

	// A rate limit or a dropped connection shouldn't end a run nobody is watching, so the check is tried again a few times
	const retried = async <T>(run: () => Promise<T>, signal: AbortSignal) => {
		for (let attempt = 0; ; attempt++) {
			try {
				return await run();
			} catch (error) {
				if (signal.aborted || attempt >= RETRY_DELAYS.length) throw error;
				await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS[attempt]));
				if (signal.aborted) throw error;
			}
		}
	};

	const check = async (ctx: ExtensionContext, current: Goal, signal: AbortSignal) => {
		let reason: string;
		try {
			const verdict = await retried(() => judge(ctx, current.condition, signal), signal);
			if (signal.aborted || goal !== current) return;
			if (verdict.verdict === "MET") {
				save(ctx, undefined);
				return say(`Goal met: ${verdict.reason || current.condition}`, { kind: "met" });
			}
			if (verdict.verdict === "STUCK") return pause(ctx, verdict.reason);
			reason = verdict.reason;
		} catch (error) {
			if (signal.aborted || goal !== current) return;
			if (waitsFor((error as Error).message)) {
				status(ctx, "waiting");
				await new Promise((resolve) => setTimeout(resolve, LIMIT_WAIT).unref());
				return signal.aborted || goal !== current ? undefined : next(ctx, current);
			}
			const { message } = error as Error;
			const again = /try again in ~?\d+ ?\w+/i.exec(message)?.[0].toLowerCase();
			return pause(ctx, USAGE_LIMIT.test(message) ? `the usage limit was reached${again ? `, ${again}` : ""}.` : `the check failed (${message}).`);
		}
		save(ctx, { ...current, turns: current.turns + 1 });
		say(`Goal not met yet: ${reason}${KEEP_WORKING}${current.condition}`, { kind: "continue" }, true);
	};
	function start(ctx: ExtensionContext, current: Goal) {
		checking?.abort();
		const controller = new AbortController();
		checking = controller;
		status(ctx, "checking");
		void check(ctx, current, controller.signal).finally(() => {
			if (checking === controller) checking = undefined;
		});
	}

	// Once Pi has fully stopped, check the goal and send it back to work if it isn't met
	pi.on("agent_settled", async (event, ctx) => {
		// Escape hands control back to the user; the goal is checked again after their next message
		if (!goal || !ctx.model || ctx.hasPendingMessages()) return;
		if (event.aborted) paused = true;
		if (paused) return status(ctx, "paused");
		next(ctx, goal);
	});
	function next(ctx: ExtensionContext, current: Goal) {
		// Before waiting for jobs, since Pi may keep one running all the time. Jobs still running carry on, but Pi isn't sent back
		const hit = limit(current, ctx);
		if (hit) {
			save(ctx, undefined);
			return say(`Goal stopped at ${hit} (${usage(current)}) without being met: ${current.condition}`, { kind: "stopped" });
		}
		// Once, so Pi can save and write up its work before the goal stops
		const close = !current.warned && near(current);
		if (close) {
			save(ctx, { ...current, warned: true });
			return say(`Goal near its ${close} limit (${usage(current)}): wrap up. Commit the work and write down the results and what's left, since the goal stops at the limit.`, { kind: "continue" }, true);
		}
		if (waits()) return;

		if (quiet >= QUIET_RUNS) return pause(ctx, `Pi used no tools in its last ${quiet} turns.`);

		// Not awaited: Pi holds back the user's next message until every agent_settled handler returns
		start(ctx, current);
	}
}
