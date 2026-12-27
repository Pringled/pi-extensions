import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { normalizeContext } from "@earendil-works/pi-ai";
import { convertToLlm, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

// Pi puts a line at the bottom of the stack above the input each time it's set, so setting one sets the lines that
// belong below it again. The same order in every pi-extensions extension that shows a line, so each still works alone
const WIDGET_ORDER = ["pi-polish-turn", "heads-up", "recap", "feedback", "subagents", "background-jobs", "goal", "tasklist"];
type Widget = (tui: any, theme: any) => any;
function setWidgetInOrder(ui: { setWidget(key: string, content: any): void }, key: string, widget: Widget | undefined) {
	// Kept on Pi's ui object, which /reload and session switches replace, so lines from before them aren't set again
	const shown: Map<string, Widget> = ((ui as any)[Symbol.for("pi-extensions.widgets")] ??= new Map());
	if (widget) shown.set(key, widget);
	else shown.delete(key);
	ui.setWidget(key, widget);
	for (const below of WIDGET_ORDER.slice(WIDGET_ORDER.indexOf(key) + 1)) if (shown.has(below)) ui.setWidget(below, shown.get(below));
}

const PROMPT = `[Heads-up mode] Look back at the last task in this conversation. Is there one thing the user should know because it changes what they should do next, and that they could easily have missed? For example a claim in the last reply that wasn't actually checked, a result that looks wrong, a tradeoff made without saying so, or a change beyond what they asked for. Don't flag general caveats or uncertainty that comes with the work, such as small samples, single runs or untested edge cases, unless it makes a stated conclusion unreliable. Leave out anything the last reply already says clearly, and anything minor. Most tasks need no heads-up. If there is such a thing, describe it in one or two plain sentences, at most 40 words, without markdown, in the user's language. Otherwise reply with exactly: NONE`;
// A quick question doesn't need a second look, only real work does
const MIN_TOOL_CALLS = 3;
const LABEL = "✦ heads-up: ";

export default function (pi: ExtensionAPI) {
	let pending: AbortController | undefined;
	let lastRequest: AgentMessage[] = [];

	// The label in the warning color, and the note in a softer color than pi's reply, wrapped to line up after the label.
	// A blank line below keeps it apart from other widgets or the input
	const show = (ctx: ExtensionContext, note: string | undefined) =>
		setWidgetInOrder(
			ctx.ui,
			"heads-up",
			note
				? (_tui, theme) => ({
						invalidate() {},
						render(width: number) {
							const label = "  Heads-up  ";
							const indent = visibleWidth(label);
							return [
								...wrapTextWithAnsi(note, Math.max(10, width - indent - 1)).map(
									(line, i) => (i === 0 ? theme.fg("warning", label) : " ".repeat(indent)) + theme.fg("muted", line),
								),
								"",
							];
						},
					})
				: undefined,
		);

	// A new run or a jump in the session tree makes the note out of date
	const reset = async (_event: unknown, ctx: ExtensionContext) => {
		pending?.abort();
		if (ctx.mode === "tui") show(ctx, undefined);
	};
	pi.on("agent_start", reset);
	pi.on("session_tree", reset);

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
				const note = answer.content
					.map((part) => (part.type === "text" ? part.text : ""))
					.join("")
					.replace(/`/g, "")
					.replace(/\s+/g, " ")
					.trim();
				if (!note || /^none\.?$/i.test(note)) return;
				if (send) pi.sendUserMessage(LABEL + note);
				else show(ctx, note);
			} catch {
				// The note is optional, so failures stay quiet
			}
		})();
	});
}
