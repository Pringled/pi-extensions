import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { Key, matchesKey, truncateToWidth, type TuiMouseEvent, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { Type } from "typebox";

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

// result is what a finished item showed, such as a score, so the list doubles as a log of what was tried
type Todo = { content: string; status: "pending" | "in_progress" | "completed"; result?: string };

const MARKS = { completed: "✓", in_progress: "◐", pending: "○" };

// Numbered, so Pi can change an item by its number. A long goal can finish over a hundred items, so Pi sees only the
// last few finished ones, which keeps every request and todo result short
const SHOWN_DONE = 5;
const describe = (todos: Todo[]) => {
	const hidden = new Set(todos.filter((todo) => todo.status === "completed").slice(0, -SHOWN_DONE));
	const lines = todos.flatMap((todo, i) =>
		hidden.has(todo) ? [] : [`${i + 1}. ${MARKS[todo.status]} ${todo.content}${todo.status === "in_progress" ? " (in progress)" : ""}${todo.result ? ` → ${todo.result}` : ""}`],
	);
	return (hidden.size ? `${hidden.size} earlier finished items not shown\n` : "") + lines.join("\n");
};
const open = (todos: Todo[]) => todos.some((todo) => todo.status !== "completed");
const progress = (todos: Todo[]) => `${todos.filter((todo) => todo.status === "completed").length}/${todos.length}`;
const current = (todos: Todo[]) => todos.find((todo) => todo.status === "in_progress")?.content;

const BAR = 16;
// A long goal, such as one with a list of ideas, is cut to the height of the list beside it, but never below this many
// lines; the goal line above the input unfolds all of it
const GOAL_LINES = 4;
// A list Pi hasn't touched for this many prompts is left over from earlier work, so it goes
const STALE_PROMPTS = 2;

// The time since the item in progress started, once it's a minute
const minutes = (since?: number) => (since && Date.now() - since >= 60_000 ? ` · ${Math.floor((Date.now() - since) / 60_000)}m` : "");

// Pending items shown after the ones in progress; the rest fold into "N more"
const PENDING_SHOWN = 3;

// One line per item, with which fold it belongs to. Unless unfolded, done items fold into a count and pending ones past the
// first few into another
function items(theme: Theme, todos: Todo[], width: number, since?: number, unfolded = { done: true, more: true }) {
	const done = todos.filter((todo) => todo.status === "completed");
	const pending = todos.filter((todo) => todo.status === "pending");
	const more = unfolded.more ? 0 : Math.max(0, pending.length - PENDING_SHOWN);
	const rows: { text: string; fold?: "done" | "more" }[] = [
		...(unfolded.done ? done.map((todo) => ({ text: `${theme.fg("success", MARKS.completed)} ${theme.fg("dim", theme.strikethrough(todo.content))}`, fold: "done" as const })) : done.length ? [{ text: theme.fg("dim", `${MARKS.completed} ${done.length} done`), fold: "done" as const }] : []),
		...todos.filter((todo) => todo.status === "in_progress").map((todo) => ({ text: `${theme.fg("warning", MARKS.in_progress)} ${theme.bold(todo.content)}${theme.fg("dim", minutes(since))}` })),
		...pending.slice(0, pending.length - more).map((todo, i) => ({ text: `${theme.fg("dim", MARKS.pending)} ${todo.content}`, fold: i >= PENDING_SHOWN && pending.length > PENDING_SHOWN ? ("more" as const) : undefined })),
		...(more ? [{ text: theme.fg("dim", `${MARKS.pending} ${more} more`), fold: "more" as const }] : []),
	];
	return rows.map((row, i) => ({ ...row, text: truncateToWidth(theme.fg("dim", i === rows.length - 1 ? "  └ " : "  ├ ") + row.text, width) }));
}

function heading(theme: Theme, todos: Todo[]) {
	const done = todos.filter((todo) => todo.status === "completed").length;
	const filled = Math.round((done / Math.max(1, todos.length)) * BAR);
	const bar = theme.fg("success", "━".repeat(filled)) + theme.fg("dim", "─".repeat(BAR - filled));
	return `${theme.fg(done === todos.length ? "success" : "accent", "● ")}${theme.fg("toolTitle", "Tasks")} ${bar} ${theme.fg("dim", `${done}/${todos.length}`)}`;
}

// The size switch at the end of the heading: − folds the list into one line, ≡ shows it, and □ opens the card, with the
// current size highlighted. A finished list has only the card. Each button knows how far from the right edge it ends, for clicks
const SIZES = [
	{ name: "folded", label: " − " },
	{ name: "list", label: " ≡ " },
	{ name: "card", label: " □ " },
] as const;
function buttons(theme: Theme, sizes: readonly (typeof SIZES)[number][], current: string) {
	let end = 0;
	return [...sizes]
		.reverse()
		.map(({ name, label }) => {
			const button = { name, text: name === current ? theme.inverse(theme.fg("accent", label)) : theme.fg("accent", label), width: visibleWidth(label), end: end + visibleWidth(label) };
			end = button.end + 1;
			return button;
		})
		.reverse();
}
const switchFor = (theme: Theme, open: boolean, current: string) => buttons(theme, open ? SIZES : SIZES.slice(2), current);

// Items, results and the goal may run over several lines
const lines = (text: string, width: number) => text.split("\n").flatMap((line) => wrapTextWithAnsi(line, Math.max(10, width)));

type Section = { title: string; text: string; foot?: string; cut?: boolean };

// Keeps the first n lines, with an ellipsis on the last one if any were left out
const cutTo = (body: string[], n: number, room: number) =>
	body.length <= n ? body : n <= 0 ? [] : [...body.slice(0, n - 1), `${truncateToWidth(body[n - 1], Math.max(1, room - 1), "")}…`];

// The card: every item with its result on the left, and beside it the goal, if pi-goal-loop has one set. In a narrow
// terminal it goes above the list instead
function card(theme: Theme, todos: Todo[], sections: Section[], width: number, since?: number) {
	const wide = sections.length > 0 && width >= 80;
	const left = wide ? Math.floor(width * 0.52) : width;
	const list = todos.flatMap((todo) => {
		const mark = todo.status === "completed" ? theme.fg("success", MARKS.completed) : todo.status === "in_progress" ? theme.fg("warning", MARKS.in_progress) : theme.fg("dim", MARKS.pending);
		const text = todo.status === "in_progress" ? theme.bold(todo.content) + theme.fg("dim", minutes(since)) : todo.status === "completed" ? todo.content : theme.fg("muted", todo.content);
		return [
			...lines(text, left - 4).map((line, i) => (i ? "   " : ` ${mark} `) + line),
			...(todo.result ? lines(todo.result, left - 6).map((line) => "     " + theme.fg("dim", line)) : []),
		];
	});
	const side = (room: number, fit: number) =>
		sections.flatMap(({ title, text, foot, cut }, i) => {
			const body = lines(text, room);
			const shown = [...(cut ? cutTo(body, fit, room) : body), ...(foot ? [foot] : [])];
			return [...(i ? [""] : []), theme.fg("toolTitle", title), ...shown.map((line) => theme.fg("muted", line))];
		});
	if (!wide) return sections.length ? [...side(width - 2, GOAL_LINES).map((line) => " " + line), "", ...list] : list;
	// Beside the list, a cut section gets the rows the other sections leave free
	const room = width - left - 3;
	const right = side(room, Math.max(GOAL_LINES, list.length - side(room, 0).length));
	return Array.from({ length: Math.max(list.length, right.length) }, (_, i) => {
		const row = truncateToWidth(list[i] ?? "", left);
		// Reset, so a bold item wrapped over lines doesn't carry into the right column
		return `${row}\x1b[0m${" ".repeat(Math.max(0, left - visibleWidth(row)))}${theme.fg("borderMuted", "│ ")}${right[i] ?? ""}`;
	});
}

export default function (pi: ExtensionAPI) {
	let todos: Todo[] = [];
	// When the item in progress started, for its timer
	let since: number | undefined;
	let collapsed = false;
	let unfolded = { done: false, more: false };
	// With one of pi-polish's looks, the list is one line until a click opens it
	const look = () => Boolean((globalThis as any)[Symbol.for("pi-polish.look")]);
	let opened = false;
	// Prompts since Pi last wrote the list
	let untouched = 0;
	// Whether Pi's last response was only todo calls, which costs a whole request for a small update
	let alone = false;
	pi.on("message_end", async (event) => {
		if (event.message.role !== "assistant") return;
		const calls = event.message.content.filter((part) => part.type === "toolCall");
		alone = calls.length > 0 && calls.every((part) => part.name === "todo");
	});

	const set = (next: Todo[], at = Date.now()) => {
		if (current(next) !== current(todos)) since = current(next) ? at : undefined;
		todos = next;
	};

	// While pi-goal-loop has a goal set, the list is the plan for it: the user's questions in between don't make it stale,
	// and a finished list stays as the record of what was tried until Pi adds the next items
	const goalSet = () => Boolean((globalThis as any)[Symbol.for("pi-goal-loop.active")]?.());
	// pi-goal-loop's goal, if one is set, with its cost and time so far
	const goal = () => (globalThis as any)[Symbol.for("pi-goal-loop.goal")]?.() as { condition: string; usage: string } | undefined;

	// A card over the conversation until esc or a click on its title, scrolling when it's taller than the terminal allows. The
	// list above the input hides meanwhile, since the card shows all of it. Over /bg's output, esc goes back to that
	let carded = false;
	const showCard = async (ctx: ExtensionContext) => {
		if (!ctx.hasUI || carded) return;
		if (!todos.length) return ctx.ui.notify("No tasks yet.", "info");
		carded = true;
		show(ctx);
		try {
			await ctx.ui.custom<void>((tui, theme, _kb, done) => {
				let top = 0;
				let cardWidth = 100;
				// For the timer on the item in progress
				const timer = setInterval(() => tui.requestRender(), 30_000);
				const page = () => Math.max(5, Math.floor(tui.terminal.rows * 0.7) - 4);
				const scroll = (delta: number) => {
					top = Math.max(0, top + delta);
					tui.requestRender();
				};
				return {
					dispose: () => clearInterval(timer),
					invalidate() {},
					handleInput: (data: string) => {
						if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c")) || data === "q") return done();
						if (matchesKey(data, Key.up)) return scroll(-1);
						if (matchesKey(data, Key.down)) return scroll(1);
						if (matchesKey(data, Key.pageUp)) return scroll(-page());
						if (matchesKey(data, Key.pageDown)) return scroll(page());
					},
					handleMouse: (event: TuiMouseEvent) => {
						if (event.type === "wheel" && event.wheelDelta) return scroll(event.wheelDelta), { handled: true };
						if (event.type !== "click" || event.button !== "left" || event.y !== 0) return undefined;
						// The switch ends before the frame's "─╮" and a space; − and ≡ also set the list's size for when the card closes
						const button = switchFor(theme, true, "").find((b) => event.x >= cardWidth - 3 - b.end && event.x < cardWidth - 3 - b.end + b.width);
						if (button && button.name !== "card") collapsed = button.name === "folded";
						done();
						return { handled: true };
					},
					render(width: number) {
						cardWidth = width;
						const goalNow = goal();
						const sections = [...(goalNow ? [{ title: "Goal", text: goalNow.condition, foot: goalNow.usage, cut: true }] : [])];
						const inner = width - 4;
						const body = card(theme, todos, sections, inner, since);
						top = Math.min(top, Math.max(0, body.length - page()));
						const shown = body.slice(top, top + page());
						const frame = (text: string) => theme.fg("border", text);
						const row = (line: string) => frame("│ ") + truncateToWidth(line, inner) + "\x1b[0m" + " ".repeat(Math.max(0, inner - visibleWidth(line))) + frame(" │");
						const head = ` ${heading(theme, todos)} `;
						const hint = `${theme.fg("dim", body.length > page() ? ` ↑↓ ${top + 1}–${top + shown.length} of ${body.length} ·` : "")}${switchFor(theme, true, "card").map((b) => b.text).join(" ")} `;
						return [
							frame("╭─") + head + frame("─".repeat(Math.max(1, width - 4 - visibleWidth(head) - visibleWidth(hint)))) + hint + frame("─╮"),
							row(""),
							...shown.map(row),
							row(""),
							frame(`╰${"─".repeat(width - 2)}╯`),
						].map((line) => truncateToWidth(line, width));
					},
				};
			});
		} finally {
			carded = false;
			show(ctx);
		}
	};
	pi.registerCommand("tasks", { description: "Show the task list with each item's result and the goal", handler: async (_args, ctx) => showCard(ctx) });
	pi.registerShortcut(Key.alt("t"), { description: "Show the task list with each item's result and the goal", handler: (ctx) => showCard(ctx) });

	// Open, it's the list; collapsed, one line with the item in progress. Once everything is done, only the heading with
	// its full bar stays, until the run ends
	// Pi's shared ui from session_start: a shortcut such as alt+t gets a ui object of its own, and the lines' order is kept
	// on the shared one
	let ui: ExtensionContext["ui"] | undefined;
	const show = (ctx: ExtensionContext) => {
		if (ctx.mode !== "tui") return;
		if (!todos.length || carded) return setWidgetInOrder(ui ?? ctx.ui, "tasklist", undefined);
		setWidgetInOrder(ui ?? ctx.ui, "tasklist", (tui, theme) => {
			let lastWidth = 100;
			return {
				invalidate() {},
				// The size switch at the end of the heading folds the list into one line, shows it, or opens the card. "✓ N done"
				// and "○ N more" unfold what they stand for in place, and a click on one of those items folds it back
				handleMouse(event: { type: string; button?: string; x: number; y: number }) {
					if (event.type !== "click" || event.button !== "left") return undefined;
					if (event.y === 0 && look()) opened = !opened;
					else if (event.y === 0) {
						const button = switchFor(theme, open(todos), "").find((b) => event.x >= lastWidth - b.end && event.x < lastWidth - b.end + b.width);
						if (!button) return undefined;
						if (button.name === "card") void showCard(ctx);
						else collapsed = button.name === "folded";
					} else {
						const fold = (look() ? opened : !collapsed) && items(theme, todos, lastWidth, since, unfolded)[event.y - 1]?.fold;
						if (!fold) return undefined;
						unfolded = { ...unfolded, [fold]: !unfolded[fold] };
					}
					tui.requestRender();
					return { handled: true };
				},
				render(width: number) {
					lastWidth = width;
					if (look()) {
						const done = todos.filter((todo) => todo.status === "completed").length;
						const filled = Math.round((done / Math.max(1, todos.length)) * 12);
						const progress = theme.fg("muted", "━".repeat(filled)) + theme.fg("borderMuted", "━".repeat(12 - filled)) + theme.fg("dim", ` ${done}/${todos.length} tasks`);
						const title = opened ? "Tasks" : (current(todos) ?? "Tasks");
						const left = truncateToWidth(`  ${theme.fg("toolTitle", title)}${opened ? "" : theme.fg("dim", minutes(since))}`, Math.max(0, width - visibleWidth(progress) - 2));
						const line = truncateToWidth(left + " ".repeat(Math.max(1, width - visibleWidth(left) - visibleWidth(progress))) + progress, width);
						return opened ? [line, ...items(theme, todos, width, since, unfolded).map((row) => row.text)] : [line];
					}
					const now = open(todos) && collapsed ? current(todos) : undefined;
					const head = `${heading(theme, todos)}${now ? theme.fg("dim", " · ") + theme.fg("warning", MARKS.in_progress) + " " + theme.bold(now) : ""}`;
					const right = switchFor(theme, open(todos), !open(todos) ? "" : collapsed ? "folded" : "list").map((b) => b.text).join(" ");
					const left = truncateToWidth(head, Math.max(0, width - visibleWidth(right) - 2));
					const top = truncateToWidth(`${left}${" ".repeat(Math.max(1, width - visibleWidth(left) - visibleWidth(right)))}${right}`, width);
					if (!open(todos) || collapsed) return [top];
					return [top, ...items(theme, todos, width, since, unfolded).map((row) => row.text)];
				},
			};
		});
	};

	// The list is whatever the last todo call on this branch set, so it follows /tree, /fork and compaction
	const restore = async (_event: unknown, ctx: ExtensionContext) => {
		ui = ctx.ui;
		set([]);
		untouched = 0;
		// Whether pi-goal-loop's goal was still set, read from its entries since it may restore after this
		let underGoal = false;
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type === "custom" && entry.customType === "goal") underGoal = Boolean(entry.data);
			if (entry.type !== "message") continue;
			if (entry.message.role === "user") untouched++;
			if (entry.message.role === "toolResult" && entry.message.toolName === "todo" && !entry.message.isError) {
				set((entry.message.details as any)?.todos ?? todos, Date.parse(entry.timestamp));
				untouched = 0;
			}
		}
		// A finished list went away when its run ended, and one left alone for more than STALE_PROMPTS prompts at the next prompt
		if (!underGoal && (!open(todos) || untouched > STALE_PROMPTS)) set([]);
		show(ctx);
	};
	pi.on("session_start", restore);
	pi.on("session_tree", restore);

	// A list Pi has left alone for STALE_PROMPTS of the user's prompts is left over from earlier work. Only the user's
	// messages count, not runs that pi-goal-loop or a background job start, during which Pi is still on the same work
	pi.on("message_start", async (event, ctx) => {
		if (event.message.role !== "user" || goalSet()) return;
		// A finished list kept for a goal that has since been met or cleared goes too
		if (todos.length && (untouched >= STALE_PROMPTS || !open(todos))) {
			set([]);
			show(ctx);
		}
		untouched++;
	});
	// A finished list shows its full bar until Pi's reply, which sums up the work, then goes
	pi.on("agent_end", async (_event, ctx) => {
		if (!todos.length || open(todos) || goalSet()) return;
		set([]);
		show(ctx);
	});

	pi.registerTool({
		name: "todo",
		label: "Todo",
		description:
			"Keep a todo list for the current task, one item per file, module or step. Write a new list with todos. After that, change items by their number with update, take items off with remove and add new ones with add, instead of sending the list again.",
		promptSnippet: "Keep a todo list for multi-step work",
		promptGuidelines: [
			"Use todo whenever the work has 3 or more separate parts, such as several functions, files or fixes, or when the user gives you a list of things to do or asks for them one at a time. Write the list before you start. Skip it for questions and for a single change, such as fixing one bug or one test, even when that takes a few commands.",
			"Give each unit of work its own item (each file, module, bug or step), not one item that covers several, so progress shows as you go.",
			"Keep exactly one item in_progress while you work. Update the list as soon as an item is done, not several at once at the end: mark it completed and start the next one in a single update.",
			"Never spend a response on a todo call alone: make it alongside your next tool call in the same response (for example todo and bash together), since every response costs a full request.",
			"Only mark an item completed when it's really done: not while tests fail or the work is partial.",
			"When the user moves on to something else, write a new list for that, or an empty list if it doesn't need one, instead of leaving old items open.",
			"Give a finished item a result when it showed something worth keeping, such as a measurement or a test outcome, in a few words.",
		],
		parameters: Type.Object({
			todos: Type.Optional(
				Type.Array(
					Type.Object({
						content: Type.String({ description: "What to do, short and imperative" }),
						status: StringEnum(["pending", "in_progress", "completed"] as const),
						result: Type.Optional(Type.String({ description: "For a finished item, what it showed, in a few words" })),
					}),
					{ description: "A new list, which replaces the current one" },
				),
			),
			update: Type.Optional(
				Type.Array(
					Type.Object({
						item: Type.Number({ description: "The item's number on the list" }),
						status: Type.Optional(StringEnum(["pending", "in_progress", "completed"] as const)),
						result: Type.Optional(Type.String({ description: "For a finished item, what it showed, in a few words" })),
					}),
					{ description: "Changes to items on the current list" },
				),
			),
			remove: Type.Optional(Type.Array(Type.Number(), { description: "Numbers of items to take off the current list" })),
			add: Type.Optional(Type.Array(Type.String(), { description: "New items to add to the end of the current list" })),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			let next: Todo[];
			const written = params.todos as Todo[] | undefined;
			if (written) {
				// Under a goal, finished items a new list leaves out are kept, so the card still shows everything tried
				const kept = goalSet() && written.length ? todos.filter((todo) => todo.status === "completed" && !written.some((item) => item.content === todo.content)) : [];
				next = [...kept, ...written];
			} else {
				// Numbers refer to the list as it was, so items are changed and removed before new ones are added
				const wrong = [...(params.update ?? []).map((change) => change.item), ...(params.remove ?? [])].find((n) => !todos[n - 1]);
				if (wrong !== undefined) return { content: [{ type: "text", text: `There's no item ${wrong}: the list has ${todos.length}. Nothing was changed.` }], details: { todos } };
				next = todos.map((todo) => ({ ...todo }));
				for (const change of params.update ?? []) {
					const todo = next[change.item - 1];
					if (change.status) todo.status = change.status as Todo["status"];
					if (change.result) todo.result = change.result;
				}
				next = next.filter((_todo, i) => !params.remove?.includes(i + 1));
				next.push(...(params.add ?? []).map((content): Todo => ({ content, status: "pending" })));
			}
			set(next);
			untouched = 0;
			show(ctx);
			// Short, since the list comes with the next call anyway, and a result stays in every later request until compaction
			const done = todos.filter((todo) => todo.status === "completed").length;
			return { content: [{ type: "text", text: todos.length ? `Saved: ${done} of ${todos.length} done.${alone && open(todos) ? " Next time, send the update in the same response as your next tool call: a todo call on its own costs a whole request." : ""}` : "The todo list is empty." }], details: { todos } };
		},
		// The list above the input shows where Pi is, so the chat only shows updates expanded (ctrl+o): the list as it was then
		renderShell: "self",
		renderCall: () => ({ invalidate() {}, render: () => [] }),
		renderResult: (result, { expanded }, theme) => {
			const list: Todo[] = (result.details as any)?.todos ?? [];
			const now = list.find((todo) => todo.status === "in_progress");
			return {
				invalidate() {},
				render: (width: number) =>
					expanded ? [truncateToWidth(theme.fg("dim", `  Tasks ${progress(list)}${now ? ` · ${now.content}` : ""}`), width), ...items(theme, list, width).map((row) => row.text)] : [],
			};
		},
	});

	// Pi sees the open list on every call, so it keeps it up to date in long runs and after compaction has dropped the last todo call
	pi.on("context", async (event) => {
		const last = event.messages.at(-1);
		// Custom messages, such as pi-goal-loop's or a background job's, start runs too
		if ((!open(todos) && !goalSet()) || (last?.role !== "user" && last?.role !== "toolResult" && last?.role !== "custom")) return;
		// Under a goal Pi keeps a list even before it has one, and adds the next items once everything on it is done
		const text = !todos.length
			? "A goal is set and you have no todo list. Write one with the todo tool: the steps or ideas you'll work through toward the goal, so the user can follow along."
			: `Your todo list. Update it with the todo tool as soon as an item is done, and before your final answer.${open(todos) ? (goalSet() ? "" : " If the user has moved on to something else, write an empty list or a new one.") : " Everything on it is done but the goal isn't met yet: add the next steps or ideas."}\n${describe(todos)}`;
		const content = typeof last.content === "string" ? [{ type: "text" as const, text: last.content }] : last.content;
		last.content = [...content, { type: "text", text: `<todos>\n${text}\n</todos>` }];
		return { messages: event.messages };
	});
}
