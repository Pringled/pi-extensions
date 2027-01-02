import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Markdown, sliceByColumn, stripTerminalSequences, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

import { currentTheme, keepTheme, strong } from "./look.ts";

const patched = Symbol.for("pi-polish.markdown");
// A cell that is only a number, such as 42, -3.5, 1,234, $12, 98%, 1.2k, 1.2e-5, 8/10, 12.4 MB, 2.3×, 30ms or 2m 5s, which a
// table aligns right
const NUMBER = /^[-+]?[$€£]?\d[\d,.]*(e[-+]?\d+)?(\/\d[\d,.]*)?\s?(%|[x×]|[kKMBT]|[kKMGT]?i?B|[nµμu]?s|ms|min|m|h)?$|^\d+[hm] ?\d+[ms]$/;
// A cell that stands for a missing value, which doesn't stop a column of numbers aligning right
const MISSING = /^([-–—?]|n\/?a|none|null|nan)$/i;
const plain = (s: string) => stripTerminalSequences(s).trim();
// Text breaks after spaces and hyphens, so blink-8M wraps as blink- / 8M, but never inside a link's hidden URL
const pieces = (s: string) => s.match(/(?:\x1b\]8;.*?(?:\x07|\x1b\\)|[^ -])+[ -]?|[ -]/g) ?? [];
const longestWord = (s: string) => Math.max(0, ...pieces(plain(s)).map((p) => visibleWidth(p.trimEnd())));

function wrap(text: string, width: number): string[] {
	const lines: string[] = [];
	let line = "";
	for (const piece of pieces(text)) {
		if (line && visibleWidth(line + piece.trimEnd()) > width) {
			lines.push(line.trimEnd());
			line = "";
		}
		line += piece;
	}
	lines.push(line.trimEnd());
	// A column's width of spaces makes Pi break right there, closing links and reopening them on the next line. A word longer
	// than the column breaks inside it, and Pi may leave an empty line before one
	const wrapped = wrapTextWithAnsi(lines.join(" ".repeat(width)), width).filter((l) => visibleWidth(l) > 0);
	return wrapped.length ? wrapped : [""];
}

/**
 * A table in a muted rounded grid, with a bold header.
 * Numbers never wrap and sit right; text cells wrap first, then headers onto as few lines as fit.
 * Undefined when even that doesn't fit, so Pi draws the table its own way.
 */
function table(md: any, theme: any, token: any, width: number, styleContext: any): string[] | undefined {
	const cell = (c: any): string => md.renderInlineTokens(c.tokens ?? [], styleContext);
	const head: string[] = token.header.map(cell);
	const rows: string[][] = token.rows.map((r: any[]) => r.map(cell));
	const numeric = (s: string) => !s || NUMBER.test(s) || MISSING.test(s);
	const right = head.map((_, i) => token.align[i] === "right" || rows.every((r) => numeric(plain(r[i] ?? ""))));
	// What the table asks for goes before what its cells look like
	const align = head.map((_, i): string => token.align[i] ?? (right[i] ? "right" : "left"));
	// Each column takes its width plus " │ " between columns and "│ " and " │" at the edges
	const total = (w: number[]) => w.reduce((a, b) => a + b, 0) + 3 * w.length + 1;
	const body = (i: number) => Math.max(0, ...rows.map((r) => visibleWidth(r[i] ?? "")));
	// Below these widths a column's words break inside: its header's for numbers, its longest word's for text
	const whole = head.map((h, i) => Math.max(longestWord(h), right[i] ? 0 : Math.max(0, ...rows.map((r) => longestWord(r[i] ?? "")))));
	const min = head.map((_, i) => (right[i] ? body(i) : Math.min(whole[i], 10)));
	if (total(min) > width) return undefined;
	// The narrowest width at which a header takes at most h lines
	const fit = (h: string, lines: number) => {
		let w = Math.max(1, longestWord(h));
		while (wrap(h, w).length > lines) w++;
		return w;
	};
	let w = head.map((h, i) => Math.max(body(i), visibleWidth(h)));
	const widest = (floor: number[], only = (_: number) => true) => w.reduce((best, x, j) => (only(j) && x > Math.max(floor[j], min[j]) && (best < 0 || x > w[best]) ? j : best), -1);
	// Text cells wrap before any header does: the widest text column narrows, down to its longest word and its header
	const header = head.map((h) => visibleWidth(h));
	for (let j = widest(whole.map((x, i) => Math.max(x, header[i])), (i) => !right[i]); total(w) > width && j >= 0; j = widest(whole.map((x, i) => Math.max(x, header[i])), (i) => !right[i])) w[j]--;
	for (let lines = 2; lines <= 6 && total(w) > width; lines++) {
		const tried = head.map((h, i) => Math.min(w[i], Math.max(right[i] ? body(i) : whole[i], fit(h, lines))));
		if (total(tried) <= width || lines === 6) w = tried;
	}
	// Still too wide: narrow the widest column that keeps its words whole, else a number column's header, else any text
	while (total(w) > width) w[[widest(whole), widest(min, (j) => right[j]), widest(min)].find((j) => j >= 0)!]--;
	const border = (s: string) => theme.fg("borderMuted", s);
	const lines = (cells: string[], style = (s: string) => s, bottom = false) => {
		let parts = w.map((cw, i) => wrap(cells[i] ?? "", cw));
		const height = Math.max(...parts.map((p) => p.length));
		// Headers sit on the rule, so a short one leaves no gap above it
		if (bottom) parts = parts.map((p) => [...Array(height - p.length).fill(""), ...p]);
		return Array.from({ length: height }, (_, k) => {
			const row = w.map((cw, i) => {
				const s = parts[i][k] ?? "";
				const pad = Math.max(0, cw - visibleWidth(s));
				const before = align[i] === "right" ? pad : align[i] === "center" ? Math.floor(pad / 2) : 0;
				return style(" ".repeat(before) + s + " ".repeat(pad - before));
			});
			return border("│ ") + row.join(border(" │ ")) + border(" │");
		});
	};
	const rule = (left: string, middle: string, end: string) => border(left + w.map((cw) => "─".repeat(cw + 2)).join(middle) + end);
	const drawn = rows.map((r) => lines(r));
	return [
		rule("╭", "┬", "╮"),
		...lines(head, (s) => strong(theme, s), true),
		rule("├", "┼", "┤"),
		// Rows of one line need no line between them; one that wraps does, or its text runs into the next row
		...drawn.flatMap((r, k) => (k && Math.max(r.length, drawn[k - 1].length) > 1 ? [rule("├", "┼", "┤"), ...r] : r)),
		rule("╰", "┴", "╯"),
	];
}

export default function (pi: ExtensionAPI) {
	// Pi's markdown theme has no muted border colour, so the table takes its colours from the UI theme
	pi.on("session_start", async (_event, ctx) => {
		if (ctx.hasUI) keepTheme(ctx.ui.theme);
	});

	const proto = Markdown.prototype as any;
	if (proto[patched] || typeof proto.renderToken !== "function" || typeof proto.renderTable !== "function" || typeof proto.renderInlineTokens !== "function") return;
	proto[patched] = true;
	const renderTable = proto.renderTable;
	const renderToken = proto.renderToken;

	proto.renderTable = function (this: any, token: any, width: number, nextTokenType: string | undefined, styleContext: any) {
		const theme = currentTheme();
		const lines = theme && table(this, theme, token, width, styleContext);
		if (!lines) return renderTable.call(this, token, width, nextTokenType, styleContext);
		return nextTokenType && nextTokenType !== "space" ? [...lines, ""] : lines;
	};

	const renderInlineTokens = proto.renderInlineTokens;
	proto.renderInlineTokens = function (this: any, tokens: any[], styleContext: any) {
		// Pi repeats a link's address unless its text is the same, and `notes.md` in backticks counted as different
		const links = tokens.map((token) => (token.type === "link" && token.text.replace(/^`|`$/g, "") === token.href ? { ...token, text: token.href } : token));
		return renderInlineTokens.call(this, links, styleContext);
	};

	proto.renderToken = function (this: any, token: any, width: number, nextTokenType: string | undefined, styleContext: any) {
		const after = nextTokenType && nextTokenType !== "space" ? [""] : [];
		// ### and smaller headings: bold, without the hashes Pi keeps to tell their level apart
		if (token.type === "heading" && token.depth >= 3) {
			const style = (s: string) => this.theme.bold(s);
			return [this.renderInlineTokens(token.tokens ?? [], { applyText: style, stylePrefix: this.getStylePrefix(style) }), ...after];
		}
		// Code without its ``` fences: the highlighting and the indent already set it apart
		if (token.type === "code") {
			const indent = this.theme.codeBlockIndent ?? "  ";
			const colored = (globalThis as any)[Symbol.for("pi-polish.code")]?.(token.text, token.lang ?? "", currentTheme());
			const code: string[] = colored ?? (this.theme.highlightCode ? this.theme.highlightCode(token.text, token.lang) : token.text.split("\n").map((l: string) => this.theme.codeBlock(l)));
			// Pi would wrap a long line at the left edge, outside the code
			const wrapped = code.flatMap((line) => {
				const room = Math.max(1, width - visibleWidth(indent));
				if (visibleWidth(line) <= room) return [line];
				const own = Math.min(/^ */.exec(stripTerminalSequences(line))![0].length, Math.floor(room / 2));
				return wrapTextWithAnsi(sliceByColumn(line, own, Number.MAX_SAFE_INTEGER), room - own).map((part) => " ".repeat(own) + part);
			});
			return [...wrapped.map((line) => indent + line), ...after];
		}
		return renderToken.call(this, token, width, nextTokenType, styleContext);
	};
}
