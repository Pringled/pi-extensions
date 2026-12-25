import { basename } from "node:path";
import { type ExtensionAPI, keyText, VERSION } from "@earendil-works/pi-coding-agent";
import { type Color, foregroundAnsi, mixColors, parseColor, stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

export const LOOKS = ["line", "box", "panel"] as const;
export type Look = (typeof LOOKS)[number];

// Kept globally: Pi's patched components outlive a /reload, and pi-context-bar, pi-tasklist and pi-background follow it too
const key = Symbol.for("pi-polish.look");
export const look = (): Look | undefined => (globalThis as any)[key];
const setLook = (name: unknown) => {
	(globalThis as any)[key] = LOOKS.find((l) => l === name);
};

// The UI theme, kept globally: after /reload the prototypes are still patched by the first load, which reads it from here
const themeKey = Symbol.for("pi-polish.markdownTheme");
export const currentTheme = (): any => (globalThis as any)[themeKey];
export const keepTheme = (theme: unknown) => {
	(globalThis as any)[themeKey] = theme;
};

const FG_END = "\x1b[39m";
export const mixed = (theme: any, from: string, to: string | Color, amount: number) =>
	foregroundAnsi(mixColors(theme.colors[from], typeof to === "string" ? theme.colors[to] : to, amount), theme.getColorMode());

/** Bold text a step brighter than the text around it, or darker on a light background. */
export const strong = (theme: any, text: string) => `${mixed(theme, "text", parseColor(theme.appearance === "light" ? "#000000" : "#ffffff"), 0.55)}${theme.bold(text)}${FG_END}`;

/** Text that fades from one of the theme's colors into another over its first part. */
export function fade(theme: any, text: string, from: string, to: string, over = 0.7): string {
	const chars = [...text];
	const step = Math.max(1, Math.ceil(chars.length / 40));
	let out = "";
	for (let i = 0; i < chars.length; i += step) out += mixed(theme, from, to, Math.min(1, i / Math.max(1, chars.length * over))) + chars.slice(i, i + step).join("");
	return out + FG_END;
}

/** Frames of a soft light that moves over the text, for the working line. */
export function shimmer(theme: any, text: string): string[] {
	const chars = [...text];
	const levels = [0, 0.15, 0.4, 0.75, 1].map((x) => mixed(theme, "muted", "text", x));
	return Array.from({ length: chars.length + 14 }, (_, at) => ` ${chars.map((c, i) => levels[Math.max(0, 4 - Math.abs(i - at + 4))] + c).join("")}${FG_END}`);
}

/** One line with something at its right edge, which stays when the left part has to be cut. */
export function spread(left: string, right: string, width: number): string {
	const room = Math.max(0, width - visibleWidth(right) - (right ? 2 : 0));
	const cut = truncateToWidth(left, room);
	return right ? truncateToWidth(cut + " ".repeat(Math.max(0, width - visibleWidth(cut) - visibleWidth(right))) + right, width) : cut;
}

/** The lines Pi's editor draws, with its borders in the current look. The number of lines stays the same, for clicks. */
export function drawInput(lines: string[], theme: any, bash: boolean, prompt: string): string[] {
	const style = look();
	let bottom = lines.length - 1;
	while (bottom > 0 && !stripTerminalSequences(lines[bottom]).startsWith("─")) bottom--;
	if (!style || bottom < 1) return lines;
	const from = bash ? "bashMode" : "accent";
	const [above, below] = [stripTerminalSequences(lines[0]), stripTerminalSequences(lines[bottom])];
	const scrolls = (border: string) => /[^─]/.test(border);
	const mark = `${theme.fg(from, prompt)} `;
	return lines.map((line, i) => {
		if (i > bottom) return line;
		const first = i === 1;
		if (style === "line") {
			if (i === 0) return fade(theme, above, from, "borderMuted");
			if (i === bottom) return scrolls(below) ? theme.fg("borderMuted", below) : "";
			return (first ? mark : "  ") + line.slice(2);
		}
		if (style === "box") {
			if (i === 0) return fade(theme, `╭${above.slice(1, -1)}╮`, from, "borderMuted");
			if (i === bottom) return fade(theme, `╰${below.slice(1, -1)}╯`, from, "borderMuted");
			return `${theme.fg(from, "│")} ${first ? mark : "  "}${line.slice(4, -1)}${theme.fg("borderMuted", "│")}`;
		}
		if (i === 0) return scrolls(above) ? theme.fg("borderMuted", above) : edge(theme, "▄", above.length);
		if (i === bottom) return scrolls(below) ? theme.fg("borderMuted", below) : edge(theme, "▀", below.length);
		return onPanel(theme, ` ${first ? mark : "  "}${line.slice(3)}`);
	});
}

/** Half a line in the color of the user's messages, which gives a panel some room above and below its text. */
export const edge = (theme: any, half: string, width: number) => foregroundAnsi(theme.colors.userMessageBg, theme.getColorMode()) + half.repeat(width) + FG_END;
const onPanel = (theme: any, line: string) => {
	const start = theme.bg("userMessageBg", "").slice(0, -"\x1b[49m".length);
	return `${start}${line.replaceAll("\x1b[0m", `\x1b[0m${start}`)}\x1b[49m`;
};

// Pi's logo, in half blocks
const LOGO = ["█▀█ ", "█▀ █"];

function header(theme: any, width: number): string[] {
	const text = [
		`${strong(theme, basename(process.cwd()) || "Pi")}  ${theme.fg("dim", `Pi ${VERSION}`)}`,
		theme.fg("dim", `/ for commands · ! for shell · ${keyText("app.tools.expand")} for details`),
	];
	return ["", ...LOGO.map((row, i) => truncateToWidth(`  ${fade(theme, row, "accent", "mdLink", 1)}  ${text[i]}`, width)), ""];
}

export default function (pi: ExtensionAPI) {
	const showHeader = (ctx: any) => {
		// Nothing to replace with Pi's "quietStartup": true
		if ((pi.getSettings() as { quietStartup?: unknown }).quietStartup === true) return;
		ctx.ui.setHeader(look() ? (_tui: any, theme: any) => ({ invalidate() {}, render: (width: number) => header(theme, width) }) : undefined);
	};
	pi.on("session_start", async (_event, ctx) => {
		setLook((pi.getSettings() as { polish?: { look?: string } }).polish?.look);
		if (ctx.hasUI && look()) showHeader(ctx);
	});
	pi.registerCommand("look", {
		description: "Try another look for this session: line, box, panel or classic",
		// None for a full name, so Enter runs the command
		getArgumentCompletions: (prefix) => [...LOOKS, "classic"].filter((l) => l !== prefix && l.startsWith(prefix)).map((l) => ({ value: l, label: l })),
		handler: async (args, ctx) => {
			const all = [undefined, ...LOOKS];
			const name = args.trim();
			if (name && name !== "classic" && !LOOKS.some((l) => l === name)) return ctx.ui.notify(`No look called ${name}. Use ${LOOKS.join(", ")} or classic.`, "warning");
			setLook(name || all[(all.indexOf(look()) + 1) % all.length]);
			showHeader(ctx);
			// Pi only hands out its tui to a widget, so one is set and removed again to draw everything in the new look
			ctx.ui.setWidget("pi-polish-look", (tui) => {
				tui.invalidate();
				tui.requestRender(true);
				return { invalidate() {}, render: () => [] };
			});
			ctx.ui.setWidget("pi-polish-look", undefined);
			ctx.ui.notify(`Look: ${look() ?? "classic"}`, "info");
		},
	});
}
