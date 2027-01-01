import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { relative, resolve, sep } from "node:path";
import {
	getLanguageFromPath,
	highlightCode,
	keyText,
	Theme,
	type ExtensionAPI,
	type ToolRenderers,
	generateDiffString,
} from "@earendil-works/pi-coding-agent";
import { backgroundAnsi, colorToOklch, type Component, Container, MouseRegion, oklchColor, sliceByColumn, Spacer, stripTerminalSequences, Text, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { commandNames, listNames } from "./command-names.ts";
import { shortCommand } from "./command.ts";
import { spread, strong } from "./look.ts";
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

// An edit shows about this many rows, or a few more if that finishes a place
const DIFF_ROWS = 12;
const MAX_DIFF_ROWS = 15;
const MIN_PLACE_ROWS = 6;
const SMALL_EDIT = 6;
const MAX_FILE_ROWS = 10;
const NEW_FILE_ROWS = 3;
const NEW_TEXT_ROWS = 6;
const MAX_FILE_NAMES = 6;
const HEADING = /^#{1,6} /;
const CLOSING = /^\s*[)\]}]/;
const MODIFIERS = String.raw`(?:(?:export|default|async|abstract|final|static|public|private|protected|pub(?:\(\w+\))?|unsafe) )*`;
// The last part is a method in JavaScript and alike, or a test
const DECLARATION = new RegExp(String.raw`^\s*${MODIFIERS}(?:(?:def|class|function|func|fn|interface|struct|enum|impl|trait|record)\b[^:]|type \w+.* (?:=|struct|interface)|const \w+ = (?:async )?(?:function\b|\(.*=>|\w+ =>))|^\s*${MODIFIERS}(?!(?:if|for|while|switch|catch|with|return)\b)(?:[gs]et )?[\w$#]+(?:<[^()]*>)?\(.*\{$`);
const PROGRAM = /\.(?:py|[cm]?[jt]sx?|go|rs|rb|java|kt|swift|sh|bash|zsh|lua|c|cc|cpp|h|hpp|php|r|jl)$/i;
const COMMENT = /^(?:#(?!\[|include\b|define\b)|\/\/)/;
const IMPORT = /^(?:import\b(?!\s*[(.])|from\s+\S+\s+import\b|use\s|using\s|package\s|#include\b|["']use |(?:const|var|let) .*= require\()/;
const HTML_PART = /<(?:title|h[1-3]|form|table)\b/i;
// Pi's diff takes seconds on longer files that changed completely
const MAX_REWRITE_LINES = 3000;
const MAX_REWRITE_BYTES = 300_000;
// What was in these stays out of the session: hidden files and folders, such as .env and .docker, and names that say so
const SECRETS = /(?:^|[\\/])(?:\.[^.\\/]|auth\.json$)|secret|credential|\.(?:pem|key)$/i;
const BG_RESET = "\x1b[49m";

type Kind = "bash" | "read" | "search" | "list" | "tools" | "mcp" | "code" | "fetch" | "start" | "status" | "kill";
// bg_run, bg_status and bg_kill are pi-background's, and join the group like shell commands when both are loaded
const KIND_OF: Record<string, Kind> = { bash: "bash", read: "read", grep: "search", find: "search", ls: "list", tool_search: "tools", codemode: "code", web_fetch: "fetch", bg_run: "start", bg_status: "status", bg_kill: "kill" };
const firstString = (args: any) => Object.values(args ?? {}).find((v) => typeof v === "string") as string | undefined;
const sourceOf = (toolName: string, args: any) => (toolName === "bash" || toolName === "bg_run" ? args?.command : toolName === "codemode" ? args?.code : undefined);
// Pi names MCP tools mcp__<server>__<tool>
const kindOf = (toolName: string): Kind | undefined => KIND_OF[toolName] ?? (toolName.startsWith("mcp__") ? "mcp" : undefined);
/** Whether a shell command only searches: one grep or rg, perhaps with its output cut or sorted. */
function isSearch(command: unknown): boolean {
	const bare = String(command ?? "").trim().replace(/^cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)\s*&&\s*/, "").replace(/'[^']*'|"(?:\\.|[^"\\$`])*"|\\./g, "Q").replace(/\s2>(?:&1|\/dev\/null)/g, "");
	return /^(?:git grep|[ef]?grep|rg)\s[^;&<>`$\n|]*(?:\|\s*(?:head|tail|sort|uniq|wc|cut|[ef]?grep|rg)\b[^;&<>`$\n|]*)*$/.test(bare);
}
const memberKind = (toolName: string, args: any): Kind => (toolName === "bash" && isSearch(args?.command) ? "search" : kindOf(toolName)!);
/** grep and rg exit with 1 when they find nothing, which Pi reports as an error. */
const foundNothing = (kind: Kind, result?: Result) => kind === "search" && /^(?:\(no output\)\s*)?Command exited with code 1$/.test(result ? resultText(result).trim() : "");
const VERBS: Record<Kind, [done: string, running: string, one: string, many: string]> = {
	bash: ["Ran", "Running", "shell command", "shell commands"],
	read: ["Read", "Reading", "file", "files"],
	search: ["Searched for", "Searching for", "pattern", "patterns"],
	list: ["Listed", "Listing", "directory", "directories"],
	tools: ["Ran", "Running", "tool search", "tool searches"],
	mcp: ["Called", "Calling", "MCP tool", "MCP tools"],
	code: ["Ran", "Running", "codemode script", "codemode scripts"],
	fetch: ["Fetched", "Fetching", "page", "pages"],
	start: ["Started", "Starting", "background job", "background jobs"],
	status: ["Checked", "Checking", "background job", "background jobs"],
	kill: ["Stopped", "Stopping", "background job", "background jobs"],
};

interface Member {
	id: string;
	kind: Kind;
	toolName: string;
	args: any;
	label: string;
	done: boolean;
	error: boolean;
	// By the user, with escape
	stopped?: boolean;
	// Failed, but the same command passed later in the turn
	passedLater?: boolean;
	latest?: string;
	result?: Result;
}

interface Group {
	members: Member[];
	started: number;
	ended?: number;
	timer?: NodeJS.Timeout;
	// Opened or folded by a click, overriding ctrl+o for this group until ctrl+o is toggled
	open?: boolean;
	openUnder?: boolean;
	// Opened by a click on "2 failed", so it shows only those
	failedOnly?: boolean;
}

/** The calls between two replies, which can fold into one line once the user sends their next message. */
interface Work extends Pick<Group, "open" | "openUnder"> {
	ids: string[];
	groups: Set<Group>;
	files: Array<{ id: string; toolName: string; args: any; result?: Result; isError?: boolean }>;
	isEarlier?: boolean;
}

type Result = { content: Array<{ type: string; text?: string }>; details?: unknown };

function resultText(result: Result): string {
	return result.content
		.filter((c) => c.type === "text")
		.map((c) => c.text ?? "")
		.join("\n");
}

function shortPath(path: unknown, cwd: string): string {
	const p = String(path ?? "…");
	const rel = relative(cwd, p);
	return rel && !rel.startsWith("..") && !rel.startsWith("/") ? rel : p.startsWith(homedir() + sep) ? `~${p.slice(homedir().length)}` : p;
}

/** A file outside the project with the start of its path and its last three folders, which say most about it. */
const withoutMiddle = (path: string) => path.replace(/^(~?[/\\]|[a-z]:[/\\])(?:[^/\\]+[/\\]){2,}((?:[^/\\]+[/\\]){3}[^/\\]+)$/i, (_, start: string, end: string) => `${start}…${start.at(-1)}${end}`);

/** A file's path with its folder dim and its name bold. When there's no room for all of it, the folder loses its start. */
function fileName(theme: any, path: string, room: number): string {
	const at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1;
	const name = truncateToWidth(path.slice(at), Math.max(1, room));
	const left = room - visibleWidth(name);
	let folder = path.slice(0, at);
	if (visibleWidth(folder) > left) {
		const parts = folder.match(/[^/\\]*[/\\]/g) ?? [];
		while (parts.length && visibleWidth(parts.join("")) + 2 > left) parts.shift();
		folder = left >= 2 ? `…${path[at - 1]}${parts.join("")}` : "";
	}
	return theme.fg("dim", folder) + strong(theme, name);
}

/** A page's site and path. The query is left out, since it's often long and encoded; the opened row shows the whole address. */
const page = (url: unknown) => String(url ?? "").replace(/^https?:\/\/(www\.)?/, "").replace(/[/?#]*(\?.*|#.*)?$/, "");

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
		case "bg_run":
			return `Background ${String(args?.name ?? "").trim() || `$ ${shortCommand(String(args?.command ?? ""), cwd)}`}`;
		case "bg_status":
			return `Background status ${args?.id ?? "(all)"}`;
		case "bg_kill":
			return `Background kill ${args?.id ?? ""}`;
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
			const first = firstString(args);
			return `${server}/${tool.join("__")}${first ? ` "${first.split("\n")[0]}"` : ""}`;
		}
	}
}

/** The names of what a group's commands ran, or undefined when one has no name or there are too many. */
function namesOf(members: Member[]): string | undefined {
	const named = members.filter((m) => m.kind === "bash").map((m) => commandNames(String(m.args?.command ?? "")));
	return named.length && named.every((command) => command !== undefined) ? listNames(named.flatMap(({ names }) => names)) : undefined;
}

function summary(group: Group, running: boolean, names?: string): string {
	const counts = new Map<Kind, number>();
	for (const m of group.members) counts.set(m.kind, (counts.get(m.kind) ?? 0) + 1);
	const parts = [...counts].map(([kind, n]) => {
		const [done, active, one, many] = VERBS[kind];
		// One job goes by its name or id, as its report will
		const job = kind === "start" && n === 1 && !running ? group.members.find((m) => m.kind === kind) : undefined;
		const name = String(job?.args?.name ?? "").trim();
		const id = job?.result && /\bbg\d+\b/.exec(resultText(job.result))?.[0];
		if (kind === "bash" && names) return `ran ${names}`;
		if (name || id) return `started ${name ? `"${truncateToWidth(name, 50, "…")}"` : id}`;
		return `${(running ? active : done).toLowerCase()} ${n} ${n === 1 ? one : many}`;
	});
	const text = parts.join(", ");
	return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A JSON answer with a line per value, and the text in it with its own lines instead of \\n. */
function readableJson(text: string): string[] | undefined {
	// Parsing rounds numbers this long
	if (/[:[,]\s*-?\d{16}/.test(text)) return undefined;
	try {
		const value = JSON.parse(text);
		if (!value || typeof value !== "object") return undefined;
		return JSON.stringify(value, null, 2).split("\n").flatMap((line) => {
			const indent = /^ */.exec(line)![0] + "  ";
			return line.replace(/\\(.)/g, (all, c) => (c === "n" ? `\n${indent}` : c === "t" ? "  " : c === "u" || c === "r" ? all : c)).split("\n");
		});
	} catch {
		return undefined;
	}
}

function clip(lines: string[]): [shown: string, more: string] {
	return [lines.slice(0, 60).join("\n"), lines.length > 60 ? `... ${lines.length - 60} more lines` : ""];
}

const groupState = (group: Group) => ({ running: group.members.some((m) => !m.done), failed: group.members.filter((m) => m.error).length });
// Only failures get a dot, so they stand out while scrolling
const failMark = (theme: any, failed: unknown) => (failed ? theme.fg("error", "● ") : "  ");
const failNote = (theme: any, text: string) => (text ? theme.fg("dim", " · ") + theme.bold(theme.fg("error", text)) : "");
const failText = ({ members }: Group) => {
	const failed = members.filter((m) => m.error).length;
	return failed ? `${failed} failed` : "";
};

/** What a line of output starts with when it says what went wrong, such as "TypeError:" or "FAILED". */
const ERROR = /^(?:[\w.]*(?:Error|Exception)|error(?:\[\w+\])?|ERROR|FAILED|fatal|panic)\b:?(?=[^:]{0,40}:?\s\S)/;

/** The line of a failed call's output that says what went wrong, or else its last one, such as "exited with code 2". */
function reason(result: Result): string {
	const lines = stripTerminalSequences(resultText(result)).split("\n").map((line) => line.replace(/^E\s+/, "").replace(/[\x00-\x1f\x7f]/g, " ").trim()).filter(Boolean);
	const error = lines.filter((line) => ERROR.test(line) && !/^error:? command exited/i.test(line)).at(-1);
	// The test's name says more than its path, and Node's error codes only repeat the error's name
	return (error ?? lines.at(-1) ?? "").replace(/^FAILED \S*::/, "FAILED ").replace(/^(\w+) \[ERR_\w+\]/, "$1").replace(/^Command exited/, "exited");
}

/** What a test run or linter reported, such as "12 passed". A pipe such as "| tail" hides its failure from the exit code. */
function outcome({ kind, result }: Member): { text: string; bad: boolean } | undefined {
	if (kind !== "bash" || !result) return undefined;
	for (const line of stripTerminalSequences(resultText(result).trimEnd().split("\n").slice(-12).join("\n")).split("\n").reverse()) {
		const counts = [...line.matchAll(/\b(\d+) (passed|failed)\b/g)].filter(([, n]) => n !== "0");
		if (counts.length) return { text: counts.map(([text]) => text).join(", "), bad: counts.some(([, , word]) => word === "failed") };
		// Node prints its passes before its failures
		const node = /^(?:ℹ|#) (pass|fail) ([1-9]\d*)$/.exec(line.trim());
		if (node) return { text: `${node[2]} ${node[1]}ed`, bad: node[1] === "fail" };
		const errors = /^Found (\d+ errors?)\b/.exec(line)?.[1];
		if (errors) return { text: errors, bad: !errors.startsWith("0 ") };
		if (/^All checks passed/.test(line)) return { text: "all checks passed", bad: false };
	}
	return undefined;
}

/** A bash call's command without what only sets it up, such as "uv run --with pytest". */
const bare = ({ args, label }: Member): string => {
	const named = commandNames(String(args?.command ?? ""));
	return named ? (named.whole ?? listNames(named.names) ?? label.slice(2)) : label.slice(2);
};
/** The words that tell whether two commands do the same, apart from flags and further files. Scripts in a command count whole. */
const gist = (call: Member) => (/<<|\s-[ce]\s/.test(String(call.args?.command)) ? String(call.args?.command) : bare(call).split(/[|&;<>]/)[0].split(/\s+/).filter((word) => word && !word.startsWith("-")).slice(0, 4).join(" "));

const outcomeNote = (theme: any, members: Member[], folded = false): string => {
	const last = members.map(outcome).filter((found) => found !== undefined).at(-1);
	return last ? theme.fg("dim", " · ") + theme.fg(folded ? "dim" : last.bad ? "error" : "muted", last.text) : "";
};

/** Whether a call ended because the user pressed escape, which Pi reports as an error. */
const wasStopped = (result?: Result) => /(?:^|\n)(?:Operation|Command) aborted$/.test(result ? resultText(result).trimEnd() : "");
const stopNote = (theme: any, group: Group) => (group.members.some((m) => m.stopped) ? theme.fg("dim", " · stopped") : "");

/** A call, in at most the given room, and what it printed, on one line. */
function callLine(theme: any, call: Member, output: string, width: number, room: number): string {
	const name = theme.fg("muted", `  ${call.kind === "fetch" ? page(call.args?.url) : call.kind === "bash" ? `$ ${bare(call)}` : call.label}`);
	const more = theme.fg("muted", "…");
	return truncateToWidth(output ? `${truncateToWidth(name, Math.floor(room), more)}${theme.fg("dim", " · ")}${output}` : name, width, more);
}

const seconds = (group: Group) => Math.round(((group.ended ?? Date.now()) - group.started) / 1000);

function groupHead(group: Group, theme: any): string {
	const { running, failed } = groupState(group);
	return failMark(theme, failed) + theme.fg("toolTitle", `${summary(group, running)}${running ? "…" : ""}`) + failNote(theme, failText(group)) + stopNote(theme, group);
}

/** How long a group took, at the end of its line while it runs or is open. Unknown for calls from before Pi started. */
const took = (group: Group, theme: any) => ((group.ended || group.members.some((m) => !m.done)) && seconds(group) ? theme.fg("dim", `${seconds(group)}s`) : "");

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
	const n = Number.parseInt(hex.length < 7 ? hex.slice(1, 4).replace(/./g, "$&$&") : hex.slice(1, 7), 16);
	return [n >> 16, (n >> 8) & 255, n & 255];
};

const PALETTES = {
	dark: {
		shikiTheme: "dark-plus-pi",
		adjust: brighten,
		defaultFg: "#D4D4D4",
		typeFg: "#4EC9B0",
		variableFg: "#9CDCFE",
	},
	light: {
		shikiTheme: "light-plus-pi",
		adjust: rgb,
		defaultFg: "#000000",
		typeFg: "#267F99",
		variableFg: "#001080",
	},
};
// Only the default themes have colors for the Python names their grammar leaves unscoped
type Palette = Pick<(typeof PALETTES)["dark"], "shikiTheme" | "adjust" | "defaultFg"> & { typeFg?: string; variableFg?: string };

/** The theme picked with "polish": { "codeTheme": ... } in Pi's settings, instead of the default for a dark or light theme. */
let codeTheme: Palette | undefined;
const paletteFor = (theme: any): Palette => codeTheme ?? (theme?.appearance === "light" ? PALETTES.light : PALETTES.dark);

/** Loads one of Shiki's themes by name, or a VS Code theme from a .json file. */
async function loadCodeTheme(picked: string, highlighter: HighlighterCore): Promise<Palette> {
	const theme = picked.endsWith(".json")
		? { ...JSON.parse(readFileSync(resolve(picked.replace(/^~(?=[\\/])/, homedir())), "utf8")), name: picked }
		: (await import(`@shikijs/themes/${picked}`)).default;
	await highlighter.loadTheme(theme);
	return { shikiTheme: theme.name, adjust: rgb, defaultFg: highlighter.getTheme(theme.name).fg };
}

/**
 * The backgrounds of changed lines, and of the changed words in them: the same green and red in every theme, a bit lighter
 * than the terminal's background, or darker than a light one. Colors mixed from the theme's own turned gray or olive.
 */
function diffBands(theme: any) {
	const mode = theme.getColorMode();
	// Pi only gives the terminal's background through a theme with empty colors, which stand for the terminal's own
	const empty: any = Object.fromEntries(Object.keys(theme.colors).map((token) => [token, ""]));
	const { l } = colorToOklch(new Theme(empty, {} as any, mode, { appearance: theme.appearance }).colors.userMessageBg);
	const [green, red] = [150, 20];
	const band = (lightness: number, chroma: number, hue: number) => backgroundAnsi(oklchColor(lightness, chroma, hue), mode);
	if (l > 0.6) return { addedBg: band(l - 0.035, 0.045, green), removedBg: band(l - 0.055, 0.035, red), addedWordBg: band(l - 0.11, 0.1, green), removedWordBg: band(l - 0.13, 0.08, red) };
	// Near black there's no room for color
	const dark = Math.max(l, 0.2);
	return { addedBg: band(dark + 0.034, 0.043, 163), removedBg: band(dark + 0.028, 0.053, 12), addedWordBg: band(dark + 0.13, 0.085, green), removedWordBg: band(dark + 0.13, 0.11, red) };
}

const PY_BUILTIN_TYPES = new Set(["bool", "bytearray", "bytes", "complex", "dict", "float", "frozenset", "int", "list", "object", "set", "str", "tuple", "type"]);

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
		const paint = (hex: string, text: string, italic = false) => {
			const [r, g, b] = palette.adjust(hex);
			return `\x1b[38;2;${r};${g};${b}m${italic ? "\x1b[3m" : ""}${text}${italic ? "\x1b[23m" : ""}\x1b[39m`;
		};
		const { defaultFg, typeFg, variableFg } = palette;
		const modules = lang === "python" && typeFg ? pythonModules(code, path) : undefined;
		return shiki.codeToTokensBase(code, { lang, theme: palette.shikiTheme }).map((line) =>
			line
				.map((t) => {
					const color = t.color ?? defaultFg;
					// Python names the grammar leaves unscoped: color them like Neovim's tree-sitter + LSP does
					if (modules && typeFg && variableFg && color.toUpperCase().startsWith(defaultFg)) {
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
	// A word diff of values[1:]: to values: can keep the wrong colon, so text that was only added or removed is one piece
	const [short, long, spans] = before.length < after.length ? [before, after, added] : [after, before, removed];
	let start = 0;
	while (start < short.length && short[start] === long[start]) start++;
	const end = start + long.length - short.length;
	const inWord = (at: number) => /^\w\w$/.test(long.slice(at - 1, at + 1));
	if (end > start && long.slice(end) === short.slice(start) && !inWord(start) && !inWord(end)) {
		if (short.trim().length < 0.3 * long.trim().length) return undefined;
		spans.push([start, end]);
		return [removed, added];
	}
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
	// A changed indent only stands out when nothing else changed
	if (before.trim() === after.trim()) return [removed, added];
	const pastIndent = (spans: Span[], line: string) => spans.map(([from, to]): Span => [Math.max(from, indentOf(line)), to]).filter(([from, to]) => from < to);
	return [pastIndent(removed, before), pastIndent(added, after)];
}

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

/** The code of a diff line, without its sign and number. */
const codeOf = (line: string) => /^[+\- ]\s*\d*\s(.*)$/.exec(line)?.[1] ?? line.slice(1);

const linesOf = (file: string) => {
	try {
		return readFileSync(file, "utf8").split(/\r?\n/);
	} catch {
		return undefined;
	}
};
const hasCode = (line: string) => codeOf(line).trim() !== "";

const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i);
const indentOf = (code: string) => /^\s*/.exec(code)![0].length;
const isChange = (line: string) => /^[+-]/.test(line);
const TEXT = /\.(mdx?|txt|rst)$/i;
const isMarkdown = (path: string) => /\.mdx?$/i.test(path);
const isSkip = (line: string) => /^\s+\.\.\.$/.test(line);

/** Markdown without its code blocks, where a # starts a comment. */
function withoutCodeBlocks(code: string[]): string[] {
	let open = "";
	return code.map((line) => {
		const fence = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
		if (fence && !open) open = fence;
		// Only a fence as long as the first closes it, so an example can hold a shorter one
		else if (fence?.startsWith(open)) open = "";
		return open || fence ? "" : line;
	});
}

/** What a new text is about: its first headings, or else its first lines, drawn like the unchanged lines of a diff. */
function outline(theme: any, text: string, path: string): Component {
	const lines = text.trimEnd().split("\n");
	const prose = isMarkdown(path) ? withoutCodeBlocks(lines) : lines;
	const filled = range(0, lines.length).filter((i) => lines[i].trim());
	// The main headings first, and then as many of the ones below them as fit
	const level = (i: number) => /^#+/.exec(lines[i].trim())?.[0].length ?? 0;
	const headings = isMarkdown(path) ? filled.filter((i) => HEADING.test(prose[i] ?? "")).sort((a, b) => level(a) - level(b) || a - b) : [];
	const rows: Array<number | string> = filled.length > NEW_TEXT_ROWS + 1 ? (headings.length > 1 ? headings : filled).slice(0, NEW_TEXT_ROWS).sort((a, b) => a - b) : filled;
	if (rows.length < filled.length) rows.push(`⋯ ${lines.length - rows.length} lines hidden`);
	const width = String(lines.length).length;
	// Only highlights a long text as far as it shows
	const last = Math.max(0, ...rows.filter((row) => typeof row === "number"));
	return new DiffView(lines.slice(0, last + 1).map((line, i) => ` ${String(i + 1).padStart(width)} ${line}`), theme, path, true, rows);
}

/** What a long new file has in it: its functions or classes, or else its first lines. */
function previewOfFile(lines: string[], path: string): Array<number | string> {
	const all = lines.map((_, i) => i);
	if (lines.length <= MAX_FILE_ROWS) return all;
	// "More" would sound like they all come after these rows
	const more = (rows: number[]) => [...rows, `⋯ ${lines.length - rows.length} ${rows[0] > lines.findIndex(hasCode) ? "lines hidden" : "more lines"}`];
	const codes = lines.map(codeOf);
	const names = all.filter((i) => DECLARATION.test(codes[i]) || (/\.html?$/i.test(path) && HTML_PART.test(codes[i])));
	if (names.length > 1) return more(names.slice(0, MAX_FILE_NAMES));
	const code = all.filter((i) => hasCode(lines[i]));
	if (!names.length && PROGRAM.test(path)) {
		const first = firstStatement(codes);
		return more(code.filter((i) => i >= first).slice(0, NEW_FILE_ROWS));
	}
	const start = Math.max(0, code.indexOf(names[0]));
	return more(code.slice(Math.max(0, Math.min(start, code.length - NEW_FILE_ROWS))).slice(0, NEW_FILE_ROWS));
}

/** Where a program does something, after its opening comments, docstring and imports, which say little about it. */
function firstStatement(codes: string[]): number {
	const skipTo = (i: number, end: (code: string) => boolean) => {
		while (i < codes.length && !end(codes[i])) i++;
		return i;
	};
	for (let i = 0; i < codes.length; i++) {
		const code = codes[i].trim();
		const quotes = /^[rbu]?("""|''')/i.exec(code)?.[1];
		if (quotes) {
			if (code.split(quotes).length < 3) i = skipTo(i + 1, (line) => line.includes(quotes));
		} else if (code.startsWith("/*")) {
			i = skipTo(i, (line) => line.includes("*/"));
		} else if (code && !COMMENT.test(code)) {
			if (!IMPORT.test(code)) return i;
			if (/[({]$/.test(code)) i = skipTo(i + 1, (line) => /^\s*[)}]/.test(line));
		}
	}
	return 0;
}

/** The function, class or heading that code with this indent is in, looking up from the line before it. */
function scopeAbove(code: string[], indent: number, headings: boolean): number {
	for (let i = code.length - 1; i >= 0; i--) {
		if (headings) {
			if (HEADING.test(code[i])) return i;
			continue;
		}
		if (indent === 0) return -1;
		// A closing bracket ends something else, or a signature of several lines
		if (!code[i].trim() || CLOSING.test(code[i]) || indentOf(code[i]) >= indent) continue;
		indent = indentOf(code[i]);
		if (DECLARATION.test(code[i]) || (indent === 0 && /\w/.test(code[i]))) return i;
	}
	return -1;
}

/** A diff without the lines that were only replaced by themselves, as the last line is when text is added after it. */
const withoutSame = (diff: string[]) =>
	diff.flatMap((line, i) => {
		const isSame = (old?: string, now?: string) => old?.[0] === "-" && now?.[0] === "+" && codeOf(old) === codeOf(now);
		return isSame(line, diff[i + 1]) ? [` ${line.slice(1)}`] : isSame(diff[i - 1], line) ? [] : [line];
	});

/** Pi gives unchanged lines their old number, which seems to run backward after an added line. */
function withNewNumbers(diff: string[]): string[] {
	let offset = 0;
	return diff.map((line) => {
		offset += line[0] === "+" ? 1 : line[0] === "-" ? -1 : 0;
		return line.replace(/^ (\s*\d+)/, (_, n: string) => ` ${String(Number(n) + offset).padStart(n.length)}`);
	});
}

/**
 * What an edit shows until it's opened: each changed place under a line that says where it is, with an empty row
 * between places. `file` is the file after the edit, to find a function that starts above the diff's own lines.
 */
function previewOfEdit(diff: string[], path: string, file: string[] | undefined): { lines: string[]; rows: Array<number | string> } {
	const headings = isMarkdown(path);
	const codeOnly = diff.some((line) => isChange(line) && hasCode(line));
	const matters = (line: string) => isChange(line) && (!codeOnly || hasCode(line));

	// A removed line has its old number, and stands where the next new one is
	let next: number | undefined;
	const newNumber = diff.map((line) => {
		const n = line[0] === "-" && next !== undefined ? next : Number(/^.\s*(\d+)/.exec(line)?.[1]);
		next = line[0] === "-" ? n : n + 1;
		return n;
	});
	// The file may have changed again since the edit
	const matching = file && diff.every((line, i) => line[0] === "-" || isSkip(line) || file[newNumber[i] - 1] === codeOf(line)) ? file : undefined;
	const current = headings && matching ? withoutCodeBlocks(matching) : matching;

	// Changes with at most two unchanged lines between them are one place, and show those lines
	const places: number[][] = [];
	diff.forEach((line, i) => {
		if (!matters(line)) return;
		const place = places.at(-1);
		const between = place ? range(place.at(-1)! + 1, i).filter((k) => !isChange(diff[k])) : [];
		if (place && between.length <= 2 && !between.some((k) => isSkip(diff[k]))) place.push(...between, i);
		else places.push([i]);
	});

	const lines: string[] = [];
	const at: number[] = [];
	const landmarks: Array<number | undefined> = [];
	let copied = 0;
	// Functions that are already on screen, by line number
	const named = new Set<number>();
	const copyTo = (end: number) => {
		for (; copied < end; copied++) at[copied] = lines.push(diff[copied]) - 1;
	};
	// More places than rows never fit
	for (const place of places.slice(0, MAX_DIFF_ROWS)) {
		const first = place[0];
		let start = first;
		while (start > 0 && !isSkip(diff[start - 1])) start--;
		const code = codeOf(diff[first]);
		landmarks.push(undefined);
		const own = place.filter((i) => diff[i][0] !== "-").map((i) => newNumber[i]);
		// A change that starts with a function or heading says where it is itself
		if (headings ? HEADING.test(code) && current?.[newNumber[first] - 1] !== "" : DECLARATION.test(code) || /^\s*(?:@|#\[)/.test(code)) {
			own.forEach((n) => named.add(n));
			continue;
		}

		const above = range(start, first).filter((i) => diff[i][0] !== "-");
		const indent = place.reduce((least, i) => (matters(diff[i]) ? Math.min(least, indentOf(codeOf(diff[i]))) : least), Infinity);
		// In Markdown only the file tells whether a # is in a code block
		const near = headings && current ? undefined : above[scopeAbove(above.map((i) => codeOf(diff[i])), indent, headings)];
		const far = near === undefined && current ? scopeAbove(current.slice(0, newNumber[first] - 1), indent, headings) + 1 : 0;
		const scope = near === undefined ? far : newNumber[near];
		const isNewScope = scope > 0 && !named.has(scope);
		[scope, ...own].forEach((n) => named.add(n));
		if (isNewScope && near === undefined) {
			copyTo(start);
			const width = (/^.(\s*\d+)/.exec(diff[first])?.[1] ?? "").length;
			landmarks[landmarks.length - 1] = lines.push(` ${String(scope).padStart(width)} ${current![scope - 1]}`) - 1;
			continue;
		}
		const before = above.filter((i) => diff[i][0] === " " && (hasCode(diff[i]) || indent === 0) && !CLOSING.test(codeOf(diff[i]))).at(-1);
		const landmark = isNewScope && near !== undefined && diff[near][0] === " " ? near : before;
		copyTo(first);
		if (landmark !== undefined && hasCode(diff[landmark])) landmarks[landmarks.length - 1] = at[landmark];
	}
	copyTo(diff.length);

	const rowsOf = (places: number[][]): { rows: Array<number | string>; isWhole: boolean } => {
		const rows: Array<number | string> = [];
		let shown = 0;
		let isWhole = true;
		for (const place of places) {
			const landmark = landmarks[shown];
			const start = landmark === undefined || place.some((i) => at[i] === landmark) ? [] : [landmark];
			const gap = rows.length ? 1 : 0;
			// With its empty lines if there's room, since they keep two new functions apart
			const spaced = [...start, ...range(at[place[0]], at[place.at(-1)!] + 1)];
			const whole = rows.length + gap + spaced.length <= DIFF_ROWS ? spaced : [...start, ...place.map((i) => at[i])];
			isWhole = rows.length < DIFF_ROWS && rows.length + gap + whole.length <= MAX_DIFF_ROWS;
			const room = DIFF_ROWS - rows.length - gap;
			if (!isWhole && room < MIN_PLACE_ROWS) break;
			if (gap) rows.push("");
			rows.push(...(isWhole ? whole : startAndEnd(lines, whole, room)));
			shown++;
			if (!isWhole) break;
		}
		const more = places.slice(shown);
		if (more.length) rows.push(`⋯ ${more.length} more ${more.length === 1 ? "place" : "places"}${signCounts(more.flat().map((i) => diff[i]))}`);
		return { rows, isWhole };
	};

	// A small edit also shows the code around its changes, unless that hides one of them
	if (!headings && places.flat().filter((i) => matters(diff[i])).length <= SMALL_EDIT) {
		const around = rowsOf(places.map((place) => withCodeAround(diff, place, places.length === 1 ? 2 : 1)));
		if (around.isWhole) return { lines, rows: around.rows };
	}
	return { lines, rows: rowsOf(places).rows };
}

/** A changed place with up to `most` lines on each side, from the line that opens its block to the block's end. */
function withCodeAround(diff: string[], place: number[], most: number): number[] {
	const indent = (i: number) => (diff[i]?.[0] === " " && !isSkip(diff[i]) && hasCode(diff[i]) ? indentOf(codeOf(diff[i])) : -1);
	const own = Math.min(...place.filter((i) => hasCode(diff[i])).map((i) => indentOf(codeOf(diff[i]))));
	// Outside a function, the lines around it say little
	if (!own || own === Infinity) return place;
	const [before, after]: number[][] = [[], []];
	for (let i = place[0] - 1; before.length < most && indent(i) >= 0 && (!before.length || indent(i + 1) >= own); i--) before.unshift(i);
	for (let i = place.at(-1)! + 1; after.length < most && indent(i) >= own && !DECLARATION.test(codeOf(diff[i])); i++) after.push(i);
	return [...before, ...place, ...after];
}

const signCounts = (lines: string[]) =>
	["+", "-"].map((sign) => [sign, lines.filter((line) => line[0] === sign).length] as const).map(([sign, n]) => (n ? ` ${sign}${n}` : "")).join("");

/** The part of a long place that fits: its old and new start, its functions, the end of its new code, and more of it. */
function startAndEnd(lines: string[], place: number[], room: number): Array<number | string> {
	const changes = place.filter((i) => isChange(lines[i]));
	const [before, after] = ["-", "+"].map((sign) => changes.filter((i) => lines[i][0] === sign));
	const landmark = isChange(lines[place[0]]) ? [] : [place[0]];
	const side = after.length ? after : before;
	const end = side.slice(-2);
	// The function that the end is in, or it would seem to belong to the code shown above it
	const inside = end.map((i) => codeOf(lines[i])).filter((code) => !CLOSING.test(code));
	const owner = inside.length ? side[scopeAbove(side.slice(0, -2).map((i) => codeOf(lines[i])), Math.min(...inside.map(indentOf)), false)] : undefined;
	const names = side.filter((i) => DECLARATION.test(codeOf(lines[i]))).slice(0, 4);
	// What was removed matters more than how it ended
	const order = [...new Set([...landmark, ...(after.length ? [...end, owner] : []), before[0], after[0], ...names, ...end, after[1], before[1], after[2], ...after, ...before].filter((i) => i !== undefined))];
	const withMarks = (shown: number[]) =>
		[...shown, undefined].flatMap((i, k): Array<number | string> => {
			const skipped = k ? place.slice(place.indexOf(shown[k - 1]) + 1, i === undefined ? undefined : place.indexOf(i)).filter((n) => hasCode(lines[n])) : [];
			const isMixed = new Set(skipped.map((n) => lines[n][0]).filter((sign) => sign !== " ")).size > 1;
			// The mark takes a row too, so a single line is shown instead
			const mark = skipped.length > 1 ? [`⋯ ${skipped.length} lines${isMixed ? signCounts(skipped.map((n) => lines[n])) : ""}`] : skipped;
			return i === undefined ? mark : [...mark, i];
		});
	for (let n = room; ; n--) {
		const rows = withMarks(order.slice(0, n).sort((a, b) => a - b));
		if (rows.length <= room || n === 1) return rows;
	}
}

/** Which removed line became which added one: the most alike, in order, so a line added before them doesn't shift them. */
function pairs(bodies: string[], removed: number[], added: number[]): Array<[number, number]> {
	const alike = (r: number, a: number) => {
		const [x, y] = [bodies[r].trim(), bodies[a].trim()];
		const [short, long] = [Math.min(x.length, y.length), Math.max(x.length, y.length, 1)];
		let start = 0;
		while (start < short && x[start] === y[start]) start++;
		let end = 0;
		while (end < short - start && x.at(-1 - end) === y.at(-1 - end)) end++;
		return start + end >= long * 0.3 ? (start + end) / long : 0;
	};
	const inOrder = removed.slice(0, added.length).map((r, k): [number, number] => [r, added[k]]);
	if (removed.length * added.length > 400 || (removed.length === added.length && inOrder.every(([r, a]) => alike(r, a)))) return inOrder;
	// The best score for the lines from r and a on, and the pairs that give it
	let next = added.concat(0).map(() => ({ score: 0, found: [] as Array<[number, number]> }));
	for (const r of [...removed].reverse()) {
		const row = [{ score: 0, found: [] as Array<[number, number]> }];
		for (let k = added.length - 1; k >= 0; k--) {
			const score = alike(r, added[k]);
			const options = [next[k], row[0], ...(score ? [{ score: score + next[k + 1].score, found: [[r, added[k]] as [number, number], ...next[k + 1].found] }] : [])];
			row.unshift(options.reduce((best, option) => (option.score > best.score ? option : best)));
		}
		next = row;
	}
	return next[0].found;
}

class DiffView implements Component {
	private highlighted: string[];
	/** For a replaced line, what comes before its first change, and how wide the longer side is up to a bit after its last one. */
	private unchangedStart = new Map<number, { start: string; width: number }>();
	private bands: ReturnType<typeof diffBands>;
	private cachedRender?: { width: number; lines: string[] };

	constructor(
		private lines: string[],
		private theme: any,
		path = "",
		// Every line of a new file is added, so only the numbers and signs say so and the code stays easy to read
		private isNew = false,
		// Text is a row of its own, such as an empty one between two places
		private rows: Array<number | string> = lines.map((_, i) => i),
		private wraps = false,
	) {
		const palette = paletteFor(theme);
		const bands = (this.bands = diffBands(theme));
		// Highlight each side of a place as one snippet so multi-line strings and docstrings color correctly
		const bodies = lines.map((line) => codeOf(line).replace(/\t/g, "    "));
		const lang = getLanguageFromPath(path);
		const places: number[][] = [[]];
		lines.forEach((line, i) => (/^\s+\.\.\.$/.test(line) ? places.push([]) : places.at(-1)!.push(i)));
		const side = (skip: string) => {
			const colored = new Map<number, string>();
			for (const place of places) {
				const index = place.filter((i) => lines[i][0] !== skip);
				const code = index.map((i) => bodies[i]).join("\n");
				// A docstring that ends here began in the lines above, which the diff leaves out
				const quotes = lang === "python" ? (code.match(/"""|'''/g) ?? []) : [];
				const [above, below] = quotes.length % 2 ? code.split(quotes[0], 2) : [];
				const endsHere = below !== undefined && /^[ \t]*(\n|$)/.test(below) && !/[:=(,]\s*$/.test(above) && !/^.\s*1 /.test(lines[index[0]]);
				const start = endsHere ? `${quotes[0]}\n` : "";
				const highlighted = (shikiLines(start + code, path, palette) ?? (lang ? highlightCode(start + code, lang) : [])).slice(start ? 1 : 0);
				if (highlighted.length === index.length) index.forEach((i, k) => colored.set(i, highlighted[k]));
			}
			return colored;
		};
		const [before, after] = [side("+"), side("-")];
		// Pi's "..." for skipped lines is the only line without a number
		this.highlighted = bodies.map((b, i) => (/^\s+\.\.\.$/.test(lines[i]) ? theme.fg("dim", b) : ((lines[i][0] === "-" ? before : after).get(i) ?? theme.fg("toolTitle", b))));

		const shown = new Set(rows);
		for (let i = 0; i < lines.length; ) {
			if (lines[i][0] !== "-") {
				i++;
				continue;
			}
			let removedEnd = i;
			while (removedEnd < lines.length && lines[removedEnd][0] === "-") removedEnd++;
			let addedEnd = removedEnd;
			while (addedEnd < lines.length && lines[addedEnd][0] === "+") addedEnd++;
			for (const [r, a] of pairs(bodies, range(i, removedEnd), range(removedEnd, addedEnd))) {
				// Changed words say nothing without the line they are compared with
				if (!shown.has(r) || !shown.has(a)) continue;
				let same = 0;
				while (same < bodies[r].length && bodies[r][same] === bodies[a][same]) same++;
				const width = Math.max(visibleWidth(bodies[r]), visibleWidth(bodies[a]));
				let rest = 0;
				while (rest < Math.min(bodies[r].length, bodies[a].length) - same && bodies[r].at(-1 - rest) === bodies[a].at(-1 - rest)) rest++;
				[r, a].forEach((n) => this.unchangedStart.set(n, { start: bodies[r].slice(0, same), width: width - Math.max(0, rest - 12) }));
				// Only a tab that became spaces, or the other way around
				const indent: Span = [0, indentOf(bodies[r])];
				const spans: [Span[], Span[]] | undefined = bodies[r] === bodies[a] && codeOf(lines[r]) !== codeOf(lines[a]) ? [[indent], [indent]] : changedSpans(bodies[r], bodies[a]);
				if (!spans) continue;
				this.highlighted[r] = withBackground(this.highlighted[r], spans[0], bands.removedWordBg, bands.removedBg);
				this.highlighted[a] = withBackground(this.highlighted[a], spans[1], bands.addedWordBg, bands.addedBg);
			}
			i = addedEnd;
		}
	}

	render(width: number): string[] {
		if (this.cachedRender?.width === width) return this.cachedRender.lines;

		const { addedBg, removedBg } = this.bands;
		const out = this.rows.flatMap((i) => {
			if (typeof i === "string") return truncateToWidth(this.theme.fg("dim", i && `    ${i}`), width);
			const line = this.lines[i];
			const sign = line[0];
			const isPreview = !this.wraps && this.rows.length < this.lines.length;
			// At least three wide, so code starts in the same column in most files. An unchanged empty line has none
			const num = sign === " " && isPreview && !hasCode(line) ? "" : (/^[+\- ](\s*\d*)\s/.exec(line)?.[1] ?? "").padStart(3);
			const gutterText = `    ${num} ${sign === " " ? " " : sign} `;
			// Line numbers and +/- signs tinted to match their band, like Claude Code, instead of dim gray
			const gutter = this.theme.fg(sign === "+" ? "toolDiffAdded" : sign === "-" ? "toolDiffRemoved" : "dim", gutterText);
			const inner = Math.max(10, width);
			const room = Math.max(1, inner - visibleWidth(gutterText));
			const texts = this.wraps
				? wrapTextWithAnsi(this.highlighted[i], room).map((part, k) => (k ? " ".repeat(visibleWidth(gutterText)) : gutter) + part)
				: [truncateToWidth(gutter + this.fromChange(i, room), inner, "…")];
			if (sign === " " || this.isNew) return texts;
			const bg = sign === "+" ? addedBg : removedBg;
			// Highlighter resets would end the band early, so restore the background after each one
			return texts.map((text) => `${bg}${text.replace(/\x1b\[0?m/g, (m) => m + bg)}${" ".repeat(Math.max(0, inner - visibleWidth(text)))}${BG_RESET}`);
		});
		this.cachedRender = { width, lines: out };
		return out;
	}

	/** A line without its start when its first change would be cut off, with a few of the words before it. */
	private fromChange(i: number, room: number): string {
		const { start, width } = this.unchangedStart.get(i) ?? { start: "", width: 0 };
		if (width <= room || visibleWidth(start) < room / 2) return this.highlighted[i];
		const target = start.length - Math.floor(room / 3);
		const word = start.lastIndexOf(" ", target) + 1;
		const from = visibleWidth(start.slice(0, target - word < room / 3 ? word : target));
		return this.theme.fg("dim", "…") + sliceByColumn(this.highlighted[i], from, Number.MAX_SAFE_INTEGER);
	}

	invalidate(): void {
		this.cachedRender = undefined;
	}
}


/** "+16 -11", in the colors of a diff. */
const changeCount = (theme: any, lines: string[]): string =>
	([["+", "toolDiffAdded"], ["-", "toolDiffRemoved"]] as const)
		.map(([sign, color]) => [lines.filter((l) => l.startsWith(sign)).length, sign, color] as const)
		.filter(([n]) => n)
		.map(([n, sign, color]) => theme.fg(color, sign + n))
		.join(" ");

const isFileTool = (toolName: string) => toolName === "edit" || toolName === "write";

function errorText(theme: any, text: string, expanded: boolean): Component {
	const lines = text.trim().split("\n");
	const body = expanded ? lines.join("\n") : lines[0] + (lines.length > 1 ? theme.fg("dim", `  (${keyText("app.tools.expand")} details)`) : "");
	return {
		invalidate() {},
		render: (width: number) => wrapTextWithAnsi(theme.fg("error", body), Math.max(1, width - 4)).map((line, i) => (i === 0 ? theme.fg("error", "  └ ") : "    ") + line),
	};
}

function empty() {
	return new Container();
}


export default async function (pi: ExtensionAPI) {
	shiki ??= await createHighlighterCore({ themes: SHIKI_THEMES, langs: SHIKI_LANGS, engine: createOnigurumaEngine(import("shiki/wasm")) }).catch(() => undefined);
	// Tells pi-background that its ctrl+b hint goes under the running command's row, drawn below
	(globalThis as any)[Symbol.for("pi-polish.showsMoveHint")] = true;
	// Lets pi-checkpoints draw its diffs the way edits look here
	(globalThis as any)[Symbol.for("pi-polish.diff")] = (lines: string[], theme: any, path: string, isNew: boolean) => new DiffView(lines, theme, path, isNew);
	const cwd = process.cwd();
	const groupOf = new Map<string, Group>();
	const rowInvalidate = new Map<string, () => void>();
	let current: Group | undefined;
	let live = false;
	// With "polish": { "collapsePastToolCalls": true }
	let foldsEarlier = false;
	let allOpen = () => false;
	const workOf = new Map<string, Work>();
	let work: Work | undefined;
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
		const kind = memberKind(toolName, args);
		current.members.push({ id, kind, toolName, args, label: label(toolName, args, cwd), done, error: error && !wasStopped(result) && !foundNothing(kind, result), stopped: error && wasStopped(result), result });
		if (!done) current.ended = undefined;
		groupOf.set(id, current);
		addWork(id).groups.add(current);
		if (done) quietSolved(current.members.at(-1)!);
		return current;
	};

	const addWork = (id: string): Work => {
		work ??= { ids: [], groups: new Set(), files: [] };
		work.ids.push(id);
		workOf.set(id, work);
		return work;
	};
	/** Once a command passes, its earlier failures this turn no longer stand out. */
	const quietSolved = (passed: Member) => {
		if (passed.kind !== "bash" || passed.error || passed.stopped || outcome(passed)?.bad) return;
		for (const group of workOf.get(passed.id)?.groups ?? []) {
			const solved = group.members.filter((m) => m.error && !m.passedLater && m.kind === "bash" && gist(m) === gist(passed));
			for (const m of solved) m.passedLater = true;
			if (solved.length && ready) refresh(group);
		}
	};
	const redraw = (earlier: Work) => earlier.ids.forEach((id) => rowInvalidate.get(id)?.());
	const foldEarlier = () => {
		work = undefined;
		for (const earlier of new Set(workOf.values())) {
			if (earlier.isEarlier) continue;
			earlier.isEarlier = true;
			if (ready) redraw(earlier);
		}
	};

	const reset = () => {
		for (const g of new Set(groupOf.values())) if (g.timer) clearInterval(g.timer);
		groupOf.clear();
		workOf.clear();
		current = work = undefined;
		ready = false;
	};

	pi.on("session_start", async (_event, ctx) => {
		reset();
		codeTheme = undefined;
		const { codeTheme: picked, collapsePastToolCalls } = (pi.getSettings() as { polish?: { codeTheme?: string; collapsePastToolCalls?: boolean } }).polish ?? {};
		foldsEarlier = collapsePastToolCalls === true;
		allOpen = () => Boolean(ctx.hasUI && ctx.ui.getToolsExpanded());
		if (picked && shiki) {
			try {
				codeTheme = await loadCodeTheme(picked, shiki);
			} catch {
				ctx.ui.notify(`pi-polish can't load the code theme "${picked}", so it uses the default`, "warning");
			}
		}
		const branch = ctx.sessionManager.getBranch();
		// Tool results come after their calls, so collect them first
		const results = new Map<string, any>(branch.flatMap((e: any) => (e.type === "message" && e.message.role === "toolResult" ? [[e.message.toolCallId, e.message]] : [])));
		let before: string | undefined;
		for (const entry of branch) {
			if (entry.type !== "message") continue;
			const msg = entry.message as any;
			if (msg.role === "user") {
				current = work = undefined;
				// A message right after a tool's result steered that run
				if (before !== "toolResult") foldEarlier();
			}
			before = msg.role;
			if (msg.role !== "assistant") continue;
			for (const part of msg.content ?? []) {
				if (part.type === "text" && part.text.trim()) current = work = undefined;
				if (part.type !== "toolCall") continue;
				const result = results.get(part.id);
				if (kindOf(part.name)) assign(part.id, part.name, part.arguments, true, Boolean(result?.isError), result);
				// pi-tasklist's todo calls neither join nor end a group
				else if (isFileTool(part.name)) {
					current = undefined;
					addWork(part.id).files.push({ id: part.id, toolName: part.name, args: part.arguments, result, isError: result?.isError });
				} else if (part.name !== "todo") current = work = undefined;
			}
		}
		current = work = undefined;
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
		current = work = undefined;
	});
	// Not for a message that steers a run, since its own changes are still the latest, nor when a job's report starts one
	pi.on("before_agent_start", async (event) => {
		if (event.messageType === "user") foldEarlier();
	});
	pi.on("agent_end", async () => {
		live = false;
		current = undefined;
	});
	pi.on("message_end", async (event) => {
		const msg = event.message as any;
		if (msg.role === "assistant" && (msg.content ?? []).some((c: any) => c.type === "text" && c.text.trim())) current = work = undefined;
	});
	pi.on("tool_execution_start", async (event) => {
		// Calls a codemode script makes show inside its own row, so they don't join or end a group
		if (event.parentToolCallId || event.toolName === "todo") return;
		if (!kindOf(event.toolName)) {
			current = undefined;
			if (isFileTool(event.toolName)) addWork(event.toolCallId).files.push({ id: event.toolCallId, toolName: event.toolName, args: event.args });
			else work = undefined;
			return;
		}
		const group = assign(event.toolCallId, event.toolName, event.args);
		tick(group);
		refresh(group);
	});
	pi.on("tool_execution_update", async (event) => {
		const member = groupOf.get(event.toolCallId)?.members.find((m) => m.id === event.toolCallId);
		if (!member || member.toolName !== "bash") return;
		const text = (event.partialResult?.content ?? []).map((c: any) => c.text ?? "").join("");
		const latest = text
			.split("\n")
			.map((line: string) => (stripTerminalSequences(line).split("\r").filter((part) => part.trim()).at(-1) ?? "").replace(/[\x00-\x1f\x7f]/g, " ").trim())
			.filter(Boolean)
			.at(-1);
		if (latest) member.latest = latest;
	});
	pi.on("tool_execution_end", async (event) => {
		const file = workOf.get(event.toolCallId)?.files.find((f) => f.id === event.toolCallId);
		if (file) Object.assign(file, { result: event.result, isError: event.isError });
		const group = groupOf.get(event.toolCallId);
		const member = group?.members.find((m) => m.id === event.toolCallId);
		if (!group || !member) return;
		member.done = true;
		member.stopped = event.isError && wasStopped(event.result);
		member.error = event.isError && !member.stopped && !foundNothing(member.kind, event.result);
		member.result = event.result;
		group.ended = group.members.every((m) => m.done) ? Date.now() : undefined;
		tick(group);
		refresh(group);
		quietSolved(member);
	});
	pi.on("session_shutdown", async () => reset());

	// Pi's own result view per tool, which MCP and codemode calls keep inside the expanded tree
	const pisResult = new Map<string, ToolRenderers["renderResult"]>();

	const memberLines = (m: Member, theme: any, width: number): string[] => {
		const source = sourceOf(m.toolName, m.args);
		const command = source === undefined ? m.label : `${m.toolName === "codemode" ? "" : "$ "}${String(source).trim()}`;
		const commandLines = command.split("\n");
		const [shown, more] = clip(commandLines);
		const lines = wrapTextWithAnsi(theme.fg("toolTitle", shown + (more && `\n${more}`)), width);
		if (!m.result) return m.latest ? [...lines, ...wrapTextWithAnsi(theme.fg("muted", m.latest), width)] : lines;
		const json = m.kind === "mcp" && !m.result.content.some((c) => c.type !== "text") ? readableJson(resultText(m.result)) : undefined;
		if (json) return [...lines, ...json.flatMap((line) => wrapTextWithAnsi(theme.fg("toolOutput", line), width))];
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

	const tree = (group: Group, theme: any, members: Member[]): Component => ({
		invalidate() {},
		render(width: number) {
			const lines = [spread(groupHead(group, theme), took(group, theme), width)];
			members.forEach((m, i) => {
				const last = i === members.length - 1;
				const mark = m.error ? failMark(theme, true) : "";
				memberLines(m, theme, Math.max(10, width - 6)).forEach((line, j) => {
					const branch = j === 0 ? (last ? "└ " : "├ ") : last ? "  " : "│ ";
					lines.push(`  ${theme.fg("dim", branch)}${j === 0 ? mark : "  "}${line}`);
				});
			});
			return lines;
		},
	});

	const renderGrouped = (toolCallId: string, theme: any, context: any): Component | undefined => {
		rowInvalidate.set(toolCallId, context.invalidate);
		const group = groupOf.get(toolCallId);
		// Live rows wait for tool_execution_start to place them; history rows without a group render alone
		if (!group) return live || !ready ? empty() : undefined;
		if (group.members[0].id !== toolCallId) return empty();
		if (shown(group, context.expanded)) {
			const members = showsFailed(group, context.expanded) ? group.members.filter((m) => m.error) : group.members;
			return clickable(group, tree(group, theme, members), context.expanded);
		}

		const { running, failed } = groupState(group);
		if (running) {
			const active = [...group.members].reverse().find((m) => !m.done) ?? group.members[group.members.length - 1];
			// pi-background marks commands that its shortcut (ctrl+b unless set otherwise) can move to the background
			const moveKey = (globalThis as any)[Symbol.for("pi-background.moveKey")]?.() ?? "ctrl+b";
			const movable = (globalThis as any)[Symbol.for("pi-background.movable")]?.has(active.id) ? [theme.fg("dim", `  (${moveKey} to run in background)`)] : [];
			return { invalidate() {}, render: (width) => [spread(groupHead(group, theme), took(group, theme), width), callLine(theme, active, active.latest ? theme.fg("text", active.latest) : "", width, width / 2), ...movable.map((l) => truncateToWidth(l, width, theme.fg("muted", "…")))] };
		}
		const more = theme.fg("muted", "…");
		const only = group.members.length === 1 && group.members[0].kind === "bash" ? group.members[0] : undefined;
		// Until the next message, the last failure also says which call it was and what went wrong
		const unsolved = group.members.filter((m) => m.error && !m.passedLater);
		const last = workOf.get(toolCallId)?.isEarlier ? undefined : unsolved.at(-1);
		const why = last?.result && reason(last.result);
		const kind = (why && ERROR.exec(why)?.[0]) || "";
		const output = why && (kind && theme.fg("error", kind)) + theme.fg("text", why.slice(kind.length));
		const note = (!failed && outcomeNote(theme, group.members)) || (only && output ? theme.fg("dim", " · ") + output : failed && !unsolved.length ? theme.fg("dim", ` · ${failText(group)}`) : failNote(theme, failText(group)));
		return clickable(group, {
			invalidate() {},
			render(width) {
				// A lone command goes by its name, cut short because most are long
				const text = only ? `Ran ${truncateToWidth(bare(only), Math.min(60, Math.floor(width / 2)), "…")}` : summary(group, false, namesOf(group.members));
				const line = spread(failMark(theme, unsolved.length) + theme.fg("dim", text) + truncateToWidth(note, Math.max(0, width - visibleWidth(text) - 2), more) + stopNote(theme, group), "", width);
				return output && !only ? [line, callLine(theme, last, output, width, Math.max(width / 3, width - visibleWidth(output) - 3))] : [line];
			},
		}, context.expanded);
	};

	/** Whether a group shows as a tree: ctrl+o's state, unless a click changed it since ctrl+o was last toggled. */
	const shown = (group: Pick<Group, "open" | "openUnder">, expanded?: boolean) => (group.open !== undefined && group.openUnder === Boolean(expanded) ? group.open : Boolean(expanded));
	const showsFailed = (group: Group, expanded?: boolean) => Boolean(group.failedOnly && group.openUnder === Boolean(expanded));
	/** Whether a click is on the "2 failed" at the end of a group's line. */
	const onFailed = (group: Group, { x, y }: { x: number; y: number }, expanded?: boolean) => {
		const { running, failed } = groupState(group);
		const names = running || shown(group, expanded) ? undefined : namesOf(group.members);
		const from = visibleWidth(`  ${summary(group, running, names)}${running ? "…" : ""} · `);
		return failed > 0 && y === 0 && x >= from && x < from + failText(group).length;
	};
	const clickable = (group: Group, row: Component, expanded?: boolean): Component =>
		new MouseRegion(row, (event) => {
			if (event.type !== "click" || event.button !== "left") return undefined;
			const failedOnly = onFailed(group, event, expanded) || (event.y === 1 && !shown(group, expanded));
			// A click on the other part of the line switches between all calls and the failed ones
			group.open = !shown(group, expanded) || (event.y === 0 && failedOnly !== showsFailed(group, expanded));
			group.failedOnly = failedOnly;
			group.openUnder = Boolean(expanded);
			refresh(group);
			return { handled: true };
		});

	const changedFiles = ({ files }: Work) => files.filter((file) => file.result && !file.isError);
	/** Without changed files, work is already one line. */
	const folds = (earlier?: Work): earlier is Work => Boolean(foldsEarlier && earlier?.isEarlier && changedFiles(earlier).length);
	/** "Edited 5 files +16 -11, ran 5 shell commands" */
	const workSummary = (earlier: Work, theme: any): string => {
		const changed = changedFiles(earlier);
		const paths = new Set(changed.map((file) => resolve(cwd, String(file.args?.path ?? ""))));
		const hasDiff = (file: Work["files"][number]) => file.toolName === "edit" || typeof (file.result!.details as any)?.diff === "string";
		const isNew = !changed.some(hasDiff);
		const numbers = changeCount(theme, changed.flatMap((file) => (hasDiff(file) ? editLines(file.result) : newLines(file.args))));
		const path = withoutMiddle(shortPath([...paths][0], cwd));
		const at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1;
		const name = paths.size === 1 ? theme.fg("dim", path.slice(0, at)) + theme.fg("text", path.slice(at)) : theme.fg("dim", `${paths.size} files`);
		const members = [...earlier.groups].flatMap((group) => group.members);
		const calls = summary({ members, started: 0 }, false);
		return theme.fg("dim", isNew ? "Wrote " : "Edited ") + name + (numbers && ` ${numbers}`) + (calls && theme.fg("dim", `, ${calls.charAt(0).toLowerCase()}${calls.slice(1)}`)) + outcomeNote(theme, members, true);
	};
	/** Draws one line for an earlier turn's work in place of its first row, and none of the others until it's opened. */
	const folded = (own: ToolRenderers): ToolRenderers => ({
		...own,
		renderCall(args, theme, context) {
			const row = () => own.renderCall!(args, theme, context);
			const earlier = workOf.get(context.toolCallId);
			rowInvalidate.set(context.toolCallId, context.invalidate);
			if (!folds(earlier)) return row();
			const open = shown(earlier, allOpen());
			if (earlier.ids[0] !== context.toolCallId) return open ? row() : empty();
			const text = workSummary(earlier, theme);
			const line = { invalidate() {}, render: (width: number) => [truncateToWidth(`${theme.fg("dim", open ? "▾" : "▸")} ${text}`, width, "…")] };
			const box = new Container();
			box.addChild(new MouseRegion(line, (event) => {
				if (event.type !== "click" || event.button !== "left") return undefined;
				Object.assign(earlier, { open: !open, openUnder: allOpen() });
				redraw(earlier);
				return { handled: true };
			}));
			if (open) {
				box.addChild(new Spacer(1));
				box.addChild(row());
			}
			return box;
		},
		renderResult(result, options, theme, context) {
			const earlier = workOf.get(context.toolCallId);
			return folds(earlier) && !shown(earlier, allOpen()) ? empty() : own.renderResult!(result, options, theme, context);
		},
	});

	// Calls that are still being written or run are bright, and finished ones dim. History rows redrawn after /reload have
	// no execution state, so they count as done
	const finished = (context: { isPartial?: boolean; isError?: boolean; executionStarted?: boolean }) => !context.isError && (context.executionStarted ? !context.isPartial : !live);

	const groupedTool = (toolName: string): ToolRenderers => ({
		renderShell: "self",
		renderCall(args: any, theme, context) {
			const grouped = renderGrouped(context.toolCallId, theme, context);
			if (grouped) return grouped;
			// Expanded, a shell command or a codemode script shows in full, with every line; collapsed rows keep the short label
			const source = sourceOf(toolName, args);
			const lines = context.expanded && source !== undefined ? String(source ?? "").trim().split("\n") : undefined;
			const prefix = toolName === "codemode" ? "codemode\n" : "$ ";
			const [body, more] = lines ? clip(lines) : [];
			const text = lines ? `${prefix}${body}${more && `\n${more}`}` : truncateToWidth(label(toolName, args, cwd), 400);
			const done = finished(context);
			const mark = failMark(theme, context.isError);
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

	const editLines = (result: any) => withNewNumbers(withoutSame(String(result.details?.diff ?? "").split("\n").filter(Boolean)));
	const newLines = (args: any) => {
		const lines = String(args?.content ?? "").replace(/\n$/, "").split("\n");
		const width = String(lines.length).length;
		return lines.map((line, i) => `+${String(i + 1).padStart(width)} ${line}`);
	};
	// Pi's write tool doesn't say what it replaced, so the old text is read before it runs and the diff kept with the result
	const replaced = new Map<string, string>();
	const oldText = (path: string) => {
		try {
			const file = statSync(path);
			return file.isFile() && file.size <= MAX_REWRITE_BYTES ? readFileSync(path, "utf8").replace(/\r\n/g, "\n") : undefined;
		} catch {
			return undefined;
		}
	};
	pi.on("agent_start", async () => replaced.clear());
	pi.on("tool_call", async (event, ctx) => {
		const { path, content } = event.input as { path?: string; content?: string };
		if (event.toolName !== "write" || !path || typeof content !== "string" || content.length > MAX_REWRITE_BYTES || SECRETS.test(relative(ctx.cwd, resolve(ctx.cwd, path)))) return;
		const old = oldText(resolve(ctx.cwd, path));
		if (old && Math.max(old.split("\n").length, content.split("\n").length) <= MAX_REWRITE_LINES) replaced.set(event.toolCallId, old);
	});
	pi.on("tool_result", async (event) => {
		const old = replaced.get(event.toolCallId);
		replaced.delete(event.toolCallId);
		if (old === undefined || event.isError || event.details) return;
		return { details: { diff: generateDiffString(old, String(event.input.content).replace(/\r\n/g, "\n")).diff } };
	});

	const fileTool = (active: string, done: string, diffOf: (result: any, args: any) => string[], isNew = false): ToolRenderers => ({
		renderShell: "self",
		renderCall(args: any, theme, context) {
			// The numbers come from the result, which is drawn after this but before it renders
			const { state } = context as any;
			return { invalidate() {}, render(width) {
				const failed = context.isError && !state.stopped;
				const verb = state.stopped ? `Stopped ${active.toLowerCase()}` : failed ? `Couldn't ${active === "Editing" ? "edit" : "write"}` : state.changes === undefined ? active : state.isRewrite ? "Rewrote" : done;
				const [head, tail] = [`${failMark(theme, failed)}${theme.fg("dim", verb)} `, `  ${state.changes ?? ""}`];
				return [truncateToWidth(head + fileName(theme, context.expanded ? shortPath(args?.path, cwd) : withoutMiddle(shortPath(args?.path, cwd)), width - visibleWidth(head + tail)) + tail, width)];
			} };
		},
		renderResult(result, { expanded, isPartial }, theme, context) {
			// Drawn again once the session has started and the code theme is loaded
			if (!ready) rowInvalidate.set(context.toolCallId, context.invalidate);
			if (isPartial) return empty();
			const { state } = context as any;
			state.stopped = context.isError && wasStopped(result as Result);
			if (state.stopped) return empty();
			if (context.isError) return errorText(theme, resultText(result as Result), expanded);
			const args = context.args as any;
			// A file that was written over shows what changed, or what's in it now if little is left of the old one
			state.isRewrite = isNew && typeof (result as any).details?.diff === "string";
			const file = diffOf(result, args);
			const all = state.isRewrite ? editLines(result) : file;
			const kept = file.length - all.filter((line) => line[0] === "+").length;
			const asFile = isNew && (!state.isRewrite || (!expanded && kept < file.length / 4));
			const path = String(args?.path ?? "");
			const { lines, rows } = expanded ? { lines: all, rows: undefined } : asFile ? { lines: file, rows: previewOfFile(file, path) } : (state.preview ??= previewOfEdit(all, path, linesOf(resolve(context.cwd ?? cwd, path))));
			state.changes = changeCount(theme, all);
			if (!expanded && asFile && TEXT.test(path)) return outline(theme, String(args?.content ?? ""), path);
			// Only highlights a long new file as far as it shows
			const last = Math.max(0, ...(rows ?? []).filter((row: number | string) => typeof row === "number"));
			const box = new Container();
			box.addChild(new DiffView(rows ? lines.slice(0, last + 1) : lines, theme, path, asFile, rows, expanded));
			return box;
		},
	});

	const renderers: Record<string, ToolRenderers> = {
		bash: groupedTool("bash"),
		read: groupedTool("read"),
		grep: groupedTool("grep"),
		find: groupedTool("find"),
		ls: groupedTool("ls"),
		edit: fileTool("Editing", "Edited", editLines),
		write: fileTool("Writing", "Wrote", (_result, args) => newLines(args), true),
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
			const mark = failMark(theme, context.isError);
			const first = firstString(args);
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
		if (renderers[toolName]) return folded(renderers[toolName]);
		if (!kindOf(toolName)) {
			const own = next();
			// Tools that draw their own frame, like bg_run, already fit in
			return own && own.renderShell !== "self" ? otherTool(toolName, own) : own;
		}
		const own = folded(groupedTool(toolName));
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
