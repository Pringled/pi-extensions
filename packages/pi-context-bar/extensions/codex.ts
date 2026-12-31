import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const REFRESH_MS = 60_000;

type Window = { used_percent: number; limit_window_seconds: number; reset_at: number };

export const percent = (n: number) => (n > 0 && n < 1 ? "<1%" : `${n.toFixed(0)}%`);

/** How much of a limit is used, and when it resets. */
export function formatWindow(window: Window): [used: string, reset: string] {
	const hours = window.limit_window_seconds / 3600;
	const label = hours % 24 === 0 ? `${hours / 24}d` : `${hours}h`;
	const minutes = Math.max(0, Math.ceil((window.reset_at * 1000 - Date.now()) / 60_000));
	const days = Math.floor(minutes / 1440);
	const remaining = days ? `${days}d${Math.floor((minutes % 1440) / 60)}h` : `${Math.floor(minutes / 60)}h${minutes % 60}m`;
	return [`${label} ${percent(window.used_percent)}`, `reset ${remaining}`];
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
	if (!response.ok) {
		await response.body?.cancel().catch(() => {});
		throw new Error("Codex usage unavailable");
	}
	const data = await response.json() as { rate_limit?: { primary_window?: Window; secondary_window?: Window } };
	const windows = [data.rate_limit?.primary_window, data.rate_limit?.secondary_window].filter(
		(w): w is Window => !!w && Number.isFinite(w.used_percent) && Number.isFinite(w.limit_window_seconds) && w.limit_window_seconds > 0 && Number.isFinite(w.reset_at) && w.reset_at > 0,
	);
	if (!windows.length) throw new Error("No Codex usage windows");
	return windows.sort((a, b) => a.limit_window_seconds - b.limit_window_seconds);
}

export function trackCodexUsage(pi: ExtensionAPI, redraw: () => void) {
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
	pi.on("model_select", async (_event, ctx) => {
		generation++;
		usage = undefined;
		refresh(ctx, true);
		redraw();
	});
	pi.on("session_shutdown", async () => {
		active = false;
		generation++;
		if (timer) clearInterval(timer);
	});
	pi.on("session_start", async (_event, ctx) => {
		if (timer) clearInterval(timer);
		active = false;
		generation++;
		usage = undefined;
		if (!ctx.hasUI) return;
		active = true;
		refresh(ctx, true);
		timer = setInterval(() => { refresh(ctx); redraw(); }, REFRESH_MS);
		timer.unref?.();
	});
	return () => usage;
}
