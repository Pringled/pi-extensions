import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { normalizeContext } from "@earendil-works/pi-ai";
import { convertToLlm, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

const PROMPT = `[Recap mode] The user stepped away from this session and is coming back to it. In one or two plain sentences, at most 40 words, recap where things stand: what was being worked on, what got done and what is next or waiting on them. Plain text without markdown, no preamble, in the user's language.`;
// Within the prompt cache's 5 minutes, so the recap reuses it
const DELAY_MS = 3 * 60_000;
const MIN_TURNS = 3;

export default function (pi: ExtensionAPI) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let pending: AbortController | undefined;
	let lastRequest: AgentMessage[] | undefined;
	let lastReply: AgentMessage | undefined;

	// Part of the conversation, so it scrolls along with it. The model doesn't see it
	pi.registerEntryRenderer<string>("recap", (entry, _options, theme) => ({
		invalidate() {},
		render(width: number) {
			const label = "  Recap  ";
			const text = stripTerminalSequences(entry.data ?? "").replace(/[\x00-\x1f\x7f]/g, " ");
			if (width < label.length + 10) return [truncateToWidth(theme.fg("toolTitle", label), width), ...wrapTextWithAnsi(text, Math.max(1, width)).map((line) => theme.fg("muted", line))];
			return wrapTextWithAnsi(text, width - label.length - 1).map(
				(line, i) => (i === 0 ? theme.fg("toolTitle", label) : " ".repeat(label.length)) + theme.fg("muted", line),
			);
		},
	}));

	const cancel = () => {
		clearTimeout(timer);
		pending?.abort();
	};

	// Asks the session's model, with the conversation as pi last sent it, so the request reuses pi's prompt cache
	async function recap(ctx: ExtensionContext): Promise<string | undefined> {
		pending?.abort();
		pending = undefined;
		if (!ctx.model) return;
		const controller = new AbortController();
		pending = controller;
		const level = pi.getThinkingLevel();
		const ask: AgentMessage = { role: "user", content: [{ type: "text", text: PROMPT }], timestamp: Date.now() };
		const messages = lastRequest && lastReply ? [...lastRequest, lastReply, ask] : [...ctx.sessionManager.buildSessionProjection().messages, ask];
		try {
			const answer = await ctx.modelRegistry
				.streamSimple(ctx.model, normalizeContext({ messages: convertToLlm(messages) }), {
					// The same thinking level as the session, because changing it would miss the prompt cache
					reasoning: ctx.model.reasoning && level !== "off" ? level : undefined,
					maxTokens: 2000,
					sessionId: ctx.sessionManager.getSessionId(),
					signal: controller.signal,
				})
				.result();
			if (controller.signal.aborted || answer.stopReason !== "stop") return;
			const text = stripTerminalSequences(answer.content.map((part) => (part.type === "text" ? part.text : "")).join(""));
			return text.replace(/`/g, "").replace(/[\s\x00-\x1f\x7f]+/g, " ").trim() || undefined;
		} catch {
			return;
		}
	}

	// A new run or a jump in the session tree makes the recap out of date
	const reset = async () => {
		cancel();
		lastRequest = undefined;
		lastReply = undefined;
	};
	pi.on("agent_start", reset);
	pi.on("session_tree", reset);
	pi.on("session_start", reset);

	// The messages pi last sent, so the recap starts with the same prefix and reuses its prompt cache
	pi.on("context_with_system", async (event) => {
		lastRequest = event.messages;
	});

	pi.on("agent_end", async (event, ctx) => {
		const reply = event.messages.at(-1);
		if (ctx.mode !== "tui" || reply?.role !== "assistant" || reply.stopReason !== "stop") return;
		lastReply = reply;
		const turns = ctx.sessionManager.getBranch().filter((e) => e.type === "message" && e.message.role === "user").length;
		if (turns < MIN_TURNS) return;
		timer = setTimeout(async () => {
			const text = await recap(ctx);
			if (text) pi.appendEntry("recap", text);
		}, DELAY_MS);
	});

	pi.on("session_shutdown", async () => cancel());

	pi.registerCommand("recap", {
		description: "Recap where this session stands",
		handler: async (_args, ctx) => {
			await ctx.waitForIdle();
			ctx.ui.setStatus("recap", "Writing a recap…");
			clearTimeout(timer);
			const request = recap(ctx);
			const controller = pending;
			const text = await request;
			if (controller === pending) ctx.ui.setStatus("recap", undefined);
			if (text) pi.appendEntry("recap", text);
			else if (!controller?.signal.aborted) ctx.ui.notify("Couldn't write a recap", "warning");
		},
	});
}
