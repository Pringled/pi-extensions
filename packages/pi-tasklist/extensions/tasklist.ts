import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { Type } from "typebox";

type Todo = { content: string; status: "pending" | "in_progress" | "completed" };

const MARKS = { completed: "✓", in_progress: "◐", pending: "○" };

const describe = (todos: Todo[]) => todos.map((todo) => `${MARKS[todo.status]} ${todo.content}${todo.status === "in_progress" ? " (in progress)" : ""}`).join("\n");
const open = (todos: Todo[]) => todos.some((todo) => todo.status !== "completed");
const progress = (todos: Todo[]) => `${todos.filter((todo) => todo.status === "completed").length}/${todos.length}`;
const current = (todos: Todo[]) => todos.find((todo) => todo.status === "in_progress")?.content;

const BAR = 16;
// A list Pi hasn't touched for this many prompts is left over from earlier work, so it goes
const STALE_PROMPTS = 2;

// One line per item. Unless showDone, done items fold into a count
function items(theme: Theme, todos: Todo[], width: number, since?: number, showDone = false) {
	const done = todos.filter((todo) => todo.status === "completed");
	const struck = (todo: Todo) => `${theme.fg("success", MARKS.completed)} ${theme.fg("dim", theme.strikethrough(todo.content))}`;
	const left = todos.filter((todo) => todo.status !== "completed");
	const rows = [
		...(showDone ? done.map(struck) : done.length ? [theme.fg("dim", `${MARKS.completed} ${done.length} done`)] : []),
		...left.map((todo) =>
			todo.status === "in_progress"
				? `${theme.fg("warning", MARKS.in_progress)} ${theme.bold(todo.content)}${since && Date.now() - since >= 60_000 ? theme.fg("dim", ` · ${Math.floor((Date.now() - since) / 60_000)}m`) : ""}`
				: `${theme.fg("dim", MARKS.pending)} ${todo.content}`,
		),
	];
	return rows.map((row, i) => truncateToWidth(theme.fg("dim", i === rows.length - 1 ? "  └─ " : "  ├─ ") + row, width));
}

function heading(theme: Theme, todos: Todo[]) {
	const done = todos.filter((todo) => todo.status === "completed").length;
	const filled = Math.round((done / Math.max(1, todos.length)) * BAR);
	const bar = theme.fg("success", "━".repeat(filled)) + theme.fg("dim", "─".repeat(BAR - filled));
	return `${theme.fg(done === todos.length ? "success" : "accent", "● ")}${theme.fg("toolTitle", "Tasks")} ${bar} ${theme.fg("dim", `${done}/${todos.length}`)}`;
}

export default function (pi: ExtensionAPI) {
	let todos: Todo[] = [];
	// When the item in progress started, for its timer
	let since: number | undefined;
	let collapsed = false;
	let showDone = false;
	// Prompts since Pi last wrote the list
	let untouched = 0;

	const set = (next: Todo[], at = Date.now()) => {
		if (current(next) !== current(todos)) since = current(next) ? at : undefined;
		todos = next;
	};

	// Open, it's the list; collapsed (click it), one line with the item in progress. Once everything is done, only the
	// heading with its full bar stays, until the run ends
	const show = (ctx: ExtensionContext) => {
		if (ctx.mode !== "tui") return;
		if (!todos.length) return ctx.ui.setWidget("tasklist", undefined);
		ctx.ui.setWidget("tasklist", (tui, theme) => {
			return {
				invalidate() {},
				// Clicking "✓ N done" (the line under the heading) unfolds the done items, and clicking any of them folds them back;
				// anywhere else folds the whole list
				handleMouse(event: { type: string; button?: string; y: number }) {
					if (event.type !== "click" || event.button !== "left" || !open(todos)) return undefined;
					const done = todos.filter((todo) => todo.status === "completed").length;
					if (!collapsed && done && event.y >= 1 && event.y <= (showDone ? done : 1)) showDone = !showDone;
					else collapsed = !collapsed;
					tui.requestRender();
					return { handled: true };
				},
				render(width: number) {
					const head = heading(theme, todos);
					if (!open(todos)) return [truncateToWidth(head, width)];
					const now = current(todos);
					if (collapsed) return [truncateToWidth(`${head}${now ? theme.fg("dim", " · ") + theme.fg("warning", MARKS.in_progress) + " " + theme.bold(now) : ""}`, width)];
					return [truncateToWidth(head, width), ...items(theme, todos, width, since, showDone)];
				},
			};
		});
	};

	// The list is whatever the last todo call on this branch set, so it follows /tree, /fork and compaction
	const restore = async (_event: unknown, ctx: ExtensionContext) => {
		todos = [];
		since = undefined;
		untouched = 0;
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type !== "message") continue;
			if (entry.message.role === "user") untouched++;
			if (entry.message.role === "toolResult" && entry.message.toolName === "todo" && !entry.message.isError) {
				set((entry.message.details as any)?.todos ?? todos, Date.parse(entry.timestamp));
				untouched = 0;
			}
		}
		// A finished list went away when its run ended, and one left alone for more than STALE_PROMPTS prompts at the next prompt
		if (!open(todos) || untouched > STALE_PROMPTS) todos = [];
		show(ctx);
	};
	pi.on("session_start", restore);
	pi.on("session_tree", restore);

	// A list Pi has left alone for STALE_PROMPTS of the user's prompts is left over from earlier work. Only the user's
	// messages count, not runs that pi-goal-loop or a background job start, during which Pi is still on the same work
	pi.on("message_start", async (event, ctx) => {
		if (event.message.role !== "user") return;
		if (todos.length && untouched >= STALE_PROMPTS) {
			todos = [];
			show(ctx);
		}
		untouched++;
	});
	// A finished list shows its full bar until Pi's reply, which sums up the work, then goes
	pi.on("agent_end", async (_event, ctx) => {
		if (!todos.length || open(todos)) return;
		todos = [];
		show(ctx);
	});

	pi.registerTool({
		name: "todo",
		label: "Todo",
		description: "Write your todo list for the current task, one item per file, module or step. Each call replaces the whole list, so always send every item with its current status.",
		promptSnippet: "Keep a todo list for multi-step work",
		promptGuidelines: [
			"Use todo whenever the work has 3 or more separate parts, such as several functions, files or fixes, or when the user gives you a list of things to do or asks for them one at a time. Write the list before you start. Skip it for questions and for a single change, such as fixing one bug or one test, even when that takes a few commands.",
			"Give each unit of work its own item (each file, module, bug or step), not one item that covers several, so progress shows as you go.",
			"Keep exactly one item in_progress while you work. Send the updated list as soon as an item is done, not several at once at the end.",
			"Only mark an item completed when it's really done: not while tests fail or the work is partial.",
			"When the user moves on to something else, send a new list for that, or an empty list if it doesn't need one, instead of leaving old items open.",
		],
		parameters: Type.Object({
			todos: Type.Array(
				Type.Object({
					content: Type.String({ description: "What to do, short and imperative" }),
					status: StringEnum(["pending", "in_progress", "completed"] as const),
				}),
			),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			set(params.todos as Todo[]);
			untouched = 0;
			show(ctx);
			return { content: [{ type: "text", text: todos.length ? describe(todos) : "The todo list is empty." }], details: { todos } };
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
					expanded ? [truncateToWidth(theme.fg("dim", `  Tasks ${progress(list)}${now ? ` · ${now.content}` : ""}`), width), ...items(theme, list, width, undefined, true)] : [],
			};
		},
	});

	// Pi sees the open list on every call, so it keeps it up to date in long runs and after compaction has dropped the last todo call
	pi.on("context", async (event) => {
		const last = event.messages.at(-1);
		// Right after a todo call, its result already shows the list. Custom messages, such as pi-goal-loop's or a background
		// job's, start runs too
		if (!open(todos) || (last?.role !== "user" && last?.role !== "toolResult" && last?.role !== "custom") || (last.role === "toolResult" && last.toolName === "todo")) return;
		const content = typeof last.content === "string" ? [{ type: "text" as const, text: last.content }] : last.content;
		last.content = [...content, { type: "text", text: `<todos>\nYour todo list, as you last wrote it. Send the updated list with the todo tool as soon as an item is done, and before your final answer. If the user has moved on to something else, send an empty list or a new one.\n${describe(todos)}\n</todos>` }];
		return { messages: event.messages };
	});
}
