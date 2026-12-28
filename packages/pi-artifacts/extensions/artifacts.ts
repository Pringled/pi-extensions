import { readFileSync } from "node:fs";
import { basename, extname, relative } from "node:path";
import { type ExtensionAPI, type ExtensionContext, getMarkdownTheme, type Theme, type ThemeColor } from "@earendil-works/pi-coding-agent";
import { getCapabilities, getImageDimensions, Image, Key, Markdown, matchesKey, sliceByColumn, stripTerminalSequences, truncateToWidth, type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import { type Found, kindOf, look, madeSince, mark, realFolder, untracked, written } from "./files.ts";

type Artifact = Found & { from: string };
/** The lines of a preview. An image is drawn as one block, so it has no frame at the sides. The head of a table stays when it scrolls. */
type Preview = ((width: number) => readonly string[]) & { image?: boolean; head?: number };
type Run = { since: number; until: number };

const ENTRY = "artifacts";
// A script that writes more files than this at once makes data, so only its newest ones are listed
const MAX_AT_ONCE = 10;
const MAX_CELL = 30;
// What a preview shows of a long file
const MAX_ROWS = 200;
const MAX_CHARS = 100_000;
// The clock of files can differ this many milliseconds from ours
const MARGIN = 10;
const COLORS: Record<string, ThemeColor> = { image: "accent", page: "mdLink", table: "warning", text: "text", PDF: "success" };
const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

const size = (bytes: number) => (bytes < 1000 ? `${bytes} B` : bytes < 1_000_000 ? `${Math.round(bytes / 1000)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`);
const ago = (at: number) => {
	const minutes = Math.floor((Date.now() - at) / 60_000);
	return minutes < 1 ? "just now" : minutes < 60 ? `${minutes}m ago` : minutes < 1440 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1440)}d ago`;
};

/** A file that can be read in Pi itself. */
const isReadable = (file: Found) => /\.(csv|tsv|md)$/i.test(file.path) && file.size <= 5_000_000;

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

/** The first rows of a CSV file as a Markdown table, with the columns that fit and what is left out. */
function table(csv: string, separator: string, width: number, cut: boolean): { text: string; note: string } {
	const rows: string[][] = [];
	// A cell in quotes can hold separators and line breaks
	const cells = separator === "," ? /(,|\r?\n)(?:"((?:[^"]|"")*)"|([^,\r\n]*))/g : /(\t|\r?\n)(?:"((?:[^"]|"")*)"|([^\t\r\n]*))/g;
	for (const [, before, quoted, plain] of `\n${csv.replace(/^\uFEFF?[\r\n]*|[\r\n]+$/g, "")}`.matchAll(cells)) {
		if (before !== separator && rows.push([]) > MAX_ROWS + 1) break;
		rows.at(-1)!.push(truncateToWidth((quoted?.replaceAll('""', '"') ?? plain).replace(/\s+/g, " ").trim(), MAX_CELL, "…"));
	}
	const more = rows.length > MAX_ROWS + 1;
	if (more) rows.pop();
	const columns = Math.max(...rows.map((row) => row.length));
	let shown = 0;
	for (let used = 0; shown < columns; shown++) {
		used += Math.max(3, ...rows.map((row) => visibleWidth(row[shown] ?? ""))) + 3;
		if (used > width && shown) break;
	}
	const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
	const text = rows.map((row) => line(Array.from({ length: shown }, (_, i) => stripTerminalSequences(row[i] ?? "").replace(/[\\`*_[\]<>|~]/g, "\\$&"))));
	return { text: [text[0], line(Array(shown).fill("---")), ...text.slice(1)].join("\n"), note: [(more || cut) && `First ${rows.length - 1} rows`, columns > shown && `${columns - shown} more ${columns - shown === 1 ? "column" : "columns"}`].filter(Boolean).join(" · ") };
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
			// An edit to a file from before this session doesn't make it one of this session
			if (event.toolName === "edit" && !artifacts.some((known) => known.path === file.path)) return;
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

	/** A text file or table, or an image where the terminal can show one. */
	const preview = (file: Artifact, theme: Theme, rows: number): Preview => {
		const note = (text: string): Preview => (width) => [theme.fg("muted", stripTerminalSequences(truncateToWidth(` ${text}`, width, "…")))];
		try {
			const mime = MIME[extname(file.path).toLowerCase()];
			if (mime) {
				if (!getCapabilities().images) return note("Can't show images here. Enter to open.");
				const data = readFileSync(file.path).toString("base64");
				if (!getImageDimensions(data, mime)) return note("Couldn't read this image.");
				const image = new Image(data, mime, { fallbackColor: (text) => theme.fg("muted", text) }, { maxHeightCells: rows, maxWidthCells: 100, filename: basename(file.path) });
				return Object.assign((width: number) => image.render(width), { image: true });
			}
			if (!isReadable(file)) return note("No preview. Enter to open.");
			const whole = stripTerminalSequences(readFileSync(file.path, "utf8"));
			if (!whole.trim()) return note("Nothing in it yet.");
			// Up to the end of a line
			const cut = whole.length > MAX_CHARS;
			const content = cut ? whole.slice(0, Math.max(whole.lastIndexOf("\n", MAX_CHARS), 0) || MAX_CHARS) : whole;
			const markdown = (text: string, width: number) => new Markdown(text, 1, 0, getMarkdownTheme()).render(width);
			if (/\.md$/i.test(file.path)) return (width) => [...markdown(content, width), ...(cut ? ["", ...note("Only the start is shown. Enter to open.")(width)] : [])];
			const draw = (width: number) => {
				const { text, note: rest } = table(content, /\.tsv$/i.test(file.path) ? "\t" : ",", width - 4, cut);
				return [...markdown(text, width), ...(rest ? note(rest)(width) : [])];
			};
			// Its top border, the names of the columns and the line below
			return Object.assign(draw, { head: 3 });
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
				let previewed: Preview | undefined;
				let previewRows = 0;
				let scroll = 0;
				let drawn: { width: number; lines: readonly string[] } | undefined;
				// Without empty lines where the terminal is low
				const gap = () => (tui.terminal.rows < 20 ? [] : [""]);
				const page = () => Math.max(3, Math.floor(tui.terminal.rows * 0.6) - 4);
				const load = () => {
					previewRows = page();
					previewed = preview(files[at], theme, previewRows);
					drawn = undefined;
				};
				const move = (delta: number) => {
					at = Math.max(0, Math.min(files.length - 1, at + delta));
					scroll = 0;
					if (previewed) load();
					tui.requestRender();
				};
				const scrollBy = (delta: number) => {
					scroll = Math.max(0, scroll + delta);
					tui.requestRender();
				};
				const showPreview = () => {
					scroll = 0;
					load();
					tui.requestRender();
				};
				// What can be read here opens here first, and the rest in its app
				const openHere = () => (!previewed && isReadable(files[at]) ? showPreview() : openFile(files[at], ctx));
				return {
					invalidate() {
						drawn = undefined;
					},
					handleInput: (data: string) => {
						if (matchesKey(data, Key.alt("a"))) return done();
						if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c")) || data === "q") {
							if (!previewed) return done();
							previewed = undefined;
							return tui.requestRender();
						}
						if (matchesKey(data, Key.left)) return move(-1);
						if (matchesKey(data, Key.right)) return move(1);
						const step = previewed ? scrollBy : move;
						if (matchesKey(data, Key.up)) return step(-1);
						if (matchesKey(data, Key.down)) return step(1);
						if (matchesKey(data, Key.pageUp)) return step(-page());
						if (matchesKey(data, Key.pageDown)) return step(page());
						if (matchesKey(data, Key.enter)) return openHere();
						if (matchesKey(data, Key.space)) {
							if (!previewed) return showPreview();
							previewed = undefined;
							tui.requestRender();
						}
					},
					// A click on a file opens it, and one on the title closes the card
					handleMouse: (event: TuiMouseEvent) => {
						if (event.type === "wheel" && event.wheelDelta) return (previewed ? scrollBy : move)(Math.sign(event.wheelDelta)), { handled: true };
						if (event.type !== "click" || event.button !== "left") return undefined;
						const first = 1 + gap().length;
						const row = top + event.y - first;
						if (event.y === 0) done();
						else if (!previewed && event.y >= first && event.y < first + page() && files[row]) {
							at = row;
							openHere();
							tui.requestRender();
						} else return undefined;
						return { handled: true };
					},
					render(width: number) {
						const inner = width - 4;
						const frame = (text: string) => theme.fg("border", text);
						// The first title and hint that fit, so the corners always do
						const title = (options: [string, string][]) => {
							const [head, hint] = options.find(([head, hint]) => visibleWidth(head + hint) < width - 4) ?? ["", ""];
							return truncateToWidth(frame("╭─") + head + frame("─".repeat(Math.max(1, width - 4 - visibleWidth(head + hint)))) + theme.fg("dim", hint) + frame("─╮"), width);
						};
						const row = (line: string) => frame("│ ") + truncateToWidth(line, inner, "…") + "\x1b[0m" + " ".repeat(Math.max(0, inner - visibleWidth(line))) + frame(" │");
						const foot = frame(`╰${"─".repeat(Math.max(0, width - 2))}╯`);
						const file = files[at];
						if (previewed) {
							if (previewRows !== page()) load();
							const name = ` ${theme.fg(COLORS[kindOf(file.path)] ?? "muted", "●")} ${theme.bold(theme.fg("toolTitle", truncateToWidth(oneLine(basename(file.path)), Math.max(1, width - 10), "…")))} `;
							const count = theme.fg("muted", ` ${at + 1} of ${files.length} `);
							const room = previewed.image ? width : inner;
							if (drawn?.width !== room) drawn = { width: room, lines: previewed(room) };
							const all = drawn.lines;
							const scrolls = !previewed.image && all.length > previewRows;
							scroll = scrolls ? Math.min(scroll, all.length - previewRows) : 0;
							const head = previewRows < 8 ? 0 : (previewed.head ?? 0);
							const part = scrolls ? [...all.slice(0, head), ...all.slice(scroll + head, scroll + previewRows)] : all;
							const lines = previewed.image ? [...gap(), ...part, ...gap()] : [...gap(), ...part, ...gap()].map(row);
							const place = ` ${scroll + 1}-${scroll + previewRows} of ${all.length} lines `;
							const end = scrolls && place.length < width - 4 ? frame(`╰${"─".repeat(width - 3 - place.length)}`) + theme.fg("dim", place) + frame("─╯") : foot;
							return [title([[name + count, ` ${scrolls ? "↑↓ scroll · " : ""}← → browse · enter open · esc back `], [name + count, " ← → browse · enter open · esc back "], [name + count, " esc back "], [name, " esc back "], [name, ""]]), ...lines, end];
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
							const end = `/${basename(full)}`;
							// Files with the same name keep more of their folder
							const unique = files.filter((other) => basename(other.path) === basename(file.path)).length === 1;
							const cut = unique && visibleWidth(end) < nameWidth && full.includes("/") ? end : sliceByColumn(full, visibleWidth(full) - nameWidth + 1, nameWidth - 1, true);
							const short = visibleWidth(full) > nameWidth ? `…${cut}` : full;
							const kind = kindOf(file.path);
							const start = `${on ? theme.fg("accent", "▸ ") : "  "}${theme.fg(COLORS[kind] ?? "muted", "●")} ${pad(on ? theme.bold(theme.fg("accent", short)) : short, nameWidth)}  ${theme.fg("muted", pad(kind, kindWidth))}  ${theme.fg("muted", size(file.size).padStart(6))}`;
							const when = `  ${theme.fg("dim", pad(ago(file.at), agoWidth))}`;
							const room = inner - visibleWidth(start) - agoWidth - 6;
							return row(room < 0 ? start : room > 12 ? `${start}${when}    ${theme.fg("dim", stripTerminalSequences(truncateToWidth(oneLine(file.from), room, "…")))}` : start + when);
						});
						const heading = ` ${theme.bold(theme.fg("toolTitle", "Artifacts"))} `;
						const count = theme.fg("muted", ` ${files.length} in this session `);
						const keys = "enter open · space preview";
						return [title([[heading + count, ` ${keys} · esc close `], [heading, ` ${keys} `], [heading, " esc close "], [heading, ""]]), ...gap().map(row), ...rows, ...gap().map(row), foot];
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
