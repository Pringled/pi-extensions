import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { normalizeContext } from "@earendil-works/pi-ai";
import { convertToLlm, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

const PROMPT = `[Heads-up mode] Look back at the last task in this conversation. Is there one thing the user should know because it changes what they should do next, and that they could easily have missed? For example a claim in the last reply that wasn't actually checked, a result that looks wrong, a tradeoff made without saying so, or a change beyond what they asked for. Don't flag general caveats or uncertainty that comes with the work, such as small samples, single runs or untested edge cases, unless it makes a stated conclusion unreliable. Leave out anything the last reply already says clearly, and anything minor. Most tasks need no heads-up. If there is such a thing, describe it in one or two plain sentences, at most 40 words, without markdown, in the user's language. Otherwise reply with exactly: NONE`;
// A quick question doesn't need a second look, only real work does
const MIN_TOOL_CALLS = 3;
const LABEL = "✦ heads-up: ";

export default function (pi: ExtensionAPI) {
	let pending: AbortController | undefined;
	let lastRequest: AgentMessage[] = [];

	// Part of the conversation, so it scrolls along with it. The model doesn't see it
	pi.registerEntryRenderer<string>("heads-up", (entry, _options, theme) => ({
		invalidate() {},
		render(width: number) {
			const label = "  Heads-up    ";
			const text = stripTerminalSequences(entry.data ?? "").replace(/[\x00-\x1f\x7f]/g, " ");
			if (width < label.length + 10) return [truncateToWidth(theme.fg("warning", label), width), ...wrapTextWithAnsi(text, Math.max(1, width)).map((line) => theme.fg("muted", line))];
			return wrapTextWithAnsi(text, width - label.length - 1).map(
				(line, i) => (i === 0 ? theme.fg("warning", label) : " ".repeat(label.length)) + theme.fg("muted", line),
			);
		},
	}));

	// A new run or a jump in the session tree makes the note out of date
	const reset = async () => pending?.abort();
	pi.on("agent_start", reset);
	pi.on("session_tree", reset);
	pi.on("session_start", async () => {
		await reset();
		lastRequest = [];
	});
	pi.on("session_shutdown", reset);

	// The messages pi last sent, so the second look starts with the same prefix and reuses its prompt cache
	pi.on("context_with_system", async (event) => {
		lastRequest = event.messages;
	});

	pi.on("agent_end", async (event, ctx) => {
		const reply = event.messages.at(-1);
		if (ctx.mode !== "tui" || !ctx.model || reply?.role !== "assistant" || reply.stopReason !== "stop") return;
		if (ctx.hasPendingMessages() || event.messages.filter((m) => m.role === "toolResult").length < MIN_TOOL_CALLS) return;
		// With "headsUp": { "send": true } in pi's settings.json, the note goes to Pi instead, once: its answer to a note gets no second look
		const send = (pi.getSettings() as { headsUp?: { send?: unknown } }).headsUp?.send === true;
		const first = event.messages.find((m) => m.role === "user");
		if (send && JSON.stringify(first?.content ?? "").includes(LABEL)) return;
		// While pi-goal-loop has a goal, its check after each run takes the place of the second look
		if ((globalThis as any)[Symbol.for("pi-goal-loop.active")]?.()) return;

		const controller = new AbortController();
		pending = controller;
		const level = pi.getThinkingLevel();
		const model = ctx.model;
		const ask: AgentMessage = { role: "user", content: [{ type: "text", text: PROMPT }], timestamp: Date.now() };
		// Not awaited: pi keeps its working line up until every agent_end handler returns
		void (async () => {
			try {
				// The conversation exactly as pi sends it, at the same thinking level, so the request reuses pi's prompt cache
				const answer = await ctx.modelRegistry
					.streamSimple(model, normalizeContext({ messages: convertToLlm([...lastRequest, reply, ask]) }), {
						reasoning: model.reasoning && level !== "off" ? level : undefined,
						maxTokens: 2000,
						sessionId: ctx.sessionManager.getSessionId(),
						signal: controller.signal,
					})
					.result();
				if (controller.signal.aborted || answer.stopReason !== "stop") return;
				const note = stripTerminalSequences(answer.content.map((part) => (part.type === "text" ? part.text : "")).join(""))
					.replace(/`/g, "")
					.replace(/[\s\x00-\x1f\x7f]+/g, " ")
					.trim();
				if (!note || /^none\.?$/i.test(note)) return;
				if (send) pi.sendUserMessage(LABEL + note);
				else pi.appendEntry("heads-up", note);
			} catch {
				// The note is optional, so failures stay quiet
			}
		})();
	});
}
