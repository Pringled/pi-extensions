import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { backgroundAnsi, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { formatWindow, percent, trackCodexUsage } from "./codex.ts";

const BAR_WIDTH = 16;
const MIN_BAR_WIDTH = 5;
// What goes first when the window is too narrow for everything. The model and the context percentage always stay
const DROPS = ["provider", "label", "resets", "weekly", "tokens", "bar", "usage", "thinking", "branch"] as const;

function fmtTokens(n: number): string {
	if (n < 1000) return `${n}`;
	if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
	return `${Number((n / 1_000_000).toFixed(1))}M`;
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
					// A smooth meter: eighths of a block on a quiet track, with at least one eighth once anything is used
					const track = backgroundAnsi((theme as any).colors.borderMuted, theme.getColorMode());
					const bar = (size: number) => {
						const eighths = Math.max(pctUsed > 0 ? 1 : 0, Math.round((pctUsed / 100) * size * 8));
						const filled = "█".repeat(eighths >> 3) + ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉"][eighths & 7];
						return `${track}${theme.fg(barColor, filled)}${" ".repeat(size - Math.ceil(eighths / 8))}\x1b[49m`;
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
								? limits.map((window) => theme.fg(window.used_percent >= 95 ? "error" : window.used_percent >= 80 ? "warning" : "success", formatWindow(window, has("resets"))))
								: [has("usage") && theme.fg("dim", "Codex usage unavailable")]
							: [!free && has("usage") && theme.fg("success", `$${cost.toFixed(3)}`)];
						const model = theme.fg("accent", `${has("provider") ? `${ctx.model?.provider ?? "?"}/` : ""}${ctx.model?.id ?? "none"}`) + (thinking && has("thinking") ? theme.fg("muted", ` · ${thinking}`) : "");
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
