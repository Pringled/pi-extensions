import { readFileSync } from "node:fs";
import { basename, extname, relative } from "node:path";
import { type ExtensionAPI, type ExtensionContext, getMarkdownTheme, type Theme, type ThemeColor } from "@earendil-works/pi-coding-agent";
import { getCapabilities, getImageDimensions, Image, Key, Markdown, matchesKey, stripTerminalSequences, truncateToWidth, type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import { type Found, kindOf, look, madeSince, mark, realFolder, untracked, written } from "./files.ts";

type Artifact = Found & { from: string };
type Run = { since: number; until: number };

const ENTRY = "artifacts";
// A script that writes more files than this at once makes data, so only its newest ones are listed
const MAX_AT_ONCE = 10;
const MAX_CELL = 30;
// The clock of files can differ this many milliseconds from ours
const MARGIN = 10;
const COLORS: Record<string, ThemeColor> = { image: "accent", page: "mdLink", table: "warning", text: "text", PDF: "success" };
const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

const size = (bytes: number) => (bytes < 1000 ? `${bytes} B` : bytes < 1_000_000 ? `${Math.round(bytes / 1000)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`);
const ago = (at: number) => {
	const minutes = Math.floor((Date.now() - at) / 60_000);
	return minutes < 1 ? "just now" : minutes < 60 ? `${minutes}m ago` : minutes < 1440 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1440)}d ago`;
};

/** A name on one line, whatever is in it. */
const oneLine = (text: string) => stripTerminalSequences(text).replace(/[\s\x00-\x1f\x7f]+/g, " ");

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

/** The first rows of a CSV file as a Markdown table, with the columns that fit and how many are left out. */
function table(csv: string, separator: string, width: number, most: number): { text: string; left: number } {
	const rows: string[][] = [];
	// A cell in quotes can hold separators and line breaks
	const cells = separator === "," ? /(,|\r?\n)(?:"((?:[^"]|"")*)"|([^,\r\n]*))/g : /(\t|\r?\n)(?:"((?:[^"]|"")*)"|([^\t\r\n]*))/g;
	for (const [, before, quoted, plain] of `\n${csv.replace(/^\uFEFF?[\r\n]*|[\r\n]+$/g, "")}`.matchAll(cells)) {
		if (before !== separator && rows.push([]) > most) break;
		rows.at(-1)!.push(truncateToWidth((quoted?.replaceAll('""', '"') ?? plain).replace(/\s+/g, " ").trim(), MAX_CELL, "…"));
	}
	if (rows.length > most) rows.pop();
	const columns = Math.max(...rows.map((row) => row.length));
	let shown = 0;
	for (let used = 0; shown < columns; shown++) {
		used += Math.max(3, ...rows.map((row) => visibleWidth(row[shown] ?? ""))) + 3;
		if (used > width && shown) break;
	}
	const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
	const text = rows.map((row) => line(Array.from({ length: shown }, (_, i) => stripTerminalSequences(row[i] ?? "").replace(/[\\`*_[\]<>|~]/g, "\\$&"))));
	return { text: [text[0], line(Array(shown).fill("---")), ...text.slice(1)].join("\n"), left: columns - shown };
}

export default function (pi: ExtensionAPI) {
	// Newest first
	let artifacts: Artifact[] = [];
	// When the commands that still run started
	const started = new Map<string, number>();
	// When the ones that ran at the same time as those started and ended
	const ended: Run[] = [];
	// Files that were looked at, also ones that aren't listed
	const seen = new Map<string, string>();
	// Background jobs go on after their command returns, so the next look starts from the last one
	let lookedAt = Date.now();
	let shown = false;

	const add = (files: Found[], from: string) => {
		const newest = files.sort((a, b) => b.at - a.at).slice(0, MAX_AT_ONCE).map((file) => ({ ...file, from }));
		const paths = new Set(newest.map((file) => file.path));
		artifacts = [...newest, ...artifacts.filter((file) => !paths.has(file.path))].sort((a, b) => b.at - a.at);
	};
	/** Adds what a command made since it started, and what others, such as background jobs, made since the last look. */
	const lookAround = async (ctx: ExtensionContext, command = "", output = "", run: Run = { since: Date.now(), until: Date.now() }) => {
		const gone = new Map(artifacts.filter((file) => !look(file.path)).map((file) => [mark(file), file.from]));
		const text = `${command}\n${output}`;
		const named = (file: Found) => text.includes(basename(file.path));
		// What was made while another command runs may be that one's, unless this one names it
		const others = Math.min(...started.values());
		// Some file systems round a file's time down to the second
		const found = madeSince(ctx.cwd, Math.min(run.since, lookedAt) - 1000, text, new Set(gone.keys())).filter(
			(file) => seen.get(file.path) !== mark(file) && (file.at < others || named(file)),
		);
		lookedAt = Math.min(Date.now(), others);
		for (const file of found) seen.set(file.path, mark(file));
		const files = await untracked(pi, found, ctx.cwd);
		if (!files.length) return;
		const moved = files.filter((file) => gone.has(mark(file)));
		for (const file of moved) add([file], gone.get(mark(file))!);
		const made = files.filter((file) => !moved.includes(file));
		// Of commands that ran at the same time, the only one running when the file was made is the one that made it
		const unclear = (file: Found) => !named(file) && ended.some((other) => other !== run && file.at >= other.since - MARGIN && file.at <= other.until + MARGIN);
		const byCommand = made.filter((file) => command && file.at >= run.since - 1000 && !unclear(file));
		add(made.filter((file) => !byCommand.includes(file)), "made in the meantime");
		add(byCommand, `$ ${mainCommand(command)}`);
		save();
	};
	// Leaves out files that are gone by now
	const refresh = () => {
		artifacts = artifacts.flatMap((file) => {
			const now = look(file.path);
			return now ? [{ ...file, ...now }] : [];
		});
	};

	pi.on("tool_call", async (event) => {
		if (typeof (event.input as { command?: string }).command !== "string") return;
		if (!started.size) ended.length = 0;
		started.set(event.toolCallId, Date.now());
	});
	// A blocked command has no result
	pi.on("tool_execution_end", async (event) => {
		started.delete(event.toolCallId);
	});
	pi.on("tool_result", async (event, ctx) => {
		const since = started.get(event.toolCallId) ?? Date.now();
		started.delete(event.toolCallId);
		const input = event.input as { path?: string; command?: string };
		if ((event.toolName === "write" || event.toolName === "edit") && input.path && !event.isError) {
			const file = written(input.path, ctx.cwd);
			if (!file) return;
			seen.set(file.path, mark(file));
			const files = await untracked(pi, [file], ctx.cwd);
			if (!files.length) return;
			add(files, "written by Pi");
			save();
		} else if (typeof input.command === "string") {
			const run = { since, until: Date.now() };
			ended.push(run);
			await lookAround(ctx, input.command, event.content.map((part) => (part.type === "text" ? part.text : "")).join("\n"), run);
		}
	});
	pi.on("agent_end", (_event, ctx) => lookAround(ctx));

	const save = () => {
		refresh();
		pi.appendEntry(ENTRY, artifacts);
	};
	const restore = async (_event: unknown, ctx: ExtensionContext) => {
		artifacts = [];
		seen.clear();
		lookedAt = Date.now();
		for (const entry of ctx.sessionManager.getBranch()) if (entry.type === "custom" && entry.customType === ENTRY) artifacts = (entry.data as Artifact[] | undefined) ?? [];
		refresh();
	};
	pi.on("session_start", restore);
	pi.on("session_tree", restore);

	const openFile = (file: Artifact, ctx: ExtensionContext) => {
		const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer.exe" : "xdg-open";
		// explorer.exe exits with 1 also when it worked
		void pi.exec(command, [file.path]).then(({ code }) => code && process.platform !== "win32" && ctx.ui.notify(`Couldn't open ${file.path}`, "warning"));
	};

	/** The start of a text file, or an image where the terminal can show one. */
	const preview = (file: Artifact, theme: Theme, rows: number): ((width: number) => readonly string[]) => {
		const note = (text: string) => (width: number) => [theme.fg("muted", stripTerminalSequences(truncateToWidth(` ${text}`, width, "…")))];
		try {
			const mime = MIME[extname(file.path).toLowerCase()];
			if (mime) {
				if (!getCapabilities().images) return note("This terminal can't show images. Press enter to open it.");
				const data = readFileSync(file.path).toString("base64");
				if (!getImageDimensions(data, mime)) return note("Couldn't read this image.");
				const image = new Image(data, mime, { fallbackColor: (text) => theme.fg("muted", text) }, { maxHeightCells: rows, maxWidthCells: 100, filename: basename(file.path) });
				return (width) => image.render(width);
			}
			if (!/\.(csv|tsv|md)$/i.test(file.path) || file.size > 5_000_000) return note("No preview. Press enter to open it.");
			const content = stripTerminalSequences(readFileSync(file.path, "utf8").slice(0, 100_000));
			if (!content.trim()) return note("Nothing in it yet.");
			const markdown = (text: string, width: number) => new Markdown(text, 1, 0, getMarkdownTheme()).render(width).slice(0, rows);
			if (/\.md$/i.test(file.path)) return (width) => markdown(content.split("\n").slice(0, rows).join("\n"), width);
			return (width) => {
				const { text, left } = table(content, /\.tsv$/i.test(file.path) ? "\t" : ",", width - 4, Math.max(2, rows - 5));
				return [...markdown(text, width), ...(left ? note(`${left} more columns`)(width) : [])];
			};
		} catch {
			return note("Couldn't read this file.");
		}
	};

	const showCard = async (ctx: ExtensionContext) => {
		if (!ctx.hasUI || shown) return;
		shown = true;
		try {
			// A job can finish its files after Pi stopped
			await lookAround(ctx);
			refresh();
			// The list can change while it's open
			const files = artifacts;
			if (!files.length) return ctx.ui.notify("No plots, pages or reports yet.", "info");
			await ctx.ui.custom<void>((tui, theme, _kb, done) => {
				let at = 0;
				let top = 0;
				let previewed: ((width: number) => readonly string[]) | undefined;
				const page = () => Math.max(3, Math.floor(tui.terminal.rows * 0.6) - 4);
				const move = (delta: number) => {
					at = Math.max(0, Math.min(files.length - 1, at + delta));
					if (previewed) previewed = preview(files[at], theme, page());
					tui.requestRender();
				};
				return {
					invalidate() {},
					handleInput: (data: string) => {
						if (matchesKey(data, Key.alt("a"))) return done();
						if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c")) || data === "q") {
							if (!previewed) return done();
							previewed = undefined;
							return tui.requestRender();
						}
						if (matchesKey(data, Key.up) || matchesKey(data, Key.left)) return move(-1);
						if (matchesKey(data, Key.down) || matchesKey(data, Key.right)) return move(1);
						if (matchesKey(data, Key.enter)) return openFile(files[at], ctx);
						if (matchesKey(data, Key.space)) {
							previewed = previewed ? undefined : preview(files[at], theme, page());
							tui.requestRender();
						}
					},
					// A click on a file opens it, and one on the title closes the card
					handleMouse: (event: TuiMouseEvent) => {
						if (event.type === "wheel" && event.wheelDelta) return move(Math.sign(event.wheelDelta)), { handled: true };
						if (event.type !== "click" || event.button !== "left") return undefined;
						const row = top + event.y - 2;
						if (event.y === 0) done();
						else if (!previewed && event.y >= 2 && event.y < 2 + page() && files[row]) {
							at = row;
							openFile(files[row], ctx);
							tui.requestRender();
						} else return undefined;
						return { handled: true };
					},
					render(width: number) {
						const inner = width - 4;
						const frame = (text: string) => theme.fg("border", text);
						const edge = (left: string, right: string, start: string, end: string) => truncateToWidth(frame(start) + left + frame("─".repeat(Math.max(1, width - 4 - visibleWidth(left) - visibleWidth(right)))) + right + frame(end), width);
						const row = (line: string) => frame("│ ") + truncateToWidth(line, inner, "…") + "\x1b[0m" + " ".repeat(Math.max(0, inner - visibleWidth(line))) + frame(" │");
						const foot = frame(`╰${"─".repeat(Math.max(0, width - 2))}╯`);
						const file = files[at];
						if (previewed) {
							const head = ` ${theme.fg(COLORS[kindOf(file.path)] ?? "muted", "●")} ${theme.bold(theme.fg("toolTitle", oneLine(basename(file.path))))}  ${theme.fg("dim", `${at + 1} of ${files.length}`)} `;
							// An image is drawn as one block, so it has no frame at the sides
							const lines = MIME[extname(file.path).toLowerCase()] ? ["", ...previewed(width), ""] : ["", ...previewed(inner), ""].map(row);
							return [edge(head, theme.fg("muted", inner < 60 ? " esc back " : " ← → next · enter open · esc back "), "╭─", "─╮"), ...lines, foot];
						}
						top = Math.max(0, Math.min(at, Math.max(top, at - page() + 1)));
						const name = (artifact: Artifact) => {
							const path = relative(realFolder(ctx.cwd), artifact.path).replaceAll("\\", "/");
							return oneLine(path.startsWith("..") ? basename(artifact.path) : path);
						};
						const widest = (column: (file: Artifact) => string) => Math.max(...files.map((file) => visibleWidth(column(file))));
						const pad = (text: string, to: number) => text + " ".repeat(Math.max(0, to - visibleWidth(text)));
						const nameWidth = Math.min(widest(name), Math.max(12, Math.floor(inner * 0.45)));
						const kindWidth = widest((file) => kindOf(file.path));
						const agoWidth = widest((file) => ago(file.at));
						const rows = files.slice(top, top + page()).map((file, i) => {
							const on = top + i === at;
							// The end of a path says which file it is
							const full = name(file);
							const short = visibleWidth(full) > nameWidth ? `…${full.slice(1 - nameWidth)}` : full;
							const kind = kindOf(file.path);
							const start = `${on ? theme.fg("accent", "▸ ") : "  "}${theme.fg(COLORS[kind] ?? "muted", "●")} ${pad(on ? theme.bold(short) : short, nameWidth)}  ${theme.fg("muted", pad(kind, kindWidth))}  ${theme.fg("muted", size(file.size).padStart(6))}`;
							const when = `  ${theme.fg("dim", pad(ago(file.at), agoWidth))}`;
							const room = inner - visibleWidth(start) - agoWidth - 6;
							return row(room < 0 ? start : room > 12 ? `${start}${when}    ${theme.fg("dim", stripTerminalSequences(truncateToWidth(oneLine(file.from), room, "…")))}` : start + when);
						});
						const head = ` ${theme.bold(theme.fg("toolTitle", "Artifacts"))}  ${theme.fg("dim", `${files.length} in this session`)} `;
						const hint = theme.fg("muted", inner < 76 ? " esc to close " : " enter open · space preview · esc close ");
						return [edge(head, hint, "╭─", "─╮"), row(""), ...rows, row(""), foot];
					},
				};
			});
		} finally {
			shown = false;
		}
	};
	const description = "Show the plots, pages and reports made in this session";
	pi.registerCommand("artifacts", { description, handler: async (_args, ctx) => showCard(ctx) });
	pi.registerShortcut(Key.alt("a"), { description, handler: (ctx) => showCard(ctx) });
}
