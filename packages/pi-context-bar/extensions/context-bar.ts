import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { colorToOkhsl, foregroundAnsi, okhslColor, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { formatWindow, percent, trackCodexUsage } from "./codex.ts";

const BAR_WIDTH = 16;
const MIN_BAR_WIDTH = 5;
// What goes first when the window is too narrow for everything. The model and the context percentage always stay
const DROPS = ["resets", "label", "weekly", "tokens", "bar", "usage", "thinking", "branch", "provider"] as const;

function fmtTokens(n: number): string {
	if (n < 1000) return `${n}`;
	if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
	return `${Number((n / 1_000_000).toFixed(1))}M`;
}

/** The unused part of a bar, in the theme's border color, or a quieter one where that's so light that the bar looks full. */
function track(theme: any, text: string): string {
	const { h, s, l } = colorToOkhsl(theme.colors.borderMuted);
	const quiet = okhslColor(h, s, theme.appearance === "light" ? Math.max(l, 0.84) : Math.min(l, 0.36));
	return `${foregroundAnsi(quiet, theme.getColorMode())}${text}\x1b[39m`;
}

export default function (pi: ExtensionAPI) {
	let redraw = () => {};
	const getUsage = trackCodexUsage(pi, () => redraw());
	pi.on("thinking_level_select", async () => redraw());
	pi.on("session_shutdown", async () => { redraw = () => {}; });

	pi.on("session_start", async (_event, ctx) => {
		if (!ctx.hasUI) return;
		ctx.ui.setFooter((tui, theme, footerData) => {
			redraw = () => tui.requestRender();
			const unsub = footerData.onBranchChange(() => tui.requestRender());

			return {
				dispose: unsub,
				invalidate() {},
				render(width: number): string[] {
					let cost = 0;
					for (const e of ctx.sessionManager.getBranch()) {
						if (e.type === "message" && e.message.role === "assistant" && e.message.provider !== "openai-codex") {
							cost += e.message.usage.cost.total;
						}
					}

					const contextUsage = ctx.getContextUsage();
					const used = contextUsage?.tokens ?? 0;
					const contextWindow = contextUsage?.contextWindow ?? ctx.model?.contextWindow ?? 0;
					// percent is null when the token count is unknown, e.g. right after compaction
					const pctUsed = Math.min(100, Math.max(0, contextUsage?.percent ?? (contextWindow > 0 ? (used / contextWindow) * 100 : 0)));
					const barColor = pctUsed >= 80 ? "error" : pctUsed >= 50 ? "warning" : "success";
					// The same line as pi-tasklist's progress, with at least one step once anything is used
					const bar = (size: number) => {
						const filled = Math.max(pctUsed > 0 ? 1 : 0, Math.round((pctUsed / 100) * size));
						return theme.fg(barColor, "━".repeat(filled)) + track(theme, "━".repeat(size - filled));
					};

					const branch = footerData.getGitBranch();
					const branchSeg = theme.fg("mdLink", branch ? `⎇ ${branch}` : "no git");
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
							has("bar") && (has("label") ? theme.fg("muted", "Context ") : "") + bar(barSize),
							has("tokens") && theme.fg("mdCode", `${fmtTokens(used)}/${fmtTokens(contextWindow)}`),
							theme.fg(barColor, has("tokens") ? `(${percent(pctUsed)})` : percent(pctUsed)),
						];
						// A limit that is nearly reached always stays
						const limits = (usage ?? []).filter((window, i) => window.used_percent >= 80 || has(i ? "weekly" : "usage"));
						const spent = codex
							? usage?.length
								? limits.map((window) => {
										const [used, reset] = formatWindow(window);
										return theme.fg(window.used_percent >= 95 ? "error" : window.used_percent >= 80 ? "warning" : "success", used) + (has("resets") ? theme.fg("muted", ` · ${reset}`) : "");
									})
								: [has("usage") && theme.fg("dim", "Codex usage unavailable")]
							: [!free && has("usage") && theme.fg("success", `$${cost.toFixed(3)}`)];
						const model = theme.fg("mdCode", `${has("provider") ? `${ctx.model?.provider ?? "?"}/` : ""}${ctx.model?.id ?? "none"}`) + (thinking && has("thinking") ? theme.fg("muted", ` · ${thinking}`) : "");
						return [model, has("branch") && branchSeg, context.filter(Boolean).join(" "), ...spent].filter(Boolean).join(sep);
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
