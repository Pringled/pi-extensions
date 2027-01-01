import { AssistantMessageComponent, CompactionSummaryMessageComponent, CustomEditor, CustomMessageComponent, type ExtensionAPI, keyText, ToolExecutionComponent, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { currentTheme, drawInput, type InputLine, shimmer, strong } from "./look.ts";
import { compositeTuiLine, Container, Loader, Markdown, MouseRegion, Spacer, stripTerminalSequences, Text, TruncatedText, truncateToWidth, TuiAltScreen, visibleWidth } from "@earendil-works/pi-tui";

const PROMPT = "❯";
const REPLY = "●";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";
// ✱ rather than ✳, which Windows Terminal draws as a green emoji
const SPINNER = ["·", "✢", "✱", "✶", "✻", "✽", "✻", "✶", "✱", "✢"];
const LEADING_ESCAPES = /^((?:\x1b\[[0-9;]*m|\x1b\][^\x07]*\x07)*) {2}/;
const OSC133_START = "\x1b]133;A\x07";
const OSC133_END = "\x1b]133;B\x07\x1b]133;C\x07";
const patched = Symbol.for("pi-polish.patched");

/** Pi's markdown theme with brighter bold text, • bullets and quotes in normal text. */
function polishedMarkdown(own: any) {
	return {
		...own,
		bold: (s: string) => (currentTheme() ? strong(currentTheme(), s) : own.bold(s)),
		listBullet: (s: string) => own.listBullet(s.replace(/^[-*+] /, "• ")),
		// Quotes are often text to read or send, such as a draft reply, so they aren't dimmed or in italics
		quote: (s: string) => s.replace(/^\x1b\[3m|\x1b\[23m$/g, ""),
		quoteBorder: (s: string) => own.quoteBorder(s.replace("│", "▎")),
	};
}

function markFirstLine(line: string, marker: string): string {
	return line.replace(LEADING_ESCAPES, (_m, esc: string) => `${esc}${marker} `);
}

function patchOnce(proto: any, method: string, wrap: (original: (...args: any[]) => any) => (...args: any[]) => any) {
	if (!proto || typeof proto[method] !== "function" || proto[method][patched]) return;
	const replacement: any = wrap(proto[method]);
	replacement[patched] = true;
	proto[method] = replacement;
}

const underReplySeen = Symbol("pi-polish.seen");
// The lines that extensions add under the last reply, starting with how long it took. Shared, since a patch outlives /reload
const underReply: { rows?: any[]; toolStopped?: boolean } = ((globalThis as any)[Symbol.for("pi-polish.underReply")] ??= {});

/** What comes after a new message isn't under the last reply. Pi also updates messages that are already there. */
function startsAnew(message: any) {
	if (!message[underReplySeen]) {
		message.isAfterStop = underReply.toolStopped;
		underReply.rows = undefined;
		underReply.toolStopped = false;
	}
	message[underReplySeen] = true;
}

const isJob = (row: any) => row instanceof CustomMessageComponent && (row as any).message.customType === "background-job" && !(row as any).message.details?.error;

/** Whether an extension's message belongs to what's above it: a job that ended to the tools, and a goal to the lines under a reply. */
function isJoined(row: any): boolean {
	if (row.message.customType === "goal") return row.underReply.some((line: any) => line.hasContent() && !line.isHidden);
	let above = row.rowAbove;
	while (above?.drawn === 0) above = above.rowAbove;
	return isJob(row) && above?.drawn === 1 && (above instanceof ToolExecutionComponent || isJob(above));
}

/** Draws the lines under a reply as one block, without the empty line that Pi puts above each. */
function joinRows(first: any) {
	if (first.above) return;
	first.above = [];
	underReply.rows = [first];
	patchOnce(Object.getPrototypeOf(first), "rebuild", (original) =>
		function (this: any) {
			original.call(this);
			if (!this.hasContent()) return;
			if (!this.above) {
				this.above = [...(underReply.rows ?? [])];
				underReply.rows?.push(this);
			}
			if (this.above.some((row: any) => row.hasContent() && !row.isHidden)) this.children.shift();
		},
	);
}

export default function (pi: ExtensionAPI) {
	try {
		patchOnce(AssistantMessageComponent.prototype, "updateContent", (original) =>
			function (this: any, message: any, ...rest: any[]) {
				// Two columns of padding so reply text lines up behind the ● marker, like tool rows
				this.outputPad = Math.max(this.outputPad ?? 1, 2);
				original.call(this, message, ...rest);
				startsAnew(this);
				// Pressing escape isn't an error. A tool row above that was stopped says so itself
				if (message.stopReason === "aborted" && !this.hasToolCalls) {
					const rows: any[] = this.contentContainer.children;
					const last = rows.at(-1);
					if (last instanceof Text && /Operation aborted/.test((last as any).text)) {
						if (message.content.length || !this.isAfterStop) last.setText(currentTheme()?.fg("dim", "Stopped") ?? "Stopped");
						else for (const row of rows.slice(-2)) row.render = () => [];
					}
				}
				// Hidden thinking draws nothing instead of a "Thinking..." line plus spacers. Its rows stay in place,
				// so extensions that read pi's layout, like pi-stereo-view, still match it
				// A block collapsed by clicking it while thinking is shown keeps its line, so it can be clicked open again
				const children: any[] = this.hideThinkingBlock ? (this.contentContainer?.children ?? []) : [];
				children.forEach((child, i) => {
					if (!(child instanceof MouseRegion) || !((child as any).child instanceof Text)) return;
					const spacer = [children[i + 1], children[i - 1]].find((c) => c instanceof Spacer);
					for (const row of [child, spacer]) if (row) row.render = () => [];
				});
				// Text blocks are the Markdown children without a default style; thinking blocks carry one
				for (const child of this.contentContainer?.children ?? []) {
					if (!(child instanceof Markdown) || (child as any).defaultTextStyle !== undefined || (child as any)[patched]) continue;
					const render = child.render.bind(child);
					(child as any).theme = polishedMarkdown((child as any).theme);
					child.render = (width: number) => {
						const lines = [...render(width)];
						const first = lines.findIndex((l) => l.replace(/\x1b\[[0-9;]*m/g, "").trim());
						if (first >= 0) lines[first] = markFirstLine(lines[first], REPLY);
						return lines;
					};
					(child as any)[patched] = true;
				}
			},
		);

		patchOnce(ToolExecutionComponent.prototype, "updateResult", (original) =>
			function (this: any, result: any, ...rest: any[]) {
				underReply.toolStopped = Boolean(result.isError) && /(?:Operation|Command) aborted$/.test(result.content?.at(-1)?.text ?? "");
				return original.call(this, result, ...rest);
			},
		);

		// Messages that belong to what's above them come without the empty line that Pi puts above each
		patchOnce(Container.prototype, "addChild", (original) =>
			function (this: any, child: any) {
				if (child instanceof CustomMessageComponent) (child as any).underReply = [...(underReply.rows ?? [])];
				if ([ToolExecutionComponent, AssistantMessageComponent, CustomMessageComponent].some((kind) => child instanceof kind)) (child as any).rowAbove = this.children.at(-1);
				return original.call(this, child);
			},
		);
		for (const { prototype } of [AssistantMessageComponent, ToolExecutionComponent, CustomMessageComponent]) {
			patchOnce(prototype, "render", (original) =>
				function (this: any, width: number) {
					const lines: string[] = original.call(this, width);
					this.drawn = lines.length - (lines[0] === "" ? 1 : 0);
					this.isJoined = this instanceof CustomMessageComponent && lines[0] === "" && isJoined(this);
					return this.isJoined ? lines.slice(1) : lines;
				},
			);
		}
		patchOnce(CustomMessageComponent.prototype, "handleMouse", (original) =>
			function (this: any, event: any) {
				return original.call(this, this.isJoined ? { ...event, y: event.y + 1, height: event.height + 1 } : event);
			},
		);

		// A compaction is one dim line until it's opened, instead of a colored box
		patchOnce(CompactionSummaryMessageComponent.prototype, "updateDisplay", (original) =>
			function (this: any) {
				this.box ??= { paddingX: this.paddingX, paddingY: this.paddingY, bgFn: this.bgFn };
				original.call(this);
				const theme = currentTheme();
				Object.assign(this, this.expanded || !theme ? this.box : { paddingX: 0, paddingY: 0, bgFn: undefined });
				if (!this.expanded && theme) this.children[0].child = new Text(theme.fg("dim", `Compacted from ${this.message.tokensBefore.toLocaleString()} tokens · ${keyText("app.tools.expand")} to expand`), 2, 0);
				this.invalidateCache();
			},
		);

		// Messages that wait for Pi line up with the text above them
		patchOnce(TruncatedText.prototype, "render", (original) =>
			function (this: any, width: number) {
				if (this.paddingX === 1 && /^(?:\x1b\[[\d;]*m)*(?:Steering: |Follow-up: |↳ .+ to edit all queued messages)/.test(this.text)) this.paddingX = 2;
				return original.call(this, width);
			},
		);

		// Scrolled up, the way back to the end sits in the line above the input, where it covers no text
		patchOnce(TuiAltScreen.prototype, "compositeScrollToEndIndicator", (original) =>
			function (this: any, screen: string[], layout: any, width: number) {
				const pis = original.call(this, screen, layout, width);
				const theme = currentTheme();
				if (!theme || !this.scrollToEndIndicatorRect) return pis;
				const key = keyText("tui.altScreen.bottom");
				const lines = screen.map((line) => stripTerminalSequences(line).trimEnd());
				// Below the chat, which can have lines like it: the one above the input, or else a menu's or the one below the input
				const rules = lines.flatMap((line, i) => (i > this.scrollToEndIndicatorRect.row && /^ *─{8,}$/.test(line) ? [i] : []));
				const row = rules.find((i) => lines[i + 1]?.startsWith(PROMPT)) ?? rules.at(-1) ?? -1;
				const room = (lines[row]?.length ?? 0) - 10;
				const label = ["Jump to latest", "Latest"].map((text) => ` ${theme.fg("accent", "↓")} ${theme.fg("text", text)}${key && theme.fg("dim", ` · ${key}`)} `).find((text) => visibleWidth(text) <= room);
				if (!label) return pis;
				const column = Math.floor((room + 10 - visibleWidth(label)) / 2);
				// A click on it goes to the end, like on Pi's own
				this.scrollToEndIndicatorRect = { row, column, width: visibleWidth(label) };
				return screen.map((line, i) => (i === row ? compositeTuiLine(line, label, column, visibleWidth(label), width) : line));
			},
		);

		// Past prompts: one highlighted line with the ❯ marker instead of a padded three-line box
		patchOnce(UserMessageComponent.prototype, "rebuild", (original) =>
			function (this: any) {
				this.outputPad = Math.max(this.outputPad ?? 1, 2);
				startsAnew(this);
				return original.call(this);
			},
		);
		patchOnce(UserMessageComponent.prototype, "render", (original) =>
			function (this: any, width: number) {
				const lines: string[] = original.call(this, width);
				if (lines.length < 3) return lines;
				const strip = (l: string) => l.replace(OSC133_START, "").replace(OSC133_END, "");
				const body = lines.slice(1, -1).map(strip);
				// The same mark as in the input
				body[0] = OSC133_START + markFirstLine(body[0], currentTheme()?.fg("accent", PROMPT) ?? PROMPT);
				body[body.length - 1] += OSC133_END;
				return body;
			},
		);
	} catch (err) {
		console.error(`[pi-polish] could not patch message components: ${(err as Error).message}`);
	}

	// Working line in the theme's accent: what pi is doing now, elapsed time and output tokens for this run
	let started = 0;
	let tokens = 0;
	let streamed = 0;
	// The spinner starts in the first column, under the other markers. Only Pi's working line has frames set by an extension
	patchOnce(Loader.prototype, "render", (original) =>
		function (this: any, width: number): string[] {
			const lines = original.call(this, width);
			return this.renderIndicatorVerbatim ? lines.map((line: string) => line.replace(/^ /, "")) : lines;
		},
	);
	let phase = "Thinking";
	// The phase of each tool call that's running, since several can run at once
	const tools = new Map<string, string>();
	let timer: NodeJS.Timeout | undefined;
	const fmtTokens = (n: number) => (n < 1000 ? `${n}` : `${(n / 1000).toFixed(1)}k`);
	// The phase that the indicator shows, set only when it changes, since setting the frames starts them over
	let shown: string | undefined;
	const show = (ctx: any) => {
		const secs = Math.round((Date.now() - started) / 1000);
		if (shown !== phase) ctx.ui.setWorkingIndicator({ frames: shimmer(ctx.ui.theme, `${phase}…`, SPINNER), intervalMs: 160 });
		shown = phase;
		ctx.ui.setWorkingMessage(ctx.ui.theme.fg("dim", `(${secs}s · ↓ ${fmtTokens(tokens + Math.round(streamed / 4))} tokens)`));
	};
	// Just the verb for tools that pi-polish draws as live rows, which already show what is running;
	// other extensions' tools keep their name, since their rows may not
	const PHASES: Record<string, string> = {
		bash: "Running",
		read: "Reading",
		edit: "Editing",
		write: "Writing",
		grep: "Searching",
		find: "Searching",
		tool_search: "Searching",
		web_fetch: "Fetching",
		bg_run: "Starting a background job",
		questionnaire: "Waiting for your answer",
	};
	const toolPhase = (name: string) => (Object.hasOwn(PHASES, name) ? PHASES[name] : undefined) ?? (name.startsWith("mcp__") ? "Calling" : `Running ${name}`);
	pi.on("agent_start", async (_event, ctx) => {
		if (!ctx.hasUI) return;
		started = Date.now();
		tokens = 0;
		streamed = 0;
		phase = "Thinking";
		tools.clear();
		// Set for each run, so it follows a theme picked since
		shown = undefined;
		show(ctx);
		clearInterval(timer);
		timer = setInterval(() => show(ctx), 1000);
	});
	const sizeOf = (value: unknown): number =>
		typeof value === "string" ? value.length : value && typeof value === "object" ? Object.values(value).reduce((n: number, v) => n + sizeOf(v), 0) : 0;
	pi.on("message_update", async (event, ctx) => {
		if (!ctx.hasUI || event.message.role !== "assistant") return;
		const parts = (event.message as any).content ?? [];
		const last = parts[parts.length - 1];
		// A long file takes a while to come in, before the tool itself starts
		const isFile = last?.name === "write" || last?.name === "edit";
		phase = last?.type === "text" ? "Responding" : last?.type === "toolCall" ? (isFile ? PHASES[last.name] : "Preparing a tool call") : "Thinking";
		streamed = parts.reduce((n: number, c: any) => n + sizeOf(c.text ?? c.thinking ?? c.arguments), 0);
		if (shown !== phase) show(ctx);
	});
	pi.on("message_start", async () => {
		underReply.rows = undefined;
	});
	pi.on("message_end", async (event) => {
		if (event.message.role !== "assistant") return;
		tokens += (event.message as any).usage?.output ?? 0;
		streamed = 0;
	});
	pi.on("tool_execution_start", async (event, ctx) => {
		if (!ctx.hasUI) return;
		phase = toolPhase(event.toolName);
		tools.set(event.toolCallId, phase);
		show(ctx);
	});
	pi.on("tool_execution_end", async (event) => {
		tools.delete(event.toolCallId);
		phase = [...tools.values()].at(-1) ?? "Thinking";
	});
	// How long a run took and when it ended, under Pi's reply. The model doesn't see it. Runs under 30 seconds only show
	// it with ctrl+o
	pi.registerEntryRenderer<string>("run-time", function (this: any, entry, { expanded }, theme) {
		const time = entry.data ?? "";
		// Pi calls this on its own row, which would still draw a blank line above an empty text
		if (this) {
			this.isHidden = !expanded && /^[12]?\ds/.test(time);
			this.render = this.isHidden ? () => [] : Container.prototype.render;
			joinRows(this);
		}
		return new Text(theme.fg("dim", `Worked for ${time}`), 2, 0);
	});
	pi.on("agent_end", async (event, ctx) => {
		clearInterval(timer);
		timer = undefined;
		if (!ctx.hasUI) return;
		ctx.ui.setWorkingMessage();
		// Pi may try again after an error, and each try would leave a line
		const last = event.messages.at(-1);
		if (ctx.mode !== "tui" || (last?.role === "assistant" && last.stopReason === "error")) return;
		const secs = Math.round((Date.now() - started) / 1000);
		const took = secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${secs % 60}s`;
		const done = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
		pi.appendEntry("run-time", `${took} · ${done}`);
	});
	pi.on("session_start", async (_event, ctx) => {
		if (!ctx.hasUI) return;
		const { inputTop, inputBottom } = (pi.getSettings() as { polish?: { inputTop?: InputLine; inputBottom?: InputLine } }).polish ?? {};
		// ❯ before the input: two columns of editor padding, with the marker drawn into the first content line
		const previous = ctx.ui.getEditorComponent();
		ctx.ui.setEditorComponent((tui, theme, keybindings) => {
			const editor: any = previous?.(tui, theme, keybindings) ?? new CustomEditor(tui, theme, keybindings);
			const render = editor.render.bind(editor);
			editor.render = (width: number) => {
				// Set on every render because pi may apply its own editor padding setting after creation
				editor.paddingX = 2;
				const lines: string[] = render(width);
				return drawInput(lines, ctx.ui.theme, String(editor.getText?.() ?? "").startsWith("!"), PROMPT, inputTop, inputBottom);
			};
			return editor;
		});
	});
	pi.on("session_shutdown", async () => clearInterval(timer));
}
