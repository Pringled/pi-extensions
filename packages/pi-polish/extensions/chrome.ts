import { AssistantMessageComponent, CustomEditor, type ExtensionAPI, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { currentTheme, drawInput, shimmer, spread, strong } from "./look.ts";
import { Loader, Markdown, MouseRegion, Spacer, Text, truncateToWidth } from "@earendil-works/pi-tui";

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

export default function (pi: ExtensionAPI) {
	try {
		patchOnce(AssistantMessageComponent.prototype, "updateContent", (original) =>
			function (this: any, message: any, ...rest: any[]) {
				// Two columns of padding so reply text lines up behind the ● marker, like tool rows
				this.outputPad = Math.max(this.outputPad ?? 1, 2);
				original.call(this, message, ...rest);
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

		// Past prompts: one highlighted line with the ❯ marker instead of a padded three-line box
		patchOnce(UserMessageComponent.prototype, "rebuild", (original) =>
			function (this: any) {
				this.outputPad = Math.max(this.outputPad ?? 1, 2);
				return original.call(this);
			},
		);
		patchOnce(UserMessageComponent.prototype, "render", (original) =>
			function (this: any, width: number) {
				const lines: string[] = original.call(this, width);
				if (lines.length < 3) return lines;
				const strip = (l: string) => l.replace(OSC133_START, "").replace(OSC133_END, "");
				const body = lines.slice(1, -1).map(strip);
				// The bar runs along every line, so a long message stays one block
				const bar = currentTheme()?.fg("accent", "▌") ?? "▌";
				const marked = body.map((line) => markFirstLine(line, bar));
				marked[0] = OSC133_START + marked[0];
				marked[marked.length - 1] += OSC133_END;
				// Room above, so the start of each turn is easy to find
				return ["", ...marked];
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
		bg_run: "Starting a background job",
		questionnaire: "Waiting for your answer",
	};
	const toolPhase = (name: string) => (Object.hasOwn(PHASES, name) ? PHASES[name] : undefined) ?? (name.startsWith("mcp__") ? "Calling" : `Running ${name}`);
	pi.on("agent_start", async (_event, ctx) => {
		if (!ctx.hasUI) return;
		showTurn(undefined);
		started = Date.now();
		tokens = 0;
		streamed = 0;
		phase = "Thinking";
		// Set for each run, so it follows a theme picked since
		shown = undefined;
		show(ctx);
		clearInterval(timer);
		timer = setInterval(() => show(ctx), 1000);
	});
	pi.on("message_update", async (event, ctx) => {
		if (!ctx.hasUI || event.message.role !== "assistant") return;
		const parts = (event.message as any).content ?? [];
		const last = parts[parts.length - 1];
		phase = last?.type === "text" ? "Responding" : last?.type === "toolCall" ? "Preparing a tool call" : "Thinking";
		streamed = parts.reduce((n: number, c: any) => n + (c.text?.length ?? c.thinking?.length ?? 0), 0);
	});
	pi.on("message_end", async (event) => {
		if (event.message.role !== "assistant") return;
		tokens += (event.message as any).usage?.output ?? 0;
		streamed = 0;
	});
	pi.on("tool_execution_start", async (event, ctx) => {
		if (!ctx.hasUI) return;
		phase = toolPhase(event.toolName);
		show(ctx);
	});
	pi.on("tool_execution_end", async () => {
		phase = "Thinking";
	});
	pi.on("agent_end", async (_event, ctx) => {
		clearInterval(timer);
		timer = undefined;
		if (!ctx.hasUI) return;
		ctx.ui.setWorkingMessage();
		// How long the turn took and when it ended, until the next one starts
		const secs = Math.round((Date.now() - started) / 1000);
		const took = secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${secs % 60}s`;
		const done = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
		showTurn(`${took} · ${done}`);
	});
	// A jump in the session tree leaves the turn behind, so its summary goes too
	pi.on("session_tree", async () => showTurn(undefined));
	// Set once and updated in place: setting a widget again moves it below the ones other extensions added since,
	// while the turn line belongs at the top, where the working line was
	let turnLine: string | undefined;
	let redrawTurn = () => {};
	const showTurn = (line: string | undefined) => {
		turnLine = line;
		redrawTurn();
	};
	pi.on("session_start", async (_event, ctx) => {
		if (!ctx.hasUI) return;
		turnLine = undefined;
		setWidgetInOrder(ctx.ui, "pi-polish-turn", (tui, theme) => {
			redrawTurn = () => tui.requestRender();
			return { invalidate() {}, render: (width: number) => (turnLine ? [spread("", theme.fg("dim", turnLine), width), ""] : []) };
		});
		// ❯ before the input: two columns of editor padding, with the marker drawn into the first content line
		const previous = ctx.ui.getEditorComponent();
		ctx.ui.setEditorComponent((tui, theme, keybindings) => {
			const editor: any = previous?.(tui, theme, keybindings) ?? new CustomEditor(tui, theme, keybindings);
			const render = editor.render.bind(editor);
			editor.render = (width: number) => {
				// Set on every render because pi may apply its own editor padding setting after creation
				editor.paddingX = 2;
				const lines: string[] = render(width);
				return drawInput(lines, ctx.ui.theme, String(editor.getText?.() ?? "").startsWith("!"), PROMPT);
			};
			return editor;
		});
	});
	pi.on("session_shutdown", async () => clearInterval(timer));
}
