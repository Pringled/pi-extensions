import { basename } from "node:path";
import { type ExtensionAPI, keyText, VERSION } from "@earendil-works/pi-coding-agent";
import { type Color, colorToOkhsl, foregroundAnsi, mixColors, okhslColor, parseColor, stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

// The UI theme, kept globally since Pi loads each of these files on its own
const themeKey = Symbol.for("pi-polish.markdownTheme");
export const currentTheme = (): any => (globalThis as any)[themeKey];
export const keepTheme = (theme: unknown) => {
	(globalThis as any)[themeKey] = theme;
};

/** Replaces a method of one of Pi's components. After /reload the new version takes the place of the last one. */
export function patch(proto: any, method: string, make: (original: any) => any): void {
	// pi-polish 0.3.10 and older marked what they replaced with true, and stay in place until Pi restarts
	if (typeof proto?.[method] !== "function" || proto[method][Symbol.for("pi-polish.patched")] === true) return;
	const key = Symbol.for(`pi-polish.patch.${method}`);
	if (!Object.hasOwn(proto, key)) {
		const slot = { original: proto[method], current: undefined as any };
		proto[key] = slot;
		proto[method] = function (this: any, ...args: any[]) {
			return slot.current.apply(this, args);
		};
	}
	proto[key].current = make(proto[key].original);
}

// Mixed as RGB, since going around the color wheel (oklch) gives other hues on the way to a grey. Only the logo wants those
const FG_END = "\x1b[39m";
export const mixed = (theme: any, from: string, to: string | Color, amount: number) =>
	foregroundAnsi(mixColors(theme.colors[from], typeof to === "string" ? theme.colors[to] : to, amount, "srgb"), theme.getColorMode());

/** Bold text a step brighter than the text around it, or darker on a light background. */
export const strong = (theme: any, text: string) => `${mixed(theme, "text", parseColor(theme.appearance === "light" ? "#000000" : "#ffffff"), 0.55)}${theme.bold(text)}${FG_END}`;

/** Text in one color that fades into another between two points of its width, or in the second one without truecolor, which would show bands. */
export function fade(theme: any, text: string, from: Color, to: Color, start: number, end: number, space: "srgb" | "oklch" = "srgb"): string {
	const mode = theme.getColorMode();
	if (mode !== "truecolor") return foregroundAnsi(to, mode) + text + FG_END;
	const chars = [...text];
	const step = Math.max(1, Math.ceil(chars.length / 40));
	let out = "";
	for (let i = 0; i < chars.length; i += step) out += foregroundAnsi(mixColors(from, to, Math.min(1, Math.max(0, (i / Math.max(1, chars.length - 1) - start) / (end - start))), space), mode) + chars.slice(i, i + step).join("");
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
	const cut = truncateToWidth(left, room, currentTheme()?.fg("dim", "…") ?? "…");
	return right ? truncateToWidth(cut + " ".repeat(Math.max(0, width - visibleWidth(cut) - visibleWidth(right))) + right, width) : cut;
}

/** How the line above or below the input looks: one that fades out, Pi's own or none. */
export type InputLine = "fade" | "solid" | "none";

/** The lines Pi's editor draws, with its own lines above and below and the prompt. The number of lines stays the same, for clicks. */
export function drawInput(lines: string[], theme: any, bash: boolean, prompt: string, top: InputLine = "fade", bottomLine: InputLine = "none"): string[] {
	let bottom = lines.length - 1;
	while (bottom > 0 && !stripTerminalSequences(lines[bottom]).startsWith("─")) bottom--;
	if (bottom < 1) return lines;
	const from = bash ? "bashMode" : "accent";
	// The line is so thin that it loses color on screen, so it starts a bit stronger than the accent color and ends in a grey
	// close to the background
	const light = theme.appearance === "light";
	const accent = colorToOkhsl(theme.colors[from]);
	const start = okhslColor(accent.h, Math.min(1, accent.s * 1.35), light ? Math.max(0, accent.l - 0.06) : Math.max(accent.l, Math.min(0.85, accent.l + 0.08)));
	const border = colorToOkhsl(theme.colors.borderMuted);
	const grey = okhslColor(border.h, border.s, light ? Math.max(border.l, 0.87) : Math.min(border.l, 0.3));
	const draw = (line: string, look: InputLine) => {
		if (look === "solid") return line;
		const text = stripTerminalSequences(line);
		if (look === "fade") return fade(theme, text, start, grey, 0.18, 0.7);
		// Only kept when it says how many lines there are past it
		return /[^─]/.test(text) ? theme.fg("borderMuted", text) : "";
	};
	return lines.map((line, i) => {
		if (i === 0) return draw(line, top);
		if (i === 1) return `${theme.fg(from, prompt)} ${line.slice(2)}`;
		return i === bottom ? draw(line, bottomLine) : line;
	});
}

// Pi's logo, in half blocks
const LOGO = ["█▀█ ", "█▀ █"];

function header(theme: any, width: number): string[] {
	const text = [
		`${strong(theme, basename(process.cwd()) || "Pi")}  ${theme.fg("dim", `Pi ${VERSION}`)}`,
		theme.fg("muted", `${keyText("app.interrupt")} to interrupt · / for commands · ! for shell · ${keyText("app.tools.expand")} for details`),
	];
	return ["", ...LOGO.map((row, i) => truncateToWidth(`  ${fade(theme, row, theme.colors.accent, theme.colors.mdLink, 0, 1, "oklch")}  ${text[i]}`, width)), ""];
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", async (_event, ctx) => {
		// Nothing to replace with Pi's "quietStartup": true
		if (!ctx.hasUI || (pi.getSettings() as { quietStartup?: unknown }).quietStartup === true) return;
		ctx.ui.setHeader((_tui, theme) => ({ invalidate() {}, render: (width) => header(theme, width) }));
	});
}
