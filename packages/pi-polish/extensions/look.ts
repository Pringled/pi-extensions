import { basename } from "node:path";
import { type ExtensionAPI, keyText, VERSION } from "@earendil-works/pi-coding-agent";
import { type Color, foregroundAnsi, mixColors, parseColor, stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

// The UI theme, kept globally: after /reload the prototypes are still patched by the first load, which reads it from here
const themeKey = Symbol.for("pi-polish.markdownTheme");
export const currentTheme = (): any => (globalThis as any)[themeKey];
export const keepTheme = (theme: unknown) => {
	(globalThis as any)[themeKey] = theme;
};

// Mixed as RGB, since going around the color wheel (oklch) gives other hues on the way to a grey. Only the logo wants those
const FG_END = "\x1b[39m";
export const mixed = (theme: any, from: string, to: string | Color, amount: number) =>
	foregroundAnsi(mixColors(theme.colors[from], typeof to === "string" ? theme.colors[to] : to, amount, "srgb"), theme.getColorMode());

/** Bold text a step brighter than the text around it, or darker on a light background. */
export const strong = (theme: any, text: string) => `${mixed(theme, "text", parseColor(theme.appearance === "light" ? "#000000" : "#ffffff"), 0.55)}${theme.bold(text)}${FG_END}`;

/** Text that fades from one color into another over its first part, or in the second one without truecolor, which would show bands. */
export function fade(theme: any, text: string, from: Color, to: Color, over: number, space: "srgb" | "oklch" = "srgb"): string {
	const mode = theme.getColorMode();
	if (mode !== "truecolor") return foregroundAnsi(to, mode) + text + FG_END;
	const chars = [...text];
	const step = Math.max(1, Math.ceil(chars.length / 40));
	let out = "";
	for (let i = 0; i < chars.length; i += step) out += foregroundAnsi(mixColors(from, to, Math.min(1, i / Math.max(1, chars.length * over)), space), mode) + chars.slice(i, i + step).join("");
	return out + FG_END;
}

/** Frames of the spinner and the text in the accent color, with a soft light moving over the text: the same color, a bit closer to the theme's text. */
export function shimmer(theme: any, text: string, spinner: string[]): string[] {
	const chars = [...text];
	const light = (away: number) => (away < 3 && theme.getColorMode() === "truecolor" ? mixed(theme, "accent", "text", 0.4 * (1 - away / 3)) : theme.getFgAnsi("accent"));
	// Whole rounds of the spinner, so it doesn't jump when the frames start over
	const count = Math.ceil((chars.length + 16) / spinner.length) * spinner.length;
	return Array.from({ length: count }, (_, at) => `${theme.fg("accent", spinner[at % spinner.length])} ${chars.map((c, i) => light(Math.abs(i - at + 3)) + c).join("")}${FG_END}`);
}

/** One line with something at its right edge, which stays when the left part has to be cut. */
export function spread(left: string, right: string, width: number): string {
	const room = Math.max(0, width - visibleWidth(right) - (right ? 2 : 0));
	const cut = truncateToWidth(left, room);
	return right ? truncateToWidth(cut + " ".repeat(Math.max(0, width - visibleWidth(cut) - visibleWidth(right))) + right, width) : cut;
}

/** The lines Pi's editor draws, with one line above that fades out and the prompt. The number of lines stays the same, for clicks. */
export function drawInput(lines: string[], theme: any, bash: boolean, prompt: string): string[] {
	let bottom = lines.length - 1;
	while (bottom > 0 && !stripTerminalSequences(lines[bottom]).startsWith("─")) bottom--;
	if (bottom < 1) return lines;
	const from = bash ? "bashMode" : "accent";
	const below = stripTerminalSequences(lines[bottom]);
	// A grey between the theme's borders and its dim text, with a softened accent color at the start
	const grey = mixColors(theme.colors.borderMuted, theme.colors.dim, 0.5, "srgb");
	return lines.map((line, i) => {
		if (i === 0) return fade(theme, stripTerminalSequences(line), mixColors(theme.colors[from], grey, 0.15, "srgb"), grey, 0.4);
		if (i === 1) return `${theme.fg(from, prompt)} ${line.slice(2)}`;
		// Only kept when it says how many lines are below
		return i === bottom ? (/[^─]/.test(below) ? theme.fg("borderMuted", below) : "") : line;
	});
}

// Pi's logo, in half blocks
const LOGO = ["█▀█ ", "█▀ █"];

function header(theme: any, width: number): string[] {
	const text = [
		`${strong(theme, basename(process.cwd()) || "Pi")}  ${theme.fg("dim", `Pi ${VERSION}`)}`,
		theme.fg("dim", `${keyText("app.interrupt")} to interrupt · / for commands · ! for shell · ${keyText("app.tools.expand")} for details`),
	];
	return ["", ...LOGO.map((row, i) => truncateToWidth(`  ${fade(theme, row, theme.colors.accent, theme.colors.mdLink, 1, "oklch")}  ${text[i]}`, width)), ""];
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", async (_event, ctx) => {
		// Nothing to replace with Pi's "quietStartup": true
		if (!ctx.hasUI || (pi.getSettings() as { quietStartup?: unknown }).quietStartup === true) return;
		ctx.ui.setHeader((_tui, theme) => ({ invalidate() {}, render: (width) => header(theme, width) }));
	});
}
