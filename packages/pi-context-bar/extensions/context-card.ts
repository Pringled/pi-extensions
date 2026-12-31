import { homedir } from "node:os";
import { buildSessionContext, estimateTokens, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { colorToOkhsl, foregroundAnsi, Key, matchesKey, okhslColor, sliceByColumn, stripTerminalSequences, truncateToWidth, type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import { percent } from "./codex.ts";

// The biggest items of a group, shown when it's opened
const ITEMS = 8;
// Themes have few colors that differ from each other everywhere, so thinking gets one of its own
const COLORS: Record<string, string> = { Commands: "accent", "Files read": "warning", "Files changed": "success", "Other tools": "mdLink", Conversation: "text", Instructions: "dim" };
const PINK = 350;

type Item = { name: string; tokens: number; times: number };
type Group = { name: string; tokens: number; items: Item[] };

export function fmtTokens(n: number): string {
	if (n < 1000) return `${n}`;
	if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
	return `${Number((n / 1_000_000).toFixed(1))}M`;
}

/** A name on one line, whatever is in it. */
const oneLine = (text: string) => stripTerminalSequences(text).replace(/[\s\x00-\x1f\x7f]+/g, " ");

/** With a decimal for small numbers, so the parts visibly add up. */
const precise = (n: number) => (n >= 1000 && n < 9950 ? `${Number((n / 1000).toFixed(1))}k` : fmtTokens(n));

/** The part of a command that says what it does: without comments, and without a cd, mkdir or variables before it. */
function mainCommand(command: string): string {
	const whole = command.trim().replace(/\\\n\s*/g, " ");
	let rest = whole;
	for (let before = ""; before !== rest; ) {
		before = rest;
		rest = rest
			.replace(/^#.*\n\s*/, "")
			.replace(/^(?:cd|export|mkdir|set|source)\s(?:"[^"]*"|'[^']*'|[^;&\n"'])*(?:&&|;|\n)\s*/, "")
			.replace(/^\w+=(?:"[^"]*"|'[^']*'|[^\s;"'()])*[;\s]\s*(?:&&\s*)?/, "");
	}
	return (rest || whole).split("\n")[0];
}

/** What the next request holds, by kind. Sizes are estimates, scaled so they add up to what the model counted. */
function contextGroups(pi: ExtensionAPI, ctx: ExtensionContext, used: number | null | undefined): Group[] {
	const groups = new Map<string, Map<string, Item>>();
	const add = (group: string, name: string, tokens: number, times = 1) => {
		if (!groups.has(group)) groups.set(group, new Map());
		const items = groups.get(group)!;
		const item = items.get(name) ?? { name: oneLine(name), tokens: 0, times: 0 };
		item.tokens += tokens;
		item.times += times;
		items.set(name, item);
	};
	const short = (text: string) => text.replaceAll(`${ctx.cwd}/`, "").replaceAll(homedir(), "~");
	/** The group and name of a tool call, which its result goes under too. */
	const kind = (tool: string, args: any): [string, string] => {
		if (typeof args?.command === "string") return ["Commands", `$ ${short(mainCommand(args.command))}`];
		if (typeof args?.path === "string" && tool === "read") return ["Files read", short(args.path)];
		if (typeof args?.path === "string" && (tool === "write" || tool === "edit")) return ["Files changed", short(args.path)];
		return ["Other tools", tool];
	};
	const calls = new Map<string, [string, string]>();
	for (const message of buildSessionContext(ctx.sessionManager.getBranch()).messages) {
		const tokens = estimateTokens(message);
		if (message.role === "assistant") {
			for (const part of message.content) {
				if (part.type === "toolCall") {
					const of = kind(part.name, part.arguments);
					calls.set(part.id, of);
					add(...of, (part.name.length + JSON.stringify(part.arguments).length) / 4);
				} else if (part.type === "thinking") add("Thinking", "Thinking", part.thinking.length / 4);
				else if (part.type === "text") add("Conversation", "Pi's replies", part.text.length / 4);
			}
		} else if (message.role === "toolResult") add(...(calls.get(message.toolCallId) ?? kind(message.toolName, {})), tokens, 0);
		else if (message.role === "bashExecution") {
			// Pi keeps the output of a !! command to itself
			if (!message.excludeFromContext) add("Commands", `$ ${short(mainCommand(message.command))}`, tokens);
		} else if (message.role === "compactionSummary" || message.role === "branchSummary") add("Conversation", "Summary of earlier work", tokens);
		else if (message.role === "user") add("Conversation", "Your messages", tokens);
		else if (message.role === "custom") add("Conversation", `Messages from ${message.customType}`, tokens);
	}
	const prompt = ctx.getSystemPrompt();
	const parts = [...prompt.matchAll(/<project_instructions path="([^"]+)">[\s\S]*?<\/project_instructions>/g)].map(([text, path]) => [short(path), text.length] as const);
	const skills = /<available_skills>[\s\S]*<\/available_skills>/.exec(prompt)?.[0].length ?? 0;
	for (const [name, chars] of [...parts, ["List of skills", skills] as const]) add("Instructions", name, chars / 4);
	add("Instructions", "System prompt", (prompt.length - skills - parts.reduce((sum, [, chars]) => sum + chars, 0)) / 4);
	const active = new Set(pi.getActiveTools());
	for (const tool of pi.getAllTools()) if (active.has(tool.name)) add("Instructions", `${tool.name} tool`, JSON.stringify([tool.name, tool.description, tool.parameters]).length / 4);

	const sum = (items: Item[]) => items.reduce((total, item) => total + item.tokens, 0);
	const total = sum([...groups.values()].flatMap((items) => [...items.values()]));
	const scale = used && total ? used / total : 1;
	return [...groups]
		.map(([name, items]) => {
			const scaled = [...items.values()].map((item) => ({ ...item, tokens: Math.round(item.tokens * scale) })).filter((item) => item.tokens > 0).sort((a, b) => b.tokens - a.tokens);
			return { name, items: scaled, tokens: sum(scaled) };
		})
		.filter((group) => group.tokens > 0)
		.sort((a, b) => b.tokens - a.tokens);
}

/** A name that fits, without its start for a path, since the end says which file it is. */
function fit(name: string, width: number): string {
	if (visibleWidth(name) <= width || name.startsWith("$") || !name.includes("/")) return stripTerminalSequences(truncateToWidth(name, width, "…"));
	return `…${sliceByColumn(name, visibleWidth(name) - width + 1, width - 1, true)}`;
}

let close: (() => void) | undefined;

/** A card with what fills the window, by kind. A click or enter opens a kind, with its biggest items. */
export async function showContext(pi: ExtensionAPI, ctx: ExtensionContext) {
	// A second click on the context bar closes the card
	if (close) return close();
	if (!ctx.hasUI) return;
	await ctx.ui.custom<void>((tui, theme: any, _kb, done) => {
		const read = () => {
			const usage = ctx.getContextUsage();
			// A count that is too small for all the parts leaves none of them, so it's no better than having no count
			const scaled = usage?.tokens ? contextGroups(pi, ctx, usage.tokens) : [];
			const counted = scaled.length > 0;
			const groups = counted ? scaled : contextGroups(pi, ctx, undefined);
			const used = (counted && usage?.tokens) || groups.reduce((sum, group) => sum + group.tokens, 0);
			return { groups, used, counted, window: usage?.contextWindow ?? ctx.model?.contextWindow ?? 0, leaf: ctx.sessionManager.getLeafId() };
		};
		let now = read();
		let at = 0;
		let open = -1;
		let top = 0;
		// The group on each row of the card
		let rows: (number | undefined)[] = [];
		// Thinking has nothing more to show
		const opens = (group: number) => now.groups[group].name !== "Thinking";
		const toggle = (group: number) => {
			at = group;
			open = open === group || !opens(group) ? -1 : group;
			tui.requestRender();
		};
		const move = (delta: number) => {
			at = Math.max(0, Math.min(now.groups.length - 1, at + delta));
			if (open >= 0) open = opens(at) ? at : -1;
			tui.requestRender();
		};
		close = () => done();
		return {
			invalidate() {},
			// Pi also calls this when the session changes while the card is open
			dispose() {
				close = undefined;
			},
			handleInput(data: string) {
				if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c")) || data === "q") return done();
				if (matchesKey(data, Key.up)) return move(-1);
				if (matchesKey(data, Key.down)) return move(1);
				if (matchesKey(data, Key.enter) || matchesKey(data, Key.space)) return toggle(at);
			},
			handleMouse(event: TuiMouseEvent) {
				if (event.type !== "click" || event.button !== "left") return undefined;
				const group = rows[event.y];
				if (event.y === 0) done();
				else if (group !== undefined) toggle(group);
				else return undefined;
				return { handled: true };
			},
			render(width: number) {
				// Pi can go on while the card is open
				if (now.leaf !== ctx.sessionManager.getLeafId()) {
					const { name } = now.groups[at];
					now = read();
					const same = now.groups.findIndex((group) => group.name === name);
					if (open >= 0) open = same;
					at = Math.max(0, same);
				}
				const { groups, used, window } = now;
				const inner = width - 4;
				const frame = (text: string) => theme.fg("border", text);
				const row = (line: string) => frame("│ ") + truncateToWidth(line, inner, "…") + "\x1b[0m" + " ".repeat(Math.max(0, inner - visibleWidth(line))) + frame(" │");
				const pad = (text: string, to: number) => text + " ".repeat(Math.max(0, to - visibleWidth(text)));
				const paint = (group: Group, text: string) => {
					if (COLORS[group.name]) return theme.fg(COLORS[group.name], text);
					const { s, l } = colorToOkhsl(theme.colors.mdLink);
					return `${foregroundAnsi(okhslColor(PINK, s, l), theme.getColorMode())}${text}\x1b[39m`;
				};
				const share = (tokens: number) => (inner < 40 ? "" : theme.fg("dim", `  ${`${Math.round((tokens / Math.max(1, used)) * 100) || "<1"}%`.padStart(4)}`));
				const label = Math.max(...groups.map((group) => group.name.length));
				// The whole window in one bar, with the room that's left
				const size = Math.max(1, inner - 2);
				const filled = Math.max(1, Math.round((used / Math.max(window, used)) * size));
				const total = groups.reduce((sum, group) => sum + group.tokens, 0);
				let bar = "";
				let cells = 0;
				let sum = 0;
				for (const group of groups) {
					sum += group.tokens;
					const end = Math.round((sum / total) * filled);
					bar += paint(group, "━".repeat(end - cells));
					cells = end;
				}
				// Without empty lines where the terminal is low
				const gap = tui.terminal.rows < 24 ? [] : [""];
				const lines: string[] = [];
				rows = [undefined];
				const put = (line: string, group?: number) => {
					lines.push(row(line));
					rows.push(group);
				};
				for (const line of [...gap, ` ${bar}${theme.fg("borderMuted", "─".repeat(size - cells))}`, ...gap]) put(line);
				const most = Math.max(1, Math.min(ITEMS, tui.terminal.rows - groups.length - 9 - 3 * gap.length));
				// Under the names above, where there's room
				const indent = " ".repeat(inner > label + 52 ? label + 6 : 4);
				groups.forEach((group, i) => {
					const mark = i === at ? theme.fg("accent", open === i ? "▾ " : opens(i) ? "▸ " : "→ ") : "  ";
					const start = `${mark}${paint(group, "●")} ${pad(i === at ? theme.bold(theme.fg("accent", group.name)) : group.name, label)}  ${precise(group.tokens).padStart(5)}${share(group.tokens)}`;
					const [biggest] = group.items;
					const tokens = ` · ${precise(biggest.tokens)}`;
					const room = inner - visibleWidth(start) - 4 - tokens.length;
					put(open !== i && opens(i) && room > 12 ? `${start}    ${theme.fg("dim", `${fit(biggest.name, room)}${tokens}`)}` : start, i);
					if (open !== i) return;
					for (const item of group.items.slice(0, most)) {
						const times = item.times > 1 ? ` · ${item.times}×` : "";
						const size = `${indent}${theme.fg("muted", precise(item.tokens).padStart(5))}${share(item.tokens)}    `;
						put(`${size}${theme.fg("muted", fit(item.name, Math.max(8, inner - visibleWidth(size) - times.length)))}${theme.fg("dim", times)}`, i);
					}
					if (group.items.length > most) put(theme.fg("dim", `${indent}${" ".repeat(inner < 40 ? 9 : 15)}${group.items.length - most} more`), i);
				});
				for (const line of gap) put(line);
				const height = Math.max(1, tui.terminal.rows - 2);
				const selected = rows.findIndex((group) => group === at) - 1;
				if (selected < top) top = selected;
				if (selected >= top + height) top = selected - height + 1;
				if (open === at) {
					const next = rows.findIndex((group, i) => i > selected + 1 && group !== undefined && group !== at);
					const end = next < 0 ? lines.length : next - 1;
					top = Math.max(top, Math.min(selected, end - height));
				}
				top = Math.max(0, Math.min(top, lines.length - height));
				rows = [undefined, ...rows.slice(top + 1, top + height + 1), undefined];
				const portion = window ? (used / window) * 100 : 0;
				const name = ` ${theme.bold(theme.fg("toolTitle", "Context"))} `;
				const amount = theme.fg("muted", ` ${now.counted ? "" : "about "}${precise(used)} of ${fmtTokens(window)} `);
				const full = !window ? "" : theme.fg(portion >= 80 ? "error" : portion >= 50 ? "warning" : "muted", `(${percent(portion)}) `);
				const enter = opens(at) ? `enter ${open === at ? "collapse" : "expand"} · ` : "";
				const hints = [` ↑↓ select · ${enter}esc close `, ` ${enter}esc close `, " esc close ", ""];
				// What fits, and the corners always do
				const [head, hint] = [...hints.map((hint) => [name + amount + full, hint]), [name + amount, ""], [name, ""]].find(([head, hint]) => visibleWidth(head + hint) < width - 4) ?? ["", ""];
				return [
					frame("╭─") + head + frame("─".repeat(Math.max(1, width - 4 - visibleWidth(head) - visibleWidth(hint)))) + theme.fg("dim", hint) + frame("─╮"),
					...lines.slice(top, top + height),
					frame(`╰${"─".repeat(Math.max(0, width - 2))}╯`),
				].map((line) => truncateToWidth(line, width));
			},
		};
	});
}
