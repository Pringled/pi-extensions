import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { colorToOkhsl, foregroundAnsi, okhslColor, truncateToWidth, type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import { formatWindow, percent, trackCodexUsage } from "./codex.ts";
import { fmtTokens, showContext } from "./context-card.ts";

const BAR_WIDTH = 16;
const MIN_BAR_WIDTH = 5;
// What goes first when the window is too narrow for everything. The model and the context percentage always stay
const DROPS = ["long branch", "label", "weekly reset", "items", "reset", "weekly", "tokens", "bar", "usage", "thinking", "branch", "near reset", "provider"] as const;
/** Both ends of a long branch name, since the start says what kind it is and the end tells it from similar ones. */
const shorten = (branch: string) => (branch.length > 16 ? `${branch.slice(0, 7)}…${branch.slice(-8)}` : branch);

/** The unused part of a bar, in the theme's border color, or a quieter one where that's so light that the bar looks full. */
function track(theme: any, text: string): string {
	const { h, s, l } = colorToOkhsl(theme.colors.borderMuted);
	const quiet = okhslColor(h, s, theme.appearance === "light" ? Math.max(l, 0.84) : Math.min(l, 0.36));
	return `${foregroundAnsi(quiet, theme.getColorMode())}${text}\x1b[39m`;
}

export default function (pi: ExtensionAPI) {
	let redraw = () => {};
	// Other extensions can add a short text here that does something when it's clicked, such as pi-outputs' count
	const items = new Map<string, { text: string; open: () => void }>();
	(globalThis as any)[Symbol.for("pi-context-bar.item")] = (key: string, text: string | undefined, open: () => void) => {
		if (text) items.set(key, { text, open });
		else items.delete(key);
		redraw();
	};
	const getUsage = trackCodexUsage(pi, () => redraw());
	pi.on("thinking_level_select", async () => redraw());
	pi.on("session_shutdown", async () => { redraw = () => {}; });

	pi.registerCommand("context", { description: "Show what fills the context", handler: async (_args, ctx) => showContext(pi, ctx) });

	pi.on("session_start", async (_event, ctx) => {
		if (!ctx.hasUI) return;
		ctx.ui.setFooter((tui, theme, footerData) => {
			redraw = () => tui.requestRender();
			// Where the context is on the line, for clicks
			let from = 0;
			let to = 0;
			let clicks: { from: number; to: number; open: () => void }[] = [];
			const unsub = footerData.onBranchChange(() => tui.requestRender());

			// Both stats walk the history. Typing and resizing redraw the footer without moving the leaf.
			let cached: {
				sessionId: string;
				leafId: string | null;
				model: typeof ctx.model;
				window: number | undefined;
				cost: number;
				contextUsage: ReturnType<typeof ctx.getContextUsage>;
			} | undefined;
			function sessionStats() {
				const { sessionManager, model } = ctx;
				const sessionId = sessionManager.getSessionId();
				const leafId = sessionManager.getLeafId();
				const window = model?.contextWindow;
				if (cached && cached.sessionId === sessionId && cached.leafId === leafId && cached.model === model && cached.window === window) return cached;

				let cost = 0;
				for (const e of sessionManager.getBranch()) {
					if (e.type === "message" && e.message.role === "assistant" && e.message.provider !== "openai-codex") {
						cost += e.message.usage.cost.total;
					}
				}
				cached = { sessionId, leafId, model, window, cost, contextUsage: ctx.getContextUsage() };
				return cached;
			}

			return {
				dispose: unsub,
				invalidate() {},
				handleMouse(event: TuiMouseEvent) {
					if (event.type !== "click" || event.button !== "left") return undefined;
					const item = clicks.find((item) => event.x >= item.from && event.x < item.to);
					if (item) item.open();
					else if (event.x >= from && event.x < to) void showContext(pi, ctx);
					else return undefined;
					return { handled: true };
				},
				render(width: number): string[] {
					const { cost, contextUsage } = sessionStats();
					// Unknown right after a compaction, until the next reply
					const unknown = contextUsage?.tokens === null;
					const used = contextUsage?.tokens ?? 0;
					const contextWindow = contextUsage?.contextWindow ?? ctx.model?.contextWindow ?? 0;
					const pctUsed = Math.min(100, Math.max(0, contextUsage?.percent ?? (contextWindow > 0 ? (used / contextWindow) * 100 : 0)));
					const barColor = pctUsed >= 80 ? "error" : pctUsed >= 50 ? "warning" : "success";
					// The same line as pi-tasklist's progress, with at least one step once anything is used
					const bar = (size: number) => {
						const filled = Math.max(pctUsed > 0 ? 1 : 0, Math.round((pctUsed / 100) * size));
						return theme.fg(barColor, "━".repeat(filled)) + track(theme, "━".repeat(size - filled));
					};

					const branch = footerData.getGitBranch();
					// The thinking level only means something for models that can think
					const thinking = ctx.model?.reasoning ? pi.getThinkingLevel() : undefined;
					const codex = ctx.model?.provider === "openai-codex";
					const usage = getUsage();
					const free = !ctx.model?.cost?.input && !ctx.model?.cost?.output;

					// Other extensions' statuses (setStatus) go last, sorted by key and on one line, like in Pi's own footer
					const statuses = [...footerData.getExtensionStatuses()]
						.sort(([a], [b]) => a.localeCompare(b))
						.map(([, text]) => text.replace(/\s+/g, " ").trim())
						.filter(Boolean);

					const sep = theme.fg("dim", " │ ");
					const line = (dropped: number, barSize: number) => {
						const has = (part: (typeof DROPS)[number]) => DROPS.indexOf(part) >= dropped;
						const context = [
							has("bar") ? (has("label") ? theme.fg("muted", "Context ") : "") + bar(barSize) : theme.fg("muted", "ctx"),
							has("tokens") && theme.fg(unknown ? "muted" : "mdCode", `${unknown ? "?" : fmtTokens(used)}/${fmtTokens(contextWindow)}`),
							unknown ? !has("tokens") && theme.fg("muted", "?") : theme.fg(barColor, has("tokens") ? `(${percent(pctUsed)})` : percent(pctUsed)),
						];
						// A limit that is nearly reached always stays, and its reset almost always
						const limits = (usage ?? []).map((window, i) => ({ window, near: window.used_percent >= 80, i })).filter(({ near, i }) => near || has(i ? "weekly" : "usage"));
						const spent = codex
							? usage?.length
								? limits.map(({ window, near, i }) => {
										const [used, reset] = formatWindow(window);
										return theme.fg(window.used_percent >= 95 ? "error" : window.used_percent >= 80 ? "warning" : "success", used) + (has(near ? "near reset" : i ? "weekly reset" : "reset") ? theme.fg("muted", ` ${reset}`) : "");
									})
								: [has("usage") && theme.fg("dim", "Codex usage unavailable")]
							: [!free && has("usage") && theme.fg("success", `$${cost.toFixed(3)}`)];
						const model = theme.fg("mdCode", `${has("provider") ? `${ctx.model?.provider ?? "?"}/` : ""}${ctx.model?.id ?? "none"}`) + (thinking && has("thinking") ? theme.fg("muted", ` · ${thinking}`) : "");
						const branchSeg = theme.fg("mdLink", branch ? `⎇ ${has("long branch") ? branch : shorten(branch)}` : "no git");
						const before = [model, has("branch") && branchSeg, ""].filter((part) => part !== false).join(sep);
						const shown = context.filter(Boolean).join(" ");
						from = visibleWidth(before);
						to = from + visibleWidth(shown);
						let out = before + [shown, ...spent].filter(Boolean).join(sep);
						clicks = [];
						for (const { text, open } of has("items") ? items.values() : []) {
							const start = visibleWidth(out + sep);
							out += sep + theme.fg("muted", text);
							clicks.push({ from: start, to: start + visibleWidth(text), open });
						}
						return out;
					};
					// The bar shrinks before anything is left out
					let dropped = 0;
					while (dropped < DROPS.length && visibleWidth(line(dropped, MIN_BAR_WIDTH)) > width) dropped++;
					const spare = Math.max(0, width - visibleWidth(line(dropped, MIN_BAR_WIDTH)));
					let out = line(dropped, Math.min(BAR_WIDTH, MIN_BAR_WIDTH + spare));
					// Statuses only show when they fit whole
					for (const status of statuses) {
						if (visibleWidth(out + sep + status) > width) break;
						out += sep + status;
					}
					return [truncateToWidth(out, width)];
				},
			};
		});
	});
}
