import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { formatWindow, windowName, trackCodexUsage } from "./codex.ts";

const BAR_WIDTH = 20;
const MIN_BAR_WIDTH = 5;

function fmtTokens(n: number): string {
	if (n < 1000) return `${n}`;
	if (n < 1_000_000) return `${(n / 1000).toFixed(1)}k`;
	return `${(n / 1_000_000).toFixed(1)}M`;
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
					const bar = (size: number) => {
						const filled = Math.round((pctUsed / 100) * size);
						return theme.fg(barColor, "█".repeat(filled)) + theme.fg("dim", "░".repeat(size - filled));
					};

					const branch = footerData.getGitBranch();
					const branchSeg = theme.fg("mdLink", branch ? `⎇ ${branch}` : "no git");
					// The thinking level only means something for models that can think
					const thinking = ctx.model?.reasoning ? theme.fg("muted", ` · ${pi.getThinkingLevel()}`) : "";
					const modelSeg = theme.fg("accent", `${ctx.model?.provider ?? "?"}/${ctx.model?.id ?? "none"}`) + thinking;
					const contextSeg = (barSize: number) =>
						theme.fg("muted", "Context: [") +
						bar(barSize) +
						theme.fg("muted", "] ") +
						theme.fg("mdCode", `${fmtTokens(used)}/${fmtTokens(contextWindow)}`) +
						theme.fg(barColor, ` (${pctUsed.toFixed(0)}%)`);
					const codex = ctx.model?.provider === "openai-codex";
					const usage = getUsage();
					const free = !ctx.model?.cost?.input && !ctx.model?.cost?.output;
					const costSeg = codex ? theme.fg("success", usage?.length ? formatWindow(usage[0]) : "Codex usage unavailable")
						: free ? undefined : theme.fg("success", `$${cost.toFixed(3)}`);

					// Other extensions' statuses (setStatus) go last, sorted by key and on one line, like in Pi's own footer
					const statuses = [...footerData.getExtensionStatuses()]
						.sort(([a], [b]) => a.localeCompare(b))
						.map(([, text]) => text.replace(/\s+/g, " ").trim())
						.filter(Boolean);

					// With one of pi-polish's looks: short and in one color, until something needs attention
					if ((globalThis as any)[Symbol.for("pi-polish.look")]) {
						const level = (percent: number, text: string) => theme.fg(percent >= 95 ? "error" : percent >= 80 ? "warning" : "dim", text);
						const dot = theme.fg("dim", " · ");
						const limits = (codex && usage ? usage : []).map((w) => level(w.used_percent, `${w.used_percent.toFixed(0)}% of ${windowName(w)}`));
						const right = [level(pctUsed, `${pctUsed.toFixed(0)}% context`), ...(codex ? limits : free ? [] : [theme.fg("dim", `$${cost.toFixed(2)}`)])];
						let left = `  ${theme.fg("dim", [`${ctx.model?.name ?? "no model"}${ctx.model?.reasoning ? ` ${pi.getThinkingLevel()}` : ""}`, branch].filter(Boolean).join(" · "))}`;
						while (right.length > 1 && visibleWidth(left + right.join(dot)) + 2 > width) right.pop();
						const end = right.join(dot);
						for (const status of statuses) if (visibleWidth(left + dot + status + end) + 2 <= width) left += dot + status;
						const start = truncateToWidth(left, Math.max(0, width - visibleWidth(end) - 2));
						return [truncateToWidth(start + " ".repeat(Math.max(1, width - visibleWidth(start) - visibleWidth(end))) + end, width)];
					}

					const sep = theme.fg("dim", " │ ");
					const line = (barSize: number) => [modelSeg, branchSeg, contextSeg(barSize), costSeg].filter(Boolean).join(sep);

					// Shrink the bar before cutting anything off, so the cost stays visible in narrow windows
					const overflow = visibleWidth(line(BAR_WIDTH)) - width;
					const barSize = Math.max(MIN_BAR_WIDTH, BAR_WIDTH - Math.max(0, overflow));
					// Statuses only show when they fit whole
					let out = line(barSize);
					if (codex && usage && usage.length > 1) {
						const weekly = theme.fg("success", formatWindow(usage[1]));
						if (visibleWidth(out + sep + weekly) <= width) out += sep + weekly;
					}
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
