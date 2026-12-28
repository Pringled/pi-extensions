import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { type Message, normalizeContext } from "@earendil-works/pi-ai";
import { compact, convertToLlm, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { loadShimmer } from "./shimmer.ts";

// Sections Pi's own summary tends to leave out
const INSTRUCTIONS = `Also include these sections:
## Tried and Failed
Every approach, command or fix that was tried and didn't work, with why it failed and the exact error message.
Leave out one-off slips such as typos or lint errors once they're fixed.
## Decisions and Reasons
Each decision, the reason for it, and the alternatives that were rejected.
## User Instructions
The user's instructions, preferences and corrections, close to their own words.
## Findings
What reading files, running commands and measuring found that the goal still needs, such as values, results and
answers, since the tool output itself won't be kept.
## Current State
What was being done at the end, what is verified, and the exact next step.
Keep exact names, paths, numbers, commands and error messages. Leave out a section that would be empty.
List finished work as one short line per item.`;

// Pi's own summary format, asked at the end of the conversation instead of over a copy of it as text
const SECTIONS = `Use these sections:
## Goal
## Constraints & Preferences
## Progress
### Done
### In Progress
### Blocked
## Key Decisions
## Next Steps
## Critical Context
${INSTRUCTIONS}`;
const CHUNK = 400; // characters per searchable piece, plus 200 of overlap
const HITS = 20;
const RECALL_NOTE = "For exact values, output or wording this summary leaves out, search the earlier conversation with the recall tool.";
const STOP = "[Compaction] Stop the task and don't call any tools. This request is not part of the conversation, so leave it out of the summary.";
const ASK_ALL = `${STOP} The conversation above is about to be replaced by a summary that another model will use to continue
the work, followed by the most recent messages as they are. Write that summary now, covering the whole conversation,
including any earlier summary it starts with. ${SECTIONS}`;
// When the earlier summary has grown past its share it's written again from scratch, which drops what the current work
// doesn't touch, so the instructions it recorded are listed for the new summary to carry over
const ASK_REWRITE = (rules: string) => `${STOP} The conversation above is about to be replaced by a summary that another
model will use to continue the work, followed by the most recent messages as they are. Write that summary now, covering the
whole conversation, including the earlier summary it starts with. The earlier summary recorded these user instructions,
preferences and constraints; copy every one that may still apply, also from earlier tasks, into User Instructions:
${rules}
${SECTIONS}`;
const ASK_NEW = `${STOP} The conversation above is about to be replaced by the earlier summary it starts with, kept as it is,
then your summary of what happened after it, then the most recent messages as they are. Another model will use them to
continue the work. Write your summary now, covering only what happened after the earlier summary, without repeating it,
except: list again every user instruction, preference and constraint from the earlier summary that still applies, since
the next model will go by your summary first. Cover that part in full detail, as if it were the whole conversation: keep
every value, result and instruction from it that the work may need again. ${SECTIONS}`;

// The earlier summary is kept word for word, so nothing in it gets lost, until it takes up this share of the context
// window. Then the whole conversation is summarized again, so it can't keep growing
const KEEP_SHARE = 0.05;

export default function (pi: ExtensionAPI) {
	// The messages Pi last sent and those added since, so the summary request starts with the same prefix and reads it
	// from the prompt cache instead of processing the whole conversation again. They're out of date once there's a context
	// edit after `edit`, the latest one they have, since what it took out must not be sent again
	let sent: { model: string; messages: AgentMessage[]; edit?: string } | undefined;
	// A summary written in the background once the context nears the threshold, so the compaction needn't wait for one.
	// It covers the conversation up to `upTo`, and what came after is kept as it is
	let early: { model: string; upTo: AgentMessage; controller: AbortController; reply: Promise<Reply | undefined> } | undefined;

	const modelKey = (ctx: any) => `${ctx.model?.provider}/${ctx.model?.id}`;
	const lastEdit = (ctx: any): string | undefined => (ctx.sessionManager.getBranch() as any[]).filter((e) => e.type === "context_edit").at(-1)?.id;
	const reset = async () => {
		sent = undefined;
		early?.controller.abort();
		early = undefined;
	};
	pi.on("session_start", reset);
	pi.on("session_tree", reset);
	pi.on("session_compact", reset);

	pi.on("context_with_system", async (event, ctx) => {
		sent = ctx.model ? { model: modelKey(ctx), messages: [...event.messages], edit: lastEdit(ctx) } : undefined;
	});
	pi.on("message_end", async (event) => {
		sent?.messages.push(event.message);
	});

	// The text of an entry, as the model saw it, so nothing for a command run with !!, which Pi keeps from the model
	const entryText = (e: any) => {
		const m = e.type === "message" ? e.message : e.type === "custom_message" ? e : undefined;
		if (!m) return "";
		if (m.role === "bashExecution") return m.excludeFromContext ? "" : `$ ${m.command}\n${m.output ?? ""}`;
		const c = m.content;
		const text = typeof c === "string" ? c : (c ?? []).map((p: any) => (p.type === "text" ? p.text : p.type === "toolCall" ? `${p.name} ${JSON.stringify(p.arguments)}` : "")).join("\n");
		return `[${m.role === "toolResult" ? `${m.toolName} result` : m.role ?? m.customType}] ${text}`;
	};
	// Loaded on first use, and each entry's pieces encoded once, since only a context edit changes what an entry says
	let shimmer: ReturnType<typeof loadShimmer> | undefined;
	const encoded = new Map<string, { i: number; when: string; text: string; doc: ReturnType<ReturnType<typeof loadShimmer>["document"]> }[]>();
	// Another session's pieces are never needed again
	pi.on("session_start", async () => encoded.clear());
	pi.registerTool({
		name: "recall",
		label: "Recall",
		description:
			"Search the earlier part of this session that was replaced by a summary, for exact values the summary left out: paths, IDs, commands, numbers, error messages, what the user said. Hits come best match first, each with when it was said. If none answers the question, search again with other words, or say you couldn't find it rather than guessing.",
		promptSnippet: "Search the part of the session that was summarized away",
		parameters: Type.Object({ query: Type.String({ description: "A few distinctive words or exact strings, such as 'deploy timeout' or 'ISSUE-'" }) }),
		async execute(_id, params: any, _signal, _onUpdate, ctx) {
			const branch: any[] = ctx.sessionManager.getBranch();
			const kept = branch.filter((e) => e.type === "compaction").at(-1)?.firstKeptEntryId;
			const end = kept ? branch.findIndex((e) => e.id === kept) : -1;
			// Overlapping pieces of each entry, so the hit shows the part that matched
			shimmer ??= loadShimmer(new URL("../shimmer/", import.meta.url));
			// The latest context edit of each entry, so a hit has what Pi sends for it instead of what an extension took out
			const edits = new Map(branch.filter((e) => e.type === "context_edit").map((e) => [e.targetId, e]));
			const chunks = branch.slice(0, Math.max(end, 0)).flatMap((e, i) => {
				const edit = edits.get(e.id);
				const key = edit?.id ?? e.id;
				let pieces = encoded.get(key);
				if (!pieces) {
					const left = edit?.replacement;
					const text = left === null ? "" : entryText(e.type === "message" ? { ...e, message: { ...e.message, ...left } } : { ...e, ...left });
					pieces = [];
					for (let at = 0; at < text.length; at += CHUNK) {
						const piece = (at ? "…" : "") + text.slice(at, at + CHUNK + 200);
						pieces.push({ i, when: String(e.timestamp ?? "").slice(0, 16).replace("T", " "), text: piece, doc: shimmer!.document(piece) });
					}
					encoded.set(key, pieces);
				}
				return pieces;
			});
			const query = shimmer.query(String(params.query));
			const scores = shimmer.scores(query, chunks.map((c) => c.doc));
			const out = chunks
				.map((c, k) => ({ ...c, score: scores[k] }))
				.filter((c) => c.score > 0)
				.sort((x, y) => y.score - x.score)
				.slice(0, HITS)
				.map((c) => `#${c.i}, ${c.when}: ${c.text}`);
			const text = end < 0 ? "Nothing has been summarized away yet." : out.join("\n\n---\n\n") || "No matches.";
			return { content: [{ type: "text", text }], details: undefined };
		},
	});

	type Reply = { text: string; usage: any };
	// The earlier summary, if it's small enough to keep as it is, without its file lists and recall note, which are written
	// again at the end
	function earlierSummary(ctx: any): string | undefined {
		const earlier = (ctx.sessionManager.getBranch() as any[]).filter((e) => e.type === "compaction").at(-1)?.summary;
		return earlier?.replace(/\s*<(read|modified)-files>[\s\S]*?<\/\1-files>/g, "").replace(RECALL_NOTE, "").trim() || undefined;
	}
	const fits = (ctx: any, summary?: string) => !!summary && summary.length / 4 < ctx.model.contextWindow * KEEP_SHARE;

	// What the earlier summary said was in progress and next is out of date once a newer part follows it, and the next model
	// would otherwise go back to work that's already done
	const STALE = /^#{2,3} (Next Steps|Current State|In Progress)\b/;
	const since = (kept: string, text: string) => {
		const settled = kept.split(/^(?=#{2,3} )/m).filter((section) => !STALE.test(section)).join("").trim();
		return `${settled}\n\n---\n\n**Since the summary above:**\n\n${text}`;
	};

	// The lines under the instruction and constraint headings of every part of a summary, each once
	const rules = (summary: string) => {
		const lines = new Set<string>();
		for (const section of summary.split(/^(?=#{2,3} )/m))
			if (/^#{2,3} (User Instructions|Constraints)/.test(section)) for (const line of section.split("\n").slice(1)) if (line.trim()) lines.add(line.trim());
		return [...lines].join("\n");
	};

	// With the images.blockImages setting on, Pi puts this text in place of the images in its requests, so doing the same
	// sends none and still reads the conversation from the prompt cache
	const NO_IMAGE = "Image reading is disabled.";
	const blockImages = (messages: Message[]) => {
		if (!pi.getSettings().images?.blockImages) return messages;
		return messages.map((m) => {
			if ((m.role !== "user" && m.role !== "toolResult") || typeof m.content === "string" || !m.content.some((part) => part.type === "image")) return m;
			const content = m.content.map((part) => (part.type === "image" ? { type: "text" as const, text: NO_IMAGE } : part));
			const repeats = (i: number) => [content[i], content[i - 1]].every((part) => part?.type === "text" && part.text === NO_IMAGE);
			return { ...m, content: content.filter((_, i) => !repeats(i)) };
		});
	};

	async function summarize(ctx: any, messages: AgentMessage[], instructions: string, signal?: AbortSignal): Promise<Reply | undefined> {
		const earlier = earlierSummary(ctx);
		const kept = fits(ctx, earlier) ? earlier : undefined;
		const ask: AgentMessage = { role: "user", content: [{ type: "text", text: `${kept ? ASK_NEW : earlier ? ASK_REWRITE(rules(earlier)) : ASK_ALL}\n${instructions}` }], timestamp: Date.now() };
		const level = pi.getThinkingLevel();
		const reply = await ctx.modelRegistry
			.streamSimple(ctx.model, normalizeContext({ messages: blockImages(convertToLlm([...messages, ask])) }), {
				// The session's thinking level, because changing it would miss the prompt cache
				reasoning: ctx.model.reasoning && level !== "off" ? level : undefined,
				sessionId: ctx.sessionManager.getSessionId(),
				signal,
			})
			.result();
		if (reply.stopReason !== "stop" || reply.content.some((part: any) => part.type === "toolCall")) return;
		const text = reply.content.map((part: any) => (part.type === "text" ? part.text : "")).join("").trim();
		if (!text) return;
		return { text: kept ? since(kept, text) : text, usage: reply.usage };
	}

	function compaction(reply: Reply, firstKeptEntryId: string, preparation: any) {
		const { read, edited, written } = preparation.fileOps;
		const modifiedFiles = [...new Set<string>([...edited, ...written])].sort();
		const readFiles = [...read].filter((f: string) => !modifiedFiles.includes(f)).sort();
		const files = [
			readFiles.length ? `<read-files>\n${readFiles.join("\n")}\n</read-files>` : "",
			modifiedFiles.length ? `<modified-files>\n${modifiedFiles.join("\n")}\n</modified-files>` : "",
		].filter(Boolean);
		return {
			summary: `${files.length ? `${reply.text}\n\n${files.join("\n\n")}` : reply.text}\n\n${RECALL_NOTE}`,
			firstKeptEntryId,
			tokensBefore: preparation.tokensBefore,
			usage: reply.usage,
			details: { readFiles, modifiedFiles },
		};
	}

	// A turn ends with every tool call answered, so the conversation so far is a place Pi can cut
	const summarizeEarly = async (ctx: any) => {
		const settings = pi.getSettings().compaction;
		if (early || !sent || sent.edit !== lastEdit(ctx) || !ctx.model || settings?.enabled === false) return;
		// Started as far before Pi's threshold as Pi keeps recent messages, so the compaction keeps about as much as Pi's own.
		// Pi's estimate counts the tool results this turn added, as its own check does, so a big one starts it a turn sooner
		const tokens = ctx.getContextUsage()?.tokens;
		const threshold = ctx.model.contextWindow - (settings?.reserveTokens ?? 16_384);
		if (!tokens || tokens < threshold - (settings?.keepRecentTokens ?? 20_000)) return;
		const controller = new AbortController();
		const messages = [...sent.messages];
		const reply = summarize(ctx, messages, "", controller.signal).catch(() => undefined);
		const started = { model: modelKey(ctx), upTo: messages[messages.length - 1], controller, reply };
		early = started;
		// One that fails leaves room to try again at the next turn
		reply.then((r) => {
			if (!r && early === started) early = undefined;
		});
	};
	// Pi applies the context edits of a turn after every turn_end handler has run, so it waits for what comes next: another
	// turn or the end of the run
	pi.on("turn_start", async (event, ctx) => {
		if (event.turnIndex > 0) await summarizeEarly(ctx);
	});
	pi.on("agent_end", async (_event, ctx) => summarizeEarly(ctx));

	// The summary written early, if it's still for this model, and the first message after the part it covers
	async function fromEarly(event: any, ctx: any) {
		// After an overflow what came after it may not fit either, so only Pi's own way of summarizing works
		if (!early || event.customInstructions || event.reason === "overflow" || early.model !== modelKey(ctx)) return;
		const { upTo, controller } = early;
		const branch: any[] = ctx.sessionManager.getBranch();
		const at = branch.findIndex((e) => e.type === "message" && e.message.role === upTo.role && e.message.timestamp === upTo.timestamp);
		if (at < 0) return;
		// It still has what a later context edit took out of the part it covers
		const covered = new Set(branch.slice(0, at + 1).map((e) => e.id));
		if (branch.slice(at + 1).some((e) => e.type === "context_edit" && covered.has(e.targetId))) return;
		const after = branch.slice(at + 1).filter((e) => e.type === "message" || e.type === "custom_message");
		// With nothing after it, it covers all of the conversation, as a summary written now would, so Pi's own cut applies
		const kept = after.length ? after.find((e) => e.type === "custom_message" || e.message.role !== "toolResult")?.id : event.preparation.firstKeptEntryId;
		if (!kept) return;
		// Cancelling the compaction cancels the summary it's waiting for
		event.signal?.addEventListener("abort", () => controller.abort(), { once: true });
		const reply = await early.reply;
		if (reply) return compaction(reply, kept, event.preparation);
	}

	async function fromCache(event: any, ctx: any) {
		// After an overflow the conversation no longer fits, so only Pi's own way of summarizing works
		if (!sent || event.reason === "overflow" || sent.model !== modelKey(ctx) || sent.edit !== lastEdit(ctx)) return;
		const reply = await summarize(ctx, sent.messages, event.customInstructions ?? "", event.signal);
		if (reply) return compaction(reply, event.preparation.firstKeptEntryId, event.preparation);
	}

	pi.on("session_before_compact", async (event, ctx) => {
		if (!ctx.model) return;
		// Anything that goes wrong leaves the compaction to the next way, and in the end to Pi, as if this extension weren't there
		for (const way of [fromEarly, fromCache]) {
			try {
				const result = await way(event, ctx);
				if (result) return { compaction: result };
			} catch (err) {
				if (event.signal?.aborted) throw err;
			}
		}
		try {
			// Pi's model registry fills in the provider's credentials
			const stream = (model: any, context: any, options: any) => ctx.modelRegistry.streamSimple(model, context, options);
			// Pi would rewrite the earlier summary, so it's left out and given as context instead, and kept as it is
			const earlier = earlierSummary(ctx);
			const kept = fits(ctx, earlier) ? earlier : undefined;
			const context = kept
				? `The conversation continues from the earlier summary below, which is kept as it is above yours. Summarize only the conversation, without repeating the earlier summary, except: list again every user instruction, preference and constraint from it that still applies.\n<earlier-summary>\n${kept}\n</earlier-summary>\n\n`
				: earlier
					? `The earlier summary recorded these user instructions, preferences and constraints; copy every one that may still apply, also from earlier tasks, into User Instructions:\n${rules(earlier)}\n\n`
					: "";
			const instructions = `${context}${event.customInstructions ? `${event.customInstructions}\n\n` : ""}${INSTRUCTIONS}`;
			const preparation = kept ? { ...event.preparation, previousSummary: undefined } : event.preparation;
			const compaction = await compact(preparation, ctx.model, undefined, undefined, instructions, event.signal, pi.getThinkingLevel(), stream);
			const summary = `${kept ? since(kept, compaction.summary) : compaction.summary}\n\n${RECALL_NOTE}`;
			return { compaction: { ...compaction, summary } };
		} catch (err) {
			if (event.signal?.aborted) throw err;
			return;
		}
	});
}
