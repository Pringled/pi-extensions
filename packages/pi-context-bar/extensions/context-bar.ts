import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

const BAR_WIDTH = 20;
const MIN_BAR_WIDTH = 5;
const REFRESH_MS = 60_000;

type Window = { used_percent: number; limit_window_seconds: number; reset_at: number };

function formatWindow(window: Window): string {
	const hours = window.limit_window_seconds / 3600;
	const label = hours % 24 === 0 ? `${hours / 24}d` : `${hours}h`;
	const minutes = Math.max(0, Math.ceil((window.reset_at * 1000 - Date.now()) / 60_000));
	const days = Math.floor(minutes / 1440);
	const remaining = days ? `${days}d ${Math.floor((minutes % 1440) / 60)}h` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
	return `${label}: ${window.used_percent.toFixed(1)}% · reset ${remaining}`;
}

async function codexUsage(ctx: ExtensionContext): Promise<Window[]> {
	const model = ctx.model;
	if (!model) throw new Error("No model");
	const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
	if (!auth.ok || !auth.apiKey) throw new Error("No Codex credentials");
	const payload = JSON.parse(Buffer.from(auth.apiKey.split(".")[1], "base64url").toString());
	const account = payload["https://api.openai.com/auth"]?.chatgpt_account_id;
	if (typeof account !== "string") throw new Error("No Codex account");
	const response = await fetch("https://chatgpt.com/backend-api/wham/usage", {
		headers: { Authorization: `Bearer ${auth.apiKey}`, "ChatGPT-Account-Id": account },
		signal: AbortSignal.timeout(10_000),
	});
	if (!response.ok) throw new Error("Codex usage unavailable");
	const data = await response.json() as { rate_limit?: { primary_window?: Window; secondary_window?: Window } };
	const windows = [data.rate_limit?.primary_window, data.rate_limit?.secondary_window].filter(
		(w): w is Window => !!w && Number.isFinite(w.used_percent) && Number.isFinite(w.limit_window_seconds) && w.limit_window_seconds > 0 && Number.isFinite(w.reset_at) && w.reset_at > 0,
	);
	if (!windows.length) throw new Error("No Codex usage windows");
	return windows.sort((a, b) => a.limit_window_seconds - b.limit_window_seconds);
}

function fmtTokens(n: number): string {
	if (n < 1000) return `${n}`;
	if (n < 1_000_000) return `${(n / 1000).toFixed(1)}k`;
	return `${(n / 1_000_000).toFixed(1)}M`;
}

export default function (pi: ExtensionAPI) {
	let redraw = () => {};
	let usage: Window[] | undefined;
	let active = false;
	let generation = 0;
	let lastFetch = 0;
	let timer: ReturnType<typeof setInterval> | undefined;
	const refresh = (ctx: ExtensionContext, force = false) => {
		if (!active || ctx.model?.provider !== "openai-codex" || (!force && Date.now() - lastFetch < REFRESH_MS)) return;
		lastFetch = Date.now();
		const request = ++generation;
		void codexUsage(ctx).then((windows) => {
			if (active && generation === request) usage = windows;
		}).catch(() => {
			if (active && generation === request) usage = undefined;
		}).finally(() => {
			if (active && generation === request) redraw();
		});
	};
	pi.on("thinking_level_select", async () => redraw());
	pi.on("model_select", async (_event, ctx) => {
		generation++;
		usage = undefined;
		refresh(ctx, true);
		redraw();
	});
	pi.on("agent_end", async (_event, ctx) => refresh(ctx));
	pi.on("session_shutdown", async () => {
		active = false;
		generation++;
		if (timer) clearInterval(timer);
		redraw = () => {};
	});

	pi.on("session_start", async (_event, ctx) => {
		if (!ctx.hasUI) return;
		active = true;
		refresh(ctx, true);
		timer = setInterval(() => { refresh(ctx); redraw(); }, REFRESH_MS);
		timer.unref?.();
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
					const free = !ctx.model?.cost?.input && !ctx.model?.cost?.output;
					const costSeg = codex ? theme.fg("success", usage?.length ? formatWindow(usage[0]) : "Codex usage unavailable")
						: free ? undefined : theme.fg("success", `$${cost.toFixed(3)}`);

					// Other extensions' statuses (setStatus) go last, sorted by key and on one line, like in Pi's own footer
					const statuses = [...footerData.getExtensionStatuses()]
						.sort(([a], [b]) => a.localeCompare(b))
						.map(([, text]) => text.replace(/\s+/g, " ").trim())
						.filter(Boolean);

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
