import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import {
	getLanguageFromPath,
	highlightCode,
	keyHint,
	type ExtensionAPI,
	type ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import { type Component, Container, MouseRegion, stripTerminalSequences, Text, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { shortCommand } from "./command.ts";
import bash from "@shikijs/langs/shellscript";
import css from "@shikijs/langs/css";
import c from "@shikijs/langs/c";
import diff from "@shikijs/langs/diff";
import docker from "@shikijs/langs/docker";
import go from "@shikijs/langs/go";
import html from "@shikijs/langs/html";
import ini from "@shikijs/langs/ini";
import java from "@shikijs/langs/java";
import javascript from "@shikijs/langs/javascript";
import json from "@shikijs/langs/json";
import jsonc from "@shikijs/langs/jsonc";
import jsx from "@shikijs/langs/jsx";
import lua from "@shikijs/langs/lua";
import make from "@shikijs/langs/make";
import markdown from "@shikijs/langs/markdown";
import python from "@shikijs/langs/python";
import rust from "@shikijs/langs/rust";
import sql from "@shikijs/langs/sql";
import toml from "@shikijs/langs/toml";
import tsx from "@shikijs/langs/tsx";
import typescript from "@shikijs/langs/typescript";
import xml from "@shikijs/langs/xml";
import yaml from "@shikijs/langs/yaml";
import darkPlus from "@shikijs/themes/dark-plus";
import lightPlus from "@shikijs/themes/light-plus";
import { diffWordsWithSpace } from "diff";
import { createHighlighterCore, type HighlighterCore } from "shiki/core";
import { createOnigurumaEngine } from "shiki/engine/oniguruma";

const MARK = "●";

// Some models default to shell heredocs and sed even with pi's built-in guidance; these make the file tools the default
const FILE_TOOL_GUIDELINES: Record<string, string[]> = {
	read: ["Use read to view file contents instead of cat, head, tail or sed -n in bash."],
	edit: [
		"Use edit to change existing files instead of bash: never modify files with sed -i, perl -pi, python or node scripts, or shell redirection.",
	],
	write: [
		"Use write to create new files or fully rewrite small ones instead of bash: never create files with cat <<EOF, echo or printf redirection, tee, or python scripts.",
		"write creates missing parent directories itself, so call it directly instead of combining mkdir -p with a heredoc in bash.",
	],
};

const DIFF_PREVIEW_LINES = 16;
const BG_RESET = "\x1b[49m";
const FG_RESET = "\x1b[39m";

type Kind = "bash" | "read" | "search" | "list" | "tools" | "mcp" | "code" | "fetch";
const KIND_OF: Record<string, Kind> = { bash: "bash", read: "read", grep: "search", find: "search", ls: "list", tool_search: "tools", codemode: "code", web_fetch: "fetch" };
// Pi names MCP tools mcp__<server>__<tool>
const kindOf = (toolName: string): Kind | undefined => KIND_OF[toolName] ?? (toolName.startsWith("mcp__") ? "mcp" : undefined);
const VERBS: Record<Kind, [done: string, running: string, one: string, many: string]> = {
	bash: ["Ran", "Running", "shell command", "shell commands"],
	read: ["Read", "Reading", "file", "files"],
	search: ["Searched", "Searching", "pattern", "patterns"],
	list: ["Listed", "Listing", "directory", "directories"],
	tools: ["Ran", "Running", "tool search", "tool searches"],
	mcp: ["Called", "Calling", "MCP tool", "MCP tools"],
	code: ["Ran", "Running", "codemode script", "codemode scripts"],
	fetch: ["Fetched", "Fetching", "page", "pages"],
};

interface Member {
	id: string;
	kind: Kind;
	toolName: string;
	args: any;
	label: string;
	done: boolean;
	error: boolean;
	// The latest output line of a running shell command
	latest?: string;
	result?: Result;
}

interface Group {
	members: Member[];
	started: number;
	timer?: NodeJS.Timeout;
	// Opened or folded by a click, overriding ctrl+o for this group until ctrl+o is toggled
	open?: boolean;
	openUnder?: boolean;
}

type Result = { content: Array<{ type: string; text?: string }>; details?: unknown };

function resultText(result: Result): string {
	return result.content
		.filter((c) => c.type === "text")
		.map((c) => c.text ?? "")
		.join("\n");
}

function shortPath(path: unknown, cwd: string): string {
	const p = String(path ?? "?");
	const rel = relative(cwd, p);
	return rel && !rel.startsWith("..") && !rel.startsWith("/") ? rel : p;
}

function label(toolName: string, args: any, cwd: string): string {
	switch (toolName) {
		case "bash":
			return `$ ${shortCommand(String(args?.command ?? ""), cwd)}`;
		case "read":
			return `Read ${shortPath(args?.path, cwd)}`;
		case "grep":
			return `Search "${args?.pattern ?? ""}"${args?.path ? ` in ${shortPath(args.path, cwd)}` : ""}`;
		case "find":
			return `Find "${args?.pattern ?? ""}"${args?.path ? ` in ${shortPath(args.path, cwd)}` : ""}`;
		case "web_fetch":
			return `Fetch ${args?.url ?? ""}`;
		case "tool_search":
			return `Search tools "${args?.query ?? ""}"`;
		case "ls":
			return `List ${args?.path ? shortPath(args.path, cwd) : "."}`;
		case "codemode": {
			// The script's first line of code, which usually names the tool it calls
			const first = String(args?.code ?? "").split("\n").map((l) => l.trim()).find(Boolean);
			return `codemode${first ? ` ${first}` : ""}`;
		}
		default: {
			// server/tool like pi's own MCP rows, with the first text argument, which is usually the query
			const [, server, ...tool] = toolName.split("__");
			const first = Object.values(args ?? {}).find((v) => typeof v === "string") as string | undefined;
			return `${server}/${tool.join("__")}${first ? ` "${first.split("\n")[0]}"` : ""}`;
		}
	}
}

function summary(group: Group, running: boolean): string {
	const counts = new Map<Kind, number>();
	for (const m of group.members) counts.set(m.kind, (counts.get(m.kind) ?? 0) + 1);
	const parts = [...counts].map(([kind, n]) => {
		const [done, active, one, many] = VERBS[kind];
		return `${(running ? active : done).toLowerCase()} ${n} ${n === 1 ? one : many}`;
	});
	const text = parts.join(", ");
	return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The first 60 lines, plus a "... N more lines" note when there are more. */
function clip(lines: string[]): [shown: string, more: string] {
	return [lines.slice(0, 60).join("\n"), lines.length > 60 ? `... ${lines.length - 60} more lines` : ""];
}

function expandedBody(theme: any, text: string): string {
	const [shown, more] = clip(text.split("\n"));
	const extra = more ? `\n${theme.fg("dim", more)}` : "";
	return "  " + theme.fg("toolOutput", shown).replace(/\n/g, "\n  ") + extra;
}

// Shiki (TextMate grammars, as in VS Code) with Dark+ or Light+, matching Neovim's vscode.nvim.
// C++ is left out: its grammar takes ~0.5s to compile on first use and would freeze the screen; pi's highlighter covers it.
const SHIKI_LANGS = [bash, css, c, diff, docker, go, html, ini, java, javascript, json, jsonc, jsx, lua, make, markdown, python, rust, sql, toml, tsx, typescript, xml, yaml];
const EXT_TO_LANG: Record<string, string> = {
	sh: "shellscript", bash: "shellscript", zsh: "shellscript", css: "css", c: "c", h: "c", diff: "diff", patch: "diff",
	go: "go", html: "html", htm: "html", ini: "ini", cfg: "ini", conf: "ini", java: "java", js: "javascript",
	mjs: "javascript", cjs: "javascript", json: "json", jsonc: "jsonc", jsx: "jsx", lua: "lua", mk: "make",
	md: "markdown", py: "python", pyi: "python", rs: "rust", sql: "sql", toml: "toml", tsx: "tsx", ts: "typescript",
	mts: "typescript", cts: "typescript", xml: "xml", yml: "yaml", yaml: "yaml",
};
const FILE_TO_LANG: Record<string, string> = { Dockerfile: "docker", Makefile: "make", makefile: "make" };
// Dark+ and Light+ leave Python calls and attributes uncolored because VS Code gets those from Pylance
const withPythonRules = (theme: any, name: string, call: string, attribute: string) => ({
	...theme,
	name,
	tokenColors: [
		...theme.tokenColors,
		{ scope: ["meta.function-call.generic"], settings: { foreground: call } },
		{ scope: ["meta.attribute"], settings: { foreground: attribute } },
	],
});
const SHIKI_THEMES = [withPythonRules(darkPlus, "dark-plus-pi", "#DCDCAA", "#9CDCFE"), withPythonRules(lightPlus, "light-plus-pi", "#795E26", "#001080")];
let shiki: HighlighterCore | undefined;

/** Slightly brighter and more saturated than stock Dark+, which reads as muddy on the terminal background. */
function brighten(hex: string): [number, number, number] {
	// Plain code text is Dark+'s gray foreground; saturation can't lift a gray, so it maps straight to near-white
	if (hex.toUpperCase().startsWith("#D4D4D4")) return [238, 238, 238];
	const n = Number.parseInt(hex.slice(1, 7), 16);
	let [r, g, b] = [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	let h = 0;
	let s = 0;
	let l = (max + min) / 2;
	if (max !== min) {
		const d = max - min;
		s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
		h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
		h /= 6;
	}
	s = Math.min(1, s * 1.4);
	// Lightening an already light color (function yellow, variable blue) washes it out to near-white, so only darker ones get it
	if (l < 0.65) l = Math.min(0.72, l * 1.12);
	const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
	const p = 2 * l - q;
	const hue = (t: number) => {
		const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
		return x < 1 / 6 ? p + (q - p) * 6 * x : x < 1 / 2 ? q : x < 2 / 3 ? p + (q - p) * (2 / 3 - x) * 6 : p;
	};
	[r, g, b] = s === 0 ? [l, l, l] : [hue(h + 1 / 3), hue(h), hue(h - 1 / 3)];
	return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

const rgb = (hex: string): [number, number, number] => {
	const n = Number.parseInt(hex.slice(1, 7), 16);
	return [n >> 16, (n >> 8) & 255, n & 255];
};

/** Colors for dark and light pi themes: Dark+ or Light+ code, and diff bands that suit the background. */
const PALETTES = {
	dark: {
		shikiTheme: "dark-plus-pi",
		adjust: brighten,
		defaultFg: "#D4D4D4",
		typeFg: "#4EC9B0",
		variableFg: "#9CDCFE",
		addedBg: "\x1b[48;2;13;46;16m",
		removedBg: "\x1b[48;2;63;12;16m",
		// Brighter bands for the words that changed within a replaced line
		addedWordBg: "\x1b[48;2;31;95;38m",
		removedWordBg: "\x1b[48;2;122;30;36m",
		// Line numbers and +/- signs tinted to match their band, like Claude Code, instead of dim gray
		addedGutter: "\x1b[38;2;120;200;120m",
		removedGutter: "\x1b[38;2;230;120;120m",
	},
	light: {
		shikiTheme: "light-plus-pi",
		adjust: rgb,
		defaultFg: "#000000",
		typeFg: "#267F99",
		variableFg: "#001080",
		addedBg: "\x1b[48;2;230;255;236m",
		removedBg: "\x1b[48;2;255;235;233m",
		addedWordBg: "\x1b[48;2;171;242;188m",
		removedWordBg: "\x1b[48;2;255;206;203m",
		addedGutter: "\x1b[38;2;26;127;55m",
		removedGutter: "\x1b[38;2;207;34;46m",
	},
};
type Palette = (typeof PALETTES)["dark"];

const paletteFor = (theme: any): Palette => (theme?.appearance === "light" ? PALETTES.light : PALETTES.dark);
const PY_BUILTIN_TYPES = new Set(["bool", "bytearray", "bytes", "complex", "dict", "float", "frozenset", "int", "list", "object", "set", "str", "tuple", "type"]);

/** Imported module names and aliases, from the snippet and the file on disk, so they can be colored as modules. */
function pythonModules(code: string, path: string): Set<string> {
	let source = code;
	try {
		source += `\n${readFileSync(resolve(path), "utf8")}`;
	} catch {}
	const names = new Set<string>();
	for (const m of source.matchAll(/^\s*import\s+([\w., ]+)/gm)) {
		for (const item of m[1].split(",")) {
			const [mod, alias] = item.trim().split(/\s+as\s+/);
			if (mod) names.add(alias ?? mod.split(".")[0]);
		}
	}
	for (const m of source.matchAll(/^\s*from\s+([\w.]+)\s+import/gm)) names.add(m[1].split(".")[0]);
	return names;
}

/** Highlights code with Shiki when the file type is covered; undefined lets pi's own highlighter take over. */
function shikiLines(code: string, path: string, palette: Palette): string[] | undefined {
	const name = path.split("/").pop() ?? "";
	const lang = FILE_TO_LANG[name] ?? EXT_TO_LANG[name.split(".").pop()?.toLowerCase() ?? ""];
	if (!lang || !shiki) return undefined;
	try {
		const modules = lang === "python" ? pythonModules(code, path) : undefined;
		const paint = (hex: string, text: string, italic = false) => {
			const [r, g, b] = palette.adjust(hex);
			return `\x1b[38;2;${r};${g};${b}m${italic ? "\x1b[3m" : ""}${text}${italic ? "\x1b[23m" : ""}\x1b[39m`;
		};
		const { defaultFg, typeFg, variableFg } = palette;
		return shiki.codeToTokensBase(code, { lang, theme: palette.shikiTheme }).map((line) =>
			line
				.map((t) => {
					const color = t.color ?? defaultFg;
					// Python names the grammar leaves unscoped: color them like Neovim's tree-sitter + LSP does
					if (modules && color.toUpperCase().startsWith(defaultFg)) {
						return t.content.replace(/[A-Za-z_]\w*|[^A-Za-z_]+/g, (part) => {
							if (!/^[A-Za-z_]/.test(part)) return paint(defaultFg, part);
							if (modules.has(part) || PY_BUILTIN_TYPES.has(part)) return paint(typeFg, part);
							return paint(variableFg, part);
						});
					}
					return paint(color, t.content, Boolean((t.fontStyle ?? 0) & 1));
				})
				.join(""),
		);
	} catch {
		return undefined;
	}
}

type Span = [number, number];

/**
 * The changed words of a replaced line, as column spans on each side (jsdiff word diff). Changes separated only by
 * whitespace merge into one span. Undefined when the lines share too little for word highlighting to mean anything.
 */
function changedSpans(before: string, after: string): [Span[], Span[]] | undefined {
	const removed: Span[] = [];
	const added: Span[] = [];
	let [b, a, same] = [0, 0, 0];
	const push = (spans: Span[], start: number, end: number) => {
		const last = spans[spans.length - 1];
		if (last && /^\s*$/.test((spans === removed ? before : after).slice(last[1], start))) last[1] = end;
		else spans.push([start, end]);
	};
	for (const part of diffWordsWithSpace(before, after)) {
		const n = part.value.length;
		if (part.removed) push(removed, b, (b += n));
		else if (part.added) push(added, a, (a += n));
		else {
			b += n;
			a += n;
			same += part.value.trim().length;
		}
	}
	if (same < 0.3 * Math.max(before.trim().length, after.trim().length)) return undefined;
	return [removed, added];
}

/** Puts a background on the given visible column spans of an ANSI-colored line, surviving color resets inside them. */
function withBackground(line: string, spans: Span[], on: string, off: string): string {
	const marked = (col: number) => spans.some(([start, end]) => col >= start && col < end);
	let out = "";
	let col = 0;
	let inside = false;
	for (let i = 0; i < line.length; ) {
		const esc = /^\x1b\[[0-9;]*m/.exec(line.slice(i));
		if (esc) {
			out += esc[0] + (inside && /^\x1b\[0?m$/.test(esc[0]) ? on : "");
			i += esc[0].length;
			continue;
		}
		const want = marked(col);
		if (want !== inside) {
			out += want ? on : off;
			inside = want;
		}
		out += line[i++];
		col++;
	}
	return inside ? out + off : out;
}

/**
 * Renders pi's "+12 text" / "-12 text" / " 12 text" diff lines with syntax highlighting, added and
 * removed lines as full-width colored bands.
 */
class DiffView implements Component {
	private highlighted: string[];
	private palette: Palette;
	private cachedRender?: { width: number; lines: string[] };

	constructor(
		private lines: string[],
		private theme: any,
		private footer?: string,
		path = "",
	) {
		const palette = (this.palette = paletteFor(theme));
		// Highlight each side of the diff as one snippet so multi-line strings and docstrings color correctly
		const bodies = lines.map((line) => (/^[+\- ]\s*\d*\s(.*)$/.exec(line)?.[1] ?? line.slice(1)).replace(/\t/g, "    "));
		const lang = getLanguageFromPath(path);
		const side = (skip: string) => {
			const index = lines.flatMap((line, i) => (line[0] === skip ? [] : [i]));
			const code = index.map((i) => bodies[i]).join("\n");
			const highlighted = shikiLines(code, path, palette) ?? (lang ? highlightCode(code, lang) : []);
			return highlighted.length === index.length ? new Map(index.map((i, k) => [i, highlighted[k]])) : undefined;
		};
		const [before, after] = [side("+"), side("-")];
		this.highlighted = bodies.map((b, i) => (lines[i][0] === "-" ? before : after)?.get(i) ?? theme.fg("toolTitle", b));

		// Pair each run of removed lines with the added run right after it, line by line, and mark the changed words
		for (let i = 0; i < lines.length; ) {
			if (lines[i][0] !== "-") {
				i++;
				continue;
			}
			let removedEnd = i;
			while (removedEnd < lines.length && lines[removedEnd][0] === "-") removedEnd++;
			let addedEnd = removedEnd;
			while (addedEnd < lines.length && lines[addedEnd][0] === "+") addedEnd++;
			for (let k = 0; k < Math.min(removedEnd - i, addedEnd - removedEnd); k++) {
				const [r, a] = [i + k, removedEnd + k];
				const spans = changedSpans(bodies[r], bodies[a]);
				if (!spans) continue;
				this.highlighted[r] = withBackground(this.highlighted[r], spans[0], palette.removedWordBg, palette.removedBg);
				this.highlighted[a] = withBackground(this.highlighted[a], spans[1], palette.addedWordBg, palette.addedBg);
			}
			i = addedEnd;
		}
	}

	render(width: number): string[] {
		if (this.cachedRender?.width === width) return this.cachedRender.lines;

		const { addedBg, removedBg, addedGutter, removedGutter } = this.palette;
		const out = this.lines.map((line, i) => {
			const sign = line[0];
			const num = /^[+\- ](\s*\d*)\s/.exec(line)?.[1] ?? "";
			const gutterText = `    ${num} ${sign === " " ? " " : sign} `;
			const gutter = sign === "+" ? addedGutter + gutterText + FG_RESET : sign === "-" ? removedGutter + gutterText + FG_RESET : this.theme.fg("dim", gutterText);
			// Bands stop two columns short of the right edge, like Claude Code's
			const inner = Math.max(10, width - 2);
			const text = truncateToWidth(gutter + this.highlighted[i], inner);
			if (sign === " ") return text;
			const bg = sign === "+" ? addedBg : removedBg;
			const pad = " ".repeat(Math.max(0, inner - visibleWidth(text)));
			// Highlighter resets would end the band early, so restore the background after each one
			return `${bg}${text.replace(/\x1b\[0?m/g, (m) => m + bg)}${pad}${BG_RESET}`;
		});
		if (this.footer) out.push(truncateToWidth(this.footer, width));
		this.cachedRender = { width, lines: out };
		return out;
	}

	invalidate(): void {
		this.cachedRender = undefined;
	}
}

function lineCount(n: number): string {
	return `${n} line${n === 1 ? "" : "s"}`;
}

function errorText(theme: any, text: string, expanded: boolean): Text {
	const lines = text.trim().split("\n");
	const body = expanded ? lines.join("\n    ") : lines[0] + (lines.length > 1 ? theme.fg("dim", `  (${keyHint("app.tools.expand", "details")})`) : "");
	return new Text(theme.fg("error", `  └ ${body}`), 0, 0);
}

function empty() {
	return new Container();
}

/** Lines cut to the screen width instead of wrapping; the first line keeps its failure note in view. */
function oneLine(lines: string[], suffix = ""): Component {
	return {
		invalidate() {},
		render: (width: number) => lines.map((line, i) => (i === 0 ? truncateToWidth(line, Math.max(10, width - visibleWidth(suffix))) + suffix : truncateToWidth(line, width))),
	};
}

export default async function (pi: ExtensionAPI) {
	shiki ??= await createHighlighterCore({ themes: SHIKI_THEMES, langs: SHIKI_LANGS, engine: createOnigurumaEngine(import("shiki/wasm")) }).catch(() => undefined);
	// Tells pi-background that its ctrl+b hint goes under the running command's row, drawn below
	(globalThis as any)[Symbol.for("pi-polish.showsMoveHint")] = true;
	const cwd = process.cwd();
	const groupOf = new Map<string, Group>();
	const rowInvalidate = new Map<string, () => void>();
	let current: Group | undefined;
	let live = false;
	// False until session_start has grouped the history; pi draws old rows before that event
	let ready = false;

	const refresh = (group: Group) => {
		for (const m of group.members) rowInvalidate.get(m.id)?.();
	};

	const tick = (group: Group) => {
		const running = group.members.some((m) => !m.done);
		if (running && !group.timer) group.timer = setInterval(() => rowInvalidate.get(group.members[0].id)?.(), 1000);
		if (!running && group.timer) {
			clearInterval(group.timer);
			group.timer = undefined;
		}
	};

	const assign = (id: string, toolName: string, args: unknown, done = false, error = false, result?: Result): Group => {
		current ??= { members: [], started: Date.now() };
		current.members.push({ id, kind: kindOf(toolName)!, toolName, args, label: label(toolName, args, cwd), done, error, result });
		groupOf.set(id, current);
		return current;
	};

	const reset = () => {
		for (const g of new Set(groupOf.values())) if (g.timer) clearInterval(g.timer);
		groupOf.clear();
		current = undefined;
		ready = false;
	};

	// Rebuild groups for history so resumed sessions collapse the same way
	pi.on("session_start", async (_event, ctx) => {
		reset();
		const branch = ctx.sessionManager.getBranch();
		// Tool results come after their calls, so collect them first
		const results = new Map<string, any>(branch.flatMap((e: any) => (e.type === "message" && e.message.role === "toolResult" ? [[e.message.toolCallId, e.message]] : [])));
		for (const entry of branch) {
			if (entry.type !== "message") continue;
			const msg = entry.message as any;
			if (msg.role === "user") current = undefined;
			if (msg.role !== "assistant") continue;
			for (const part of msg.content ?? []) {
				if (part.type === "text" && part.text.trim()) current = undefined;
				if (part.type !== "toolCall") continue;
				const result = results.get(part.id);
				if (kindOf(part.name)) assign(part.id, part.name, part.arguments, true, Boolean(result?.isError), result);
				// pi-tasklist's todo calls neither join nor end a group
				else if (part.name !== "todo") current = undefined;
			}
		}
		current = undefined;
		ready = true;
		for (const invalidate of rowInvalidate.values()) invalidate();
		// History rows were drawn before they were grouped; a full redraw clears their stale lines
		if (ctx.hasUI) {
			ctx.ui.setWidget("pi-polish-redraw", (tui) => {
				setTimeout(() => {
					ctx.ui.setWidget("pi-polish-redraw", undefined);
					tui.requestRender(true);
				}, 0);
				return new Container();
			});
		}
	});

	pi.on("agent_start", async () => {
		live = true;
		current = undefined;
	});
	pi.on("agent_end", async () => {
		live = false;
		current = undefined;
	});
	pi.on("message_end", async (event) => {
		const msg = event.message as any;
		if (msg.role === "assistant" && (msg.content ?? []).some((c: any) => c.type === "text" && c.text.trim())) current = undefined;
	});
	pi.on("tool_execution_start", async (event) => {
		// Calls a codemode script makes show inside its own row, so they don't join or end a group
		if (event.parentToolCallId || event.toolName === "todo") return;
		if (!kindOf(event.toolName)) {
			current = undefined;
			return;
		}
		const group = assign(event.toolCallId, event.toolName, event.args);
		tick(group);
		refresh(group);
	});
	// Pi streams a running command's output; its row shows the latest line, as a terminal would, redrawn with the timer
	pi.on("tool_execution_update", async (event) => {
		const member = groupOf.get(event.toolCallId)?.members.find((m) => m.id === event.toolCallId);
		if (!member || member.kind !== "bash") return;
		const text = (event.partialResult?.content ?? []).map((c: any) => c.text ?? "").join("");
		const latest = text
			.split("\n")
			.map((line: string) => (stripTerminalSequences(line).split("\r").filter((part) => part.trim()).at(-1) ?? "").replace(/[\x00-\x1f\x7f]/g, " ").trim())
			.filter(Boolean)
			.at(-1);
		if (latest) member.latest = latest;
	});
	pi.on("tool_execution_end", async (event) => {
		const group = groupOf.get(event.toolCallId);
		const member = group?.members.find((m) => m.id === event.toolCallId);
		if (!group || !member) return;
		member.done = true;
		member.error = event.isError;
		member.result = event.result;
		tick(group);
		refresh(group);
	});
	pi.on("session_shutdown", async () => reset());

	// Pi's own result view per tool, which MCP and codemode calls keep inside the expanded tree
	const pisResult = new Map<string, ToolRenderers["renderResult"]>();

	/** A call's command and output in the expanded tree, as lines that fit width. */
	const memberLines = (m: Member, theme: any, width: number): string[] => {
		const source = m.toolName === "bash" ? m.args?.command : m.toolName === "codemode" ? m.args?.code : undefined;
		const command = source === undefined ? m.label : `${m.toolName === "bash" ? "$ " : ""}${String(source).trim()}`;
		const commandLines = command.split("\n");
		const [shown, more] = clip(commandLines);
		const lines = wrapTextWithAnsi(theme.fg("toolTitle", shown + (more && `\n${more}`)), width);
		if (!m.result) return m.latest ? [...lines, ...wrapTextWithAnsi(theme.fg("dim", m.latest), width)] : lines;
		const pis = pisResult.get(m.toolName);
		if (pis) {
			const context = { args: m.args, toolCallId: m.id, invalidate() {}, lastComponent: undefined, state: {}, cwd, executionStarted: true, argsComplete: true, isPartial: false, expanded: true, showImages: true, isError: m.error, outputPad: 0 };
			const own = pis(m.result as any, { expanded: true, isPartial: false }, theme, context as any).render(width);
			// Pi's view starts with a blank line that would leave an empty branch row
			return [...lines, ...own.slice(own.findIndex((line) => visibleWidth(line.trim()) > 0))];
		}
		// Runs of blank lines, such as before a failed command's exit code, take one line
		const output = resultText(m.result).trimEnd().replace(/\n{3,}/g, "\n\n").split("\n");
		// All of it: the tool already cut long output, and expanding asks to see everything
		return [...lines, ...output.flatMap((line) => wrapTextWithAnsi(theme.fg(m.error ? "error" : "toolOutput", line), width))];
	};

	/** The expanded group: its summary, then each call on a branch with its own dot, command and output. */
	const tree = (group: Group, theme: any): Component => ({
		invalidate() {},
		render(width: number) {
			const running = group.members.some((m) => !m.done);
			const failed = group.members.filter((m) => m.error).length;
			const elapsed = running ? theme.fg("dim", ` · ${Math.round((Date.now() - group.started) / 1000)}s`) : "";
			const head = theme.fg(failed ? "error" : running ? "accent" : "success", `${MARK} `) + theme.fg("toolTitle", `${summary(group, running)}${running ? "…" : ""}`) + elapsed + (failed ? theme.fg("error", ` · ${failed} failed`) : "");
			const lines = [truncateToWidth(head, width)];
			group.members.forEach((m, i) => {
				const last = i === group.members.length - 1;
				const mark = theme.fg(m.error ? "error" : m.done ? "success" : "accent", `${MARK} `);
				memberLines(m, theme, Math.max(10, width - 6)).forEach((line, j) => {
					const branch = j === 0 ? (last ? "└ " : "├ ") : last ? "  " : "│ ";
					lines.push(`  ${theme.fg("dim", branch)}${j === 0 ? mark : "  "}${line}`);
				});
			});
			return lines;
		},
	});

	/** Rendering for a grouped tool row; the group's first row draws the whole group, folded or as a tree. */
	const renderGrouped = (toolCallId: string, theme: any, context: any): Component | undefined => {
		rowInvalidate.set(toolCallId, context.invalidate);
		const group = groupOf.get(toolCallId);
		// Live rows wait for tool_execution_start to place them; history rows without a group render alone
		if (!group) return live || !ready ? empty() : undefined;
		if (group.members[0].id !== toolCallId) return empty();
		if (shown(group, context.expanded)) return clickable(group, tree(group, theme), context.expanded);

		const running = group.members.some((m) => !m.done);
		const failed = group.members.filter((m) => m.error).length;
		const failNote = failed ? theme.fg("error", ` · ${failed} failed`) : "";
		if (running) {
			const secs = Math.round((Date.now() - group.started) / 1000);
			const active = [...group.members].reverse().find((m) => !m.done) ?? group.members[group.members.length - 1];
			// The dot pulses once a second while the group runs, in step with the seconds counter
			const pulse = secs % 2 ? "dim" : "accent";
			const head = theme.fg(pulse, `${MARK} `) + theme.fg("toolTitle", `${summary(group, true)}…`) + theme.fg("dim", ` · ${secs}s`) + failNote;
			const latest = active.latest ? [theme.fg("dim", `    ${active.latest}`)] : [];
			// pi-background marks commands that its shortcut (ctrl+b unless set otherwise) can move to the background
			const moveKey = (globalThis as any)[Symbol.for("pi-background.moveKey")]?.() ?? "ctrl+b";
			const movable = (globalThis as any)[Symbol.for("pi-background.movable")]?.has(active.id) ? [theme.fg("dim", `    (${moveKey} to run in background)`)] : [];
			return oneLine([head, theme.fg("dim", `  └ ${active.label}`), ...latest, ...movable]);
		}
		// Finished rows go quiet, like Claude Code's: dim text, with a red ● only when something failed
		const mark = failed ? theme.fg("error", `${MARK} `) : "  ";
		// Always the summary, even for one call ("Ran 1 shell command"), like Claude Code; a click or ctrl+o shows each one
		const text = summary(group, false);
		return clickable(group, oneLine([mark + theme.fg("dim", text)], failNote), context.expanded);
	};

	/** Whether a group shows as a tree: ctrl+o's state, unless a click changed it since ctrl+o was last toggled. */
	const shown = (group: Group, expanded?: boolean) => (group.open !== undefined && group.openUnder === Boolean(expanded) ? group.open : Boolean(expanded));
	/** A row that opens or closes its group when clicked. */
	const clickable = (group: Group, row: Component, expanded?: boolean): Component =>
		new MouseRegion(row, (event) => {
			if (event.type !== "click" || event.button !== "left") return undefined;
			group.open = !shown(group, expanded);
			group.openUnder = Boolean(expanded);
			refresh(group);
			return { handled: true };
		});

	// The ● carries the status, like Claude Code: dim while arguments stream, accent while running, green or red when done.
	// History rows redrawn after /reload have no execution state, so they count as done.
	const status = (context: { isPartial?: boolean; isError?: boolean; executionStarted?: boolean }) => {
		if (context.isError) return "error";
		if (context.executionStarted && context.isPartial) return "accent";
		if (!context.executionStarted && live) return "dim";
		return "success";
	};
	const dot = (theme: any, context: any) => theme.fg(status(context), `${MARK} `);

	const groupedTool = (toolName: string): ToolRenderers => ({
		renderShell: "self",
		renderCall(args: any, theme, context) {
			const grouped = renderGrouped(context.toolCallId, theme, context);
			if (grouped) return grouped;
			// Expanded, a shell command or a codemode script shows in full, with every line; collapsed rows keep the short label
			const source = toolName === "bash" ? args?.command : toolName === "codemode" ? args?.code : undefined;
			const lines = context.expanded && source !== undefined ? String(source ?? "").trim().split("\n") : undefined;
			const prefix = toolName === "bash" ? "$ " : "codemode\n";
			const [body, more] = lines ? clip(lines) : [];
			const text = lines ? `${prefix}${body}${more && `\n${more}`}` : truncateToWidth(label(toolName, args, cwd), 400);
			// Finished rows are dim without a dot; running and failed ones keep it
			const done = status(context) === "success";
			const mark = done ? "  " : dot(theme, context);
			// Wrapped lines continue under the text, past the dot, instead of at the left edge
			return {
				invalidate() {},
				render: (width: number) =>
					wrapTextWithAnsi(text, Math.max(10, width - 2)).map((line, i) => (i === 0 ? mark : "  ") + theme.fg(done ? "dim" : "toolTitle", line)),
			};
		},
		renderResult(result, { expanded }, theme, context) {
			// A group's first row draws every call's output in its tree
			if (groupOf.has(context.toolCallId) || !expanded) return empty();
			return new Text(expandedBody(theme, resultText(result as Result)), 0, 0);
		},
	});

	/** An edit or write row: "Update path" or "Write path", then a stats line and a diff preview. */
	const fileTool = (verb: string, diffOf: (result: any, args: any) => [stats: string, lines: string[]]): ToolRenderers => ({
		renderShell: "self",
		renderCall(args: any, theme, context) {
			return new Text(dot(theme, context) + theme.fg("toolTitle", `${verb} ${shortPath(args?.path, cwd)}`), 0, 0);
		},
		renderResult(result, { expanded, isPartial }, theme, context) {
			if (isPartial) return empty();
			if (context.isError) return errorText(theme, resultText(result as Result), expanded);
			const args = context.args as any;
			const [stats, lines] = diffOf(result, args);
			const shown = expanded ? lines : lines.slice(0, DIFF_PREVIEW_LINES);
			const more = lines.length - shown.length;
			const footer = more > 0 ? theme.fg("dim", `    … +${more} lines (${keyHint("app.tools.expand", "expand")})`) : undefined;
			const box = new Container();
			box.addChild(new Text(theme.fg("dim", `  └ ${stats}`), 0, 0));
			box.addChild(new DiffView(shown, theme, footer, String(args?.path ?? "")));
			return box;
		},
	});

	const renderers: Record<string, ToolRenderers> = {
		bash: groupedTool("bash"),
		read: groupedTool("read"),
		grep: groupedTool("grep"),
		find: groupedTool("find"),
		ls: groupedTool("ls"),
		edit: fileTool("Update", (result) => {
			const diff = String(result.details?.diff ?? "").split("\n").filter(Boolean);
			const added = diff.filter((l) => l.startsWith("+")).length;
			const removed = diff.filter((l) => l.startsWith("-")).length;
			return [`Added ${lineCount(added)}, removed ${lineCount(removed)}`, diff];
		}),
		// A new file shows as added lines, previewed like an edit's diff
		write: fileTool("Write", (_result, args) => {
			const lines = String(args?.content ?? "").replace(/\n$/, "").split("\n");
			const width = String(lines.length).length;
			return [`Wrote ${lineCount(lines.length)}`, lines.map((line, i) => `+${String(i + 1).padStart(width)} ${line}`)];
		}),
	};
	// Other extensions' tools keep their own drawing, without pi's colored box: indented under the status dot like
	// the rows above. Their renderer gets back its own component, not the wrapper, to reuse.
	type Framed = Component & { inner: Component };
	const frame = (inner: Component, mark: string): Framed => ({
		inner,
		invalidate: () => inner.invalidate(),
		render: (width: number) => inner.render(Math.max(10, width - 2)).map((line, i) => (i === 0 ? mark : "  ") + line),
	});
	const unframed = <C extends { lastComponent?: Component }>(context: C): C => ({ ...context, lastComponent: (context.lastComponent as Framed | undefined)?.inner });
	const otherTool = (toolName: string, own: ToolRenderers): ToolRenderers => ({
		renderShell: "self",
		renderCall(args: any, theme, context) {
			const mark = status(context) === "success" ? "  " : dot(theme, context);
			const first = Object.values(args ?? {}).find((v) => typeof v === "string") as string | undefined;
			const fallback = () => new Text(theme.fg("toolTitle", theme.bold(toolName)) + (first ? theme.fg("dim", ` ${first.split("\n")[0]}`) : ""), 0, 0);
			return frame(own.renderCall ? own.renderCall(args, theme, unframed(context)) : fallback(), mark);
		},
		renderResult(result, options, theme, context) {
			if (own.renderResult) return frame(own.renderResult(result, options, theme, unframed(context)), "  ");
			const text = resultText(result as Result);
			return options.expanded && text ? frame(new Text(expandedBody(theme, text), 0, 0), "  ") : empty();
		},
	});

	// Only the drawing changes: pi's own tools keep running, with their own schema and on/off state
	pi.registerToolRenderer((toolName, next) => {
		if (renderers[toolName]) return renderers[toolName];
		if (!kindOf(toolName)) {
			const own = next();
			// Tools that draw their own frame, like bg_run, already fit in
			return own && own.renderShell !== "self" ? otherTool(toolName, own) : own;
		}
		const own = groupedTool(toolName);
		if (kindOf(toolName) !== "mcp" && kindOf(toolName) !== "code") return own;
		// Expanded MCP and codemode results keep pi's own view, which shows images, limits long one-line JSON and
		// lists a script's nested calls. It gets no lastComponent, since that may be the empty component drawn
		// while the row was collapsed.
		const pis = next()?.renderResult;
		if (pis) pisResult.set(toolName, pis);
		return {
			...own,
			renderResult: (result, options, theme, context) =>
				!groupOf.has(context.toolCallId) && options.expanded && pis ? pis(result, { ...options, expanded: true }, theme, { ...context, lastComponent: undefined }) : own.renderResult!(result, options, theme, context),
		};
	});

	// pi only lists a tool's guidelines while the tool is on
	pi.on("before_agent_start", async (event) => {
		const guidelines = event.systemPromptOptions.toolGuidelines;
		for (const [name, rules] of Object.entries(FILE_TOOL_GUIDELINES)) guidelines[name] = [...(guidelines[name] ?? []), ...rules];
	});
}
