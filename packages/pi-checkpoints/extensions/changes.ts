import { homedir } from "node:os";
import { relative } from "node:path";
import { type ExtensionContext, generateDiffString, renderDiff, type Theme } from "@earendil-works/pi-coding-agent";
import { Key, matchesKey, stripTerminalSequences, truncateToWidth, type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";

/** A file's content before and after, as the hash it's saved under; null when it didn't exist. */
export type Change = { path: string; before: string | null; after: string | null };
/** What Pi changed for one of your messages, in order. */
export type Message = { prompt: string; changes: Change[] };

type Part = { lines: string[]; isNew: boolean };
type File = { path: string; name: string; parts: Part[]; added: number; removed: number };

const oneLine = (text: string) => stripTerminalSequences(text).replace(/[\s\x00-\x1f\x7f]+/g, " ").trim();

/** From a file's first content to its last. It has more parts when something other than Pi's edits changed it in between. */
export function netChanges(changes: Change[]): Map<string, Change[]> {
	const files = new Map<string, Change[]>();
	for (const change of changes) {
		const parts = files.get(change.path) ?? [];
		const last = parts.at(-1);
		if (last?.after === change.before) last.after = change.after;
		else parts.push({ ...change });
		files.set(change.path, parts);
	}
	for (const [path, parts] of files) {
		const changed = parts.filter((part) => part.before !== part.after);
		if (changed.length) files.set(path, changed);
		else files.delete(path);
	}
	return files;
}

/** Shows what Pi changed since one of your messages, newest first. Resolves when it's closed. */
export function showChanges(ctx: ExtensionContext, messages: Message[], read: (hash: string) => string, onOpen: (close: () => void) => void) {
	const diffOf = ({ before, after }: Change): Part => {
		const text = (hash: string | null) => (hash ? stripTerminalSequences(read(hash)).replaceAll("\r", "") : "");
		return { lines: generateDiffString(text(before), text(after)).diff.split("\n").filter(Boolean), isNew: before === null };
	};
	const nameOf = (path: string) => {
		const inside = relative(ctx.cwd, path);
		return oneLine(inside.startsWith("..") ? path.replace(homedir(), "~") : inside).replaceAll("\\", "/");
	};
	const filesSince = (back: number): File[] =>
		[...netChanges(messages.slice(-back).flatMap((message) => message.changes))].map(([path, changes]) => {
			const parts = changes.map(diffOf);
			const count = (sign: string) => parts.reduce((sum, { lines }) => sum + lines.filter((line) => line[0] === sign).length, 0);
			return { path, name: nameOf(path), parts, added: count("+"), removed: count("-") };
		});

	return ctx.ui.custom<void>((tui, theme: Theme, _kb, done) => {
		onOpen(() => done());
		// How many messages back it goes
		let back = 1;
		let files = filesSince(back);
		let at = 0;
		let top = 0;
		// Where each file's own row is among all rows
		let heads: number[] = [];
		let total = 0;
		const open = new Set<string>();
		// Without empty lines where the terminal is low
		const gap = () => (tui.terminal.rows < 20 ? 0 : 1);
		const page = () => Math.max(3, tui.terminal.rows - 8 - gap());
		const size = (file: File) => file.parts.reduce((sum, { lines }) => sum + lines.length + 1, 0);
		if (files.reduce((sum, file) => sum + size(file) + 1, 0) <= page()) for (const { path } of files) open.add(path);
		else if (files.length <= 3) open.add(files[0].path);

		const drawn = new Map<string, { width: number; lines: string[] }>();
		const draw = (file: File, width: number) => {
			const key = `${back} ${file.path}`;
			if (drawn.get(key)?.width !== width) {
				// With pi-polish, a diff looks as it does in the conversation
				const polished = (globalThis as any)[Symbol.for("pi-polish.diff")] as ((lines: string[], theme: Theme, path: string, isNew: boolean) => { render(width: number): string[] }) | undefined;
				const lines = file.parts.flatMap(({ lines, isNew }, i) => [
					...(i ? [theme.fg("dim", "    changed in between, not by Pi's edits")] : []),
					...(polished?.(lines, theme, file.path, isNew).render(width) ?? renderDiff(lines.join("\n"), { filePath: file.path }).split("\n").map((line) => `    ${line}`)),
					"",
				]);
				drawn.set(key, { width, lines });
			}
			return drawn.get(key)!.lines;
		};

		const scroll = (delta: number) => {
			top = Math.max(0, Math.min(total - page(), top + delta));
			// The selected file is always one you see something of
			const owner = (row: number) => Math.max(0, heads.filter((head) => head <= row).length - 1);
			at = Math.max(owner(top), Math.min(at, owner(top + page() - 1)));
		};
		// To the next file when it's in view, and otherwise through the diff
		const down = () => {
			if (heads[at + 1] < top + page()) at++;
			else scroll(1);
		};
		const up = () => {
			if (heads[at] >= top && heads[at - 1] >= top) at--;
			else scroll(-1);
		};
		const toggle = () => {
			const file = files[at];
			top = Math.min(top, heads[at]);
			if (open.delete(file.path)) return;
			open.add(file.path);
			// As much of its diff in view as fits
			top = Math.max(top, Math.min(heads[at], heads[at] + 1 + size(file) - page()));
		};
		const goBack = (to: number) => {
			if (to < 1 || to > messages.length) return;
			const { path } = files[at];
			back = to;
			files = filesSince(back);
			at = Math.max(0, files.findIndex((file) => file.path === path));
			top = 0;
		};

		const frame = (text: string) => theme.fg("border", text);
		const changed = (added: number, removed: number) => [added && theme.fg("toolDiffAdded", `+${added}`), removed && theme.fg("toolDiffRemoved", `−${removed}`)].filter(Boolean).join(" ");
		const title = (width: number) => {
			const count = theme.fg("muted", `${back > 1 ? ` · ${back} messages` : ""} · ${files.length} ${files.length === 1 ? "file" : "files"} `) + changed(files.reduce((sum, file) => sum + file.added, 0), files.reduce((sum, file) => sum + file.removed, 0));
			const start = ` ${theme.bold(theme.fg("toolTitle", "Changes"))}`;
			const keys = [back < messages.length && "← earlier", back > 1 && "→ later", "enter fold", "esc close"].filter(Boolean);
			// The keys go first when there's no room, and then your message
			while (keys.length && visibleWidth(start + count) + 24 + visibleWidth(keys.join(" · ")) > width - 6) keys.splice(-2, 1);
			const hint = keys.length ? ` ${keys.join(" · ")} ` : "";
			const room = width - 6 - visibleWidth(start + count + hint) - visibleWidth(' since ""');
			const prompt = oneLine(messages.at(-back)!.prompt);
			const since = room > 5 && prompt ? theme.fg("muted", " since ") + `"${stripTerminalSequences(truncateToWidth(prompt, room, "…"))}"` : "";
			const head = `${start}${since}${count} `;
			return truncateToWidth(frame("╭─") + head + frame("─".repeat(Math.max(1, width - 4 - visibleWidth(head + hint)))) + theme.fg("dim", hint) + frame("─╮"), width);
		};

		return {
			invalidate() {
				drawn.clear();
			},
			handleInput(data: string) {
				if (matchesKey(data, Key.alt("c")) || matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c")) || data === "q") return done();
				if (matchesKey(data, Key.left)) goBack(back + 1);
				else if (matchesKey(data, Key.right)) goBack(back - 1);
				else if (matchesKey(data, Key.up)) up();
				else if (matchesKey(data, Key.down)) down();
				else if (matchesKey(data, Key.pageUp)) scroll(2 - page());
				else if (matchesKey(data, Key.pageDown) || matchesKey(data, Key.space)) scroll(page() - 2);
				else if (matchesKey(data, Key.enter)) toggle();
				else return;
				tui.requestRender();
			},
			// A click on a file opens or folds it, and one on the title closes the view
			handleMouse(event: TuiMouseEvent) {
				const file = heads.indexOf(top + event.y - 1 - gap());
				if (event.type === "wheel" && event.wheelDelta) scroll(3 * Math.sign(event.wheelDelta));
				else if (event.type !== "click" || event.button !== "left") return undefined;
				else if (event.y === 0) done();
				else if (file >= 0 && event.y > gap() && event.y <= page() + gap()) {
					at = file;
					toggle();
				} else return undefined;
				return { handled: true };
			},
			render(width: number) {
				const inner = Math.max(1, width - 4);
				heads = [];
				const rows: string[] = [];
				files.forEach((file, i) => {
					const isOpen = open.has(file.path);
					const count = changed(file.added, file.removed);
					const room = Math.max(1, inner - visibleWidth(count) - 4);
					const name = visibleWidth(file.name) > room ? `…${file.name.slice(-room + 1)}` : file.name;
					const on = i === at;
					const mark = theme.fg(on ? "accent" : "dim", isOpen ? "▾ " : "▸ ");
					heads.push(rows.length);
					rows.push(mark + (on ? theme.bold(theme.fg("accent", name)) : name) + " ".repeat(Math.max(2, inner - 2 - visibleWidth(name + count))) + count, ...(isOpen ? draw(file, inner) : []));
				});
				total = rows.length;
				scroll(0);
				const lines = rows.slice(top, top + page());
				if (gap()) lines.unshift("");
				// A diff ends with an empty line, and a list of files doesn't
				if (gap() && lines.at(-1) && total < page()) lines.push("");
				const body = lines.map((line) => {
					const cut = truncateToWidth(line, inner, "…");
					return `${frame("│ ")}${cut}\x1b[0m${" ".repeat(Math.max(0, inner - visibleWidth(cut)))}${frame(" │")}`;
				});
				const place = total > page() ? ` ${Math.round((top / (total - page())) * 100)}% ` : "";
				const note = " files that only shell commands changed aren't listed ";
				const fits = visibleWidth(note + place) + 4 <= width;
				const foot = (fits ? note : "") + (place && `${fits ? "·" : ""}${place}`);
				return [title(width), ...body, frame(`╰${"─".repeat(Math.max(0, width - 3 - visibleWidth(foot)))}`) + theme.fg("dim", foot) + frame("─╯")].map((line) => truncateToWidth(line, width));
			},
		};
	});
}
