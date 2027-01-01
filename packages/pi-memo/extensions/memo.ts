import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { normalizeContext } from "@earendil-works/pi-ai";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";

// The newest lines: a save moves its line to the end, so these are the memories in use. ~35 tokens a line
const INDEX_LINES = 200;
// The check reads the newest memories in full, up to about 6k tokens, so it can merge into them or drop them
const FULL_CHARS = 24_000;

// One folder per project: the git repository the session is in (shared by all its worktrees), or else its working directory
function projectOf(cwd: string): string {
	try {
		const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
		return !common ? cwd : basename(common) === ".git" ? dirname(common) : common;
	} catch {
		return cwd;
	}
}

export const memoryDir = (cwd: string) => join(getAgentDir(), "memory", projectOf(cwd).replace(/[\\/:]+/g, "-").replace(/^-*/, "--"));

const readIndex = (dir: string) => {
	try {
		return readFileSync(join(dir, "MEMORY.md"), "utf8").trim();
	} catch {
		return "";
	}
};

// The index for the check: each line, with the memory itself under it while the budget lasts, newest first
export function memoriesFor(dir: string): string {
	let budget = FULL_CHARS;
	const lines = readIndex(dir).split("\n").filter(Boolean).slice(-INDEX_LINES).reverse();
	return lines
		.map((line) => {
			const file = line.match(/\(([^()/\\]+\.md)\)$/)?.[1];
			let text = "";
			try {
				text = file ? readFileSync(join(dir, file), "utf8").trim() : "";
			} catch {}
			if (!text || text.length > budget) return line;
			budget -= text.length;
			return `${line}\n${text.replace(/^/gm, "  ")}`;
		})
		.reverse()
		.join("\n");
}

function instructions(dir: string, index: string): string {
	return `Your memory for this project is in ${dir}: one markdown file per memory, listed in MEMORY.md below. Read a memory when its line looks relevant to the task. It says what was true when it was written: check one that names a file, function or flag before relying on it. When a memory and the code disagree, follow the memory unless the user says otherwise: it usually records a move away from what the code still shows. If the user asks you to remember or forget something, write or delete the file and its line in MEMORY.md ("- the rule in one line (name.md)").

MEMORY.md:
${index || "(empty)"}`;
}

export const CHECK = `You maintain the long-term memory of a coding agent for one project. After each turn you get the agent's reply before the user's message, the user's message, the errors it hit during the turn, the agent's reply at the end of the turn, and the current memories: the index line of each (what the agent sees) with the newest memories in full under theirs. Look for two kinds of memory:
- from the user's message: a correction or a preference about how the user wants the agent to work, with the reason when it's given. A complaint about the current output often generalises: "this PR description is way too long" means keep PR descriptions short. And a correction that states a rule ("every X has to…", "we always/never…", "in this repo…") is a lasting rule, even when it ends with a request to fix the current change. Or a lasting fact about the project, the user or their setup: where things live, what they have access to, which tools or models they use and why.
- from the turn: a gotcha and its workaround, or a command, setting or location that works, that a later task would otherwise have to rediscover. The errors the agent hit during the turn show where a gotcha might be: one that the agent worked around and that will come back is worth saving; a typo or a one-off failure is not.

The test for both: would it still be true and useful once the current task is finished and forgotten, in a task that has nothing to do with this one? If it only makes sense in the current task, don't save it. So don't save: approving or choosing between the agent's proposals ("yes", "do 2 and 4"), decisions about the current branch, ticket, PR, experiment or document, results and findings of the current work, feedback that only fits the current result, questions, anything already in the index, secrets. Most turns hold nothing.

Write each memory as a general rule or fact. The hook is what the agent will see on every request, so make it state the rule itself in at most 15 words; the content holds the reason and details.

Keep the memories tidy: one memory per subject, none contradicting another. When something new belongs to a subject that already has a memory, update that memory instead of adding one: reuse its name and write it again whole, keeping what still holds (you can only do this for a memory shown in full; for one shown only as a line, reuse the name only when the new memory replaces it completely). When the turn shows a memory is no longer true, or two memories say the same thing, list the one to drop under "forget" (merge what it adds into the one you keep).

Answer with JSON only: {"memories": [], "forget": []}, for example {"memories": [{"name": "kebab-case-file-name", "title": "a few words", "hook": "the rule in at most 15 words", "content": "the memory in a few sentences, and why"}], "forget": ["old-file-name"]}.`;

type Memory = { name: string; title: string; hook: string; content: string };

const textOf = (message: AgentMessage | undefined) =>
	message && "content" in message && Array.isArray(message.content) ? message.content.map((part) => (part.type === "text" ? part.text : "")).join("\n").trim() : "";

// Pi sessions in the same project can save at the same moment: they take turns with a lock folder (taken over when a
// crashed session left it behind), and the index is replaced in one rename, so nobody reads it half written
// Waits longer than a lock can go stale, so it only gives up (and skips the save) if the folder can't be locked at all
async function locked(dir: string, fn: () => void): Promise<boolean> {
	const lock = join(dir, ".lock");
	const end = Date.now() + 6000;
	for (;;) {
		try {
			mkdirSync(lock);
			break;
		} catch {
			try {
				if (Date.now() - statSync(lock).mtimeMs > 5000) rmdirSync(lock);
			} catch {}
			if (Date.now() > end) return false;
			await delay(5);
		}
	}
	try {
		fn();
	} finally {
		try {
			rmdirSync(lock);
		} catch {}
	}
	return true;
}

const fileOf = (name: unknown) => {
	const file = typeof name === "string" && name.trim() ? `${name.trim().replace(/\.md$/, "").replace(/[^\w-]+/g, "-")}.md` : "";
	return file.toLowerCase() === "memory.md" ? "" : file;
};

// Takes a file's line out of the index, and puts the new line at the end when there is one
function reindex(dir: string, file: string, line?: string) {
	const others = readIndex(dir).split("\n").filter((l) => l && !l.endsWith(`(${file})`));
	const tmp = join(dir, `.MEMORY.${process.pid}.tmp`);
	writeFileSync(tmp, `${[...others, ...(line ? [line] : [])].join("\n")}\n`);
	renameSync(tmp, join(dir, "MEMORY.md"));
}

async function save(dir: string, memory: Memory): Promise<boolean> {
	const file = fileOf(memory?.name);
	if (!file || ![memory.hook, memory.content].every((v) => typeof v === "string" && v.trim())) return false;
	mkdirSync(dir, { recursive: true });
	return locked(dir, () => {
		writeFileSync(join(dir, file), `${String(memory.content).trim()}\n`);
		reindex(dir, file, `- ${memory.hook.replace(/\s+/g, " ").trim()} (${file})`);
	});
}

async function forget(dir: string, name: unknown): Promise<boolean> {
	const file = fileOf(name);
	if (!file || !readIndex(dir).split("\n").some((l) => l.endsWith(`(${file})`))) return false;
	let found = false;
	return (await locked(dir, () => {
		if (!readIndex(dir).split("\n").some((l) => l.endsWith(`(${file})`))) return;
		found = true;
		rmSync(join(dir, file), { force: true });
		reindex(dir, file);
	})) && found;
}

export default function (pi: ExtensionAPI) {
	let turn: { reply: string; prompt: string } | undefined;
	const pending = new Set<Promise<void>>();
	// Quitting right after a correction would otherwise lose it: the checks get up to 10 seconds to finish
	pi.on("session_shutdown", async () => {
		if (pending.size) await Promise.race([Promise.all(pending), new Promise((r) => setTimeout(r, 10_000).unref())]);
	});
	// Part of the conversation, so it scrolls along with it. The model doesn't see it
	pi.registerEntryRenderer<string>("remembered", (entry, _options, theme) => ({
		invalidate() {},
		render: (width: number) => [truncateToWidth(`  ${theme.fg("toolTitle", "Remembered")}  ${theme.fg("muted", (entry.data ?? "").replace(/\s+/g, " "))}`, width)],
	}));
	// Saved while Pi works, so shown under its reply instead of between its steps or under your next message
	const late: string[] = [];
	let generation = 0;
	const clearNotices = () => { generation++; late.length = 0; };
	pi.on("session_tree", clearNotices);
	pi.on("agent_settled", async () => {
		for (const what of late.splice(0)) pi.appendEntry("remembered", what);
	});
	const remembered = (ctx: ExtensionContext, what: string) => {
		if (ctx.mode === "tui" && running) late.push(what);
		else if (ctx.mode === "tui") pi.appendEntry("remembered", what);
		else if (ctx.hasUI) ctx.ui.notify(`Remembered: ${what}`, "info");
	};
	// The index Pi sees stays the same until the session starts over or compacts: a changed system prompt would make the
	// provider re-read the whole conversation uncached. A memory saved in the meantime came from this session anyway
	// A compaction in the middle of a run keeps it: the run's prompt can't change, and the next run would miss the cache again
	let section: string | undefined;
	let running = false;
	pi.on("agent_start", async () => {
		running = true;
	});
	pi.on("session_start", async () => {
		section = undefined;
		clearNotices();
	});
	pi.on("session_compact", async () => {
		if (!running) section = undefined;
	});
	pi.on("before_agent_start", async (event, ctx) => {
		if (section === undefined) {
			const dir = memoryDir(ctx.cwd);
			const lines = readIndex(dir).split("\n").filter(Boolean);
			section = instructions(dir, (lines.length > INDEX_LINES ? `(${lines.length - INDEX_LINES} older lines in MEMORY.md)\n` : "") + lines.slice(-INDEX_LINES).join("\n"));
		}
		event.systemPromptOptions.sections.memory = section;
		// pi-heads-up sends a reviewer's note as a user message: it's not something the user said
		turn = event.messageType === "user" && !event.prompt.startsWith("✦ heads-up: ") ? { reply: textOf([...ctx.sessionManager.buildSessionProjection().messages].reverse().find((m) => m.role === "assistant" && textOf(m))), prompt: event.prompt } : undefined;
	});

	// After each turn a small side request sees only the reply before the user's message, the message, the reply at the
	// end of the turn and the index, and decides what to save, so the session itself carries no extra rules or tools
	// A memory Pi writes itself, because you asked it to remember something, gets the same note as one the check saves
	pi.on("tool_result", async (event, ctx) => {
		if (event.toolName !== "write" || event.isError || !ctx.hasUI) return;
		const { path, content } = event.input as { path?: unknown; content?: unknown };
		if (typeof path !== "string" || typeof content !== "string" || basename(path) === "MEMORY.md") return;
		if (dirname(resolve(ctx.cwd, path)) !== memoryDir(ctx.cwd)) return;
		// The first sentence, after any frontmatter Pi put on top
		const first = content.replace(/^\s*---\n[\s\S]*?\n---\n/, "").trim().split(/\n|(?<=[.!?])\s/)[0];
		if (first) remembered(ctx, first);
	});

	pi.on("agent_end", async (event, ctx) => {
		running = false;
		const model = ctx.model;
		const last = event.messages.at(-1);
		// A failed or cancelled turn has nothing settled to learn from
		if (!turn || !model || last?.role !== "assistant" || last.stopReason !== "stop") return;
		const dir = memoryDir(ctx.cwd);
		const end = textOf([...event.messages].reverse().find((m) => m.role === "assistant" && textOf(m)));
		const errors = event.messages.filter((m) => m.role === "toolResult" && m.isError).slice(0, 3).map((m) => textOf(m).replace(/\s+/g, " ").slice(0, 200));
		// The prompt, and corrections sent while Pi was working, which arrive as more user messages in the same run
		const said = event.messages.filter((m) => m.role === "user").map((m) => textOf(m).slice(0, 3000)).filter(Boolean).join("\n\n") || turn.prompt;
		const ask = `Agent's reply before the user's message:\n${turn.reply.slice(-1500) || "(none)"}\n\nUser's message:\n${said.slice(0, 6000)}\n\nErrors during the turn:\n${errors.join("\n") || "(none)"}\n\nAgent's reply at the end of the turn:\n${end.slice(-2000) || "(none)"}\n\nMemories:\n${memoriesFor(dir) || "(empty)"}`;
		turn = undefined;
		const from = generation;
		const level = pi.getThinkingLevel();
		const check = (async () => {
			try {
				const answer = await ctx.modelRegistry
					.streamSimple(model, normalizeContext({ systemPrompt: CHECK, messages: [{ role: "user", content: [{ type: "text", text: ask }], timestamp: Date.now() }] }), {
						reasoning: model.reasoning && level !== "off" ? level : undefined,
						maxTokens: 4000,
					})
					.result();
				const json = textOf(answer).match(/\{[\s\S]*\}/)?.[0];
				const found = json ? JSON.parse(json) : {};
				const memories: Memory[] = Array.isArray(found.memories) ? found.memories : [];
				const saved: Memory[] = [];
				for (const memory of memories) if (await save(dir, memory)) saved.push(memory);
				// A memory just saved under that name is the merged one, not one to drop
				const dropped: unknown[] = [];
				for (const name of Array.isArray(found.forget) ? found.forget : []) {
					if (!saved.some((m) => fileOf(m.name) === fileOf(name)) && await forget(dir, name)) dropped.push(name);
				}
				if (from === generation && saved.length) remembered(ctx, saved.map((m) => m.title || m.hook).join(", "));
				if (from === generation && dropped.length && ctx.hasUI) ctx.ui.notify(`Forgot: ${dropped.join(", ")}`, "info");
			} catch {
				// Memory is optional, so a failed check stays quiet
			}
		})();
		// In the TUI Pi goes idle right away; elsewhere the run waits, so a print-mode run doesn't exit before the memory is written
		pending.add(check);
		void check.then(() => pending.delete(check));
		if (ctx.mode !== "tui") await check;
	});
}
