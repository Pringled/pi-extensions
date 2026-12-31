import assert from "node:assert/strict";
import fs, { writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall, startPi, until } from "../../../test/harness.mts";

const extensions = ["packages/pi-compress/extensions/compress.ts"];

const summaries = (pi: any) => (pi.session.sessionManager.getBranch() as any[]).filter((e) => e.type === "compaction").map((e) => e.summary);

test("the summary request starts with the messages Pi last sent, and later ones keep the earlier summary word for word, except what it said was next", async () => {
	const seen: any[][] = [];
	const look = (reply: ReturnType<typeof fauxAssistantMessage>) => (context: any) => (seen.push(context.messages), reply);
	const pi = await startPi({
		extensions: ["test/fold.ts", ...extensions],
		settings: { images: { blockImages: true }, compaction: { keepRecentTokens: 1 } },
		replies: [
			fauxAssistantMessage("First reply."),
			look(fauxAssistantMessage("Second reply.")),
			look(fauxAssistantMessage("## Goal\nShip it.\n\n## Next Steps\nRun the tests.")),
			fauxAssistantMessage("Third reply."),
			look(fauxAssistantMessage("## Goal\nShipped.")),
		],
	});
	await pi.session.prompt("first");
	const image = { type: "image" as const, data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", mimeType: "image/png" };
	await pi.session.prompt("second", { images: [image, image] });
	await pi.session.compact();
	// The folded messages Pi sent, then its reply and the request for a summary
	assert.deepEqual(seen[1].slice(0, -2), seen[0]);
	// With the images Pi blocks left out
	assert.match(JSON.stringify(seen[1]), /Image reading is disabled/);
	assert.ok(!JSON.stringify(seen[1]).includes(image.data));
	assert.match(JSON.stringify(seen[1].at(-1)), /Tried and Failed/);
	assert.match(summaries(pi)[0], /^## Goal\nShip it\./);
	await pi.session.prompt("third");
	await pi.session.compact("Focus on the API");
	const ask = JSON.stringify(seen[2].at(-1));
	assert.match(ask, /covering only what happened after the earlier summary/);
	assert.match(ask, /Focus on the API/);
	assert.match(summaries(pi)[1], /^## Goal\nShip it\.\n\n---\n\n\*\*Since the summary above:\*\*\n\n## Goal\nShipped\.[\s\S]*recall tool\.$/);
	await pi.dispose();
});

test("it summarizes the way Pi does when the prompt cache can't be used or the reply isn't a summary", async (t) => {
	const cases: [string, (pi: any) => Promise<void> | void, ReturnType<typeof fauxAssistantMessage>[]][] = [
		["after a reload", (pi) => pi.runner.emit({ type: "session_start", reason: "reload" }), []],
		["after a model switch", (pi) => pi.session.setModel(pi.faux.models[1]), []],
		["when the reply calls a tool", () => {}, [fauxAssistantMessage([fauxToolCall("read", { path: "x" })])]],
		["when the request fails", () => {}, [fauxAssistantMessage("", { stopReason: "error", errorMessage: "boom" })]],
	];
	for (const [name, before, failed] of cases)
		await t.test(name, async () => {
			const seen: string[] = [];
			const look = (text: string) => (context: any) => (seen.push(JSON.stringify(context.messages)), fauxAssistantMessage(text));
			const pi = await startPi({
				extensions,
				models: ["main", "other"],
				settings: { compaction: { keepRecentTokens: 1 } },
				replies: [fauxAssistantMessage("First reply."), fauxAssistantMessage("Second reply."), ...failed, look("## Goal\nShip it."), look("## Original Request\nfirst")],
			});
			await pi.session.prompt("first");
			await pi.session.prompt("second");
			await before(pi);
			await pi.session.compact();
			assert.match(seen[0], /<conversation>/);
			assert.match(seen[0], /Tried and Failed/);
			assert.match(summaries(pi)[0], /^## Goal\nShip it\.[\s\S]*recall tool\.$/);
			await pi.dispose();
		});
});

test("without a request to reuse, it summarizes the way Pi does, with the extra sections, and keeps the earlier summary", async () => {
	const seen: string[] = [];
	const look = (text: string) => (context: any) => (seen.push(JSON.stringify(context.messages)), fauxAssistantMessage(text));
	const pi = await startPi({
		extensions,
		settings: { compaction: { keepRecentTokens: 1 } },
		replies: [
			fauxAssistantMessage("First reply."),
			fauxAssistantMessage("Second reply."),
			look("## Goal\nShip it."),
			look("## Original Request\nfirst"),
			fauxAssistantMessage("Third reply."),
			look("## Goal\nShipped."),
			look("## Original Request\nthird"),
		],
	});
	await pi.session.prompt("first");
	await pi.session.prompt("second");
	await pi.runner.emit({ type: "session_start", reason: "reload" } as any);
	await pi.session.compact();
	assert.match(seen[0], /<conversation>/);
	assert.match(seen[0], /Tried and Failed/);
	await pi.session.prompt("third");
	await pi.runner.emit({ type: "session_start", reason: "reload" } as any);
	await pi.session.compact();
	const summaries = (pi.session.sessionManager.getBranch() as any[]).filter((e) => e.type === "compaction").map((e) => e.summary);
	assert.match(seen[2], /<earlier-summary>\\n## Goal\\nShip it\./);
	assert.match(summaries[1], /^## Goal\nShip it\.[\s\S]*Since the summary above:\*\*\n\n## Goal\nShipped\./);
	await pi.dispose();
});

test("near the threshold the summary is written in the background, and the compaction keeps what came after it", async () => {
	const asks: any[][] = [];
	let calls = 0;
	// Answers by what's asked, since the background summary and Pi's next request run at the same time
	const reply = (context: any) => {
		if (JSON.stringify(context.messages.at(-1)).includes("[Compaction]")) return asks.push(context.messages), fauxAssistantMessage("## Goal\nEarly.");
		return ++calls === 1 ? fauxAssistantMessage("OK.") : calls === 2 ? fauxAssistantMessage([fauxToolCall("read", { path: "missing.txt" })]) : fauxAssistantMessage("Done.");
	};
	// A threshold of 37k tokens, so the summary starts at 17k: the first prompt stays well under that and the second, about 25k,
	// lands between the two. The margins are wide because the system prompt includes the machine's own skills and AGENTS.md
	const pi = await startPi({ extensions, settings: { compaction: { reserveTokens: 91_000, keepRecentTokens: 20_000 } }, replies: [reply, reply, reply, reply, reply] });
	await pi.session.prompt("note this");
	await pi.session.prompt(`read it ${"word ".repeat(20_000)}`);
	await pi.session.compact();
	const compaction = (pi.session.sessionManager.getBranch() as any[]).find((e) => e.type === "compaction");
	assert.equal(asks.length, 1);
	assert.equal(asks[0].at(-2).role, "toolResult");
	assert.match(compaction.summary, /^## Goal\nEarly\./);
	const kept = (pi.session.sessionManager.getBranch() as any[]).find((e) => e.id === compaction.firstKeptEntryId);
	assert.deepEqual(kept.message.content, [{ type: "text", text: "Done." }]);
	await pi.dispose();
});

test("shutdown cancels an unfinished background summary", async () => {
	let signal: AbortSignal | undefined;
	let finish!: (reply: ReturnType<typeof fauxAssistantMessage>) => void;
	const reply = (context: any, options: any) => {
		if (JSON.stringify(context.messages.at(-1)).includes("[Compaction]")) {
			signal = options.signal;
			return new Promise<ReturnType<typeof fauxAssistantMessage>>((resolve) => { finish = resolve; });
		}
		return fauxAssistantMessage("Done.");
	};
	const pi = await startPi({ extensions, settings: { compaction: { reserveTokens: 91_000, keepRecentTokens: 20_000 } }, replies: [reply, reply] });
	await pi.session.prompt(`read it ${"word ".repeat(20_000)}`);
	await until(() => signal);
	await pi.runner.emit({ type: "session_shutdown", reason: "quit" });
	const aborted = signal!.aborted;
	finish(fauxAssistantMessage("## Goal\nOld summary."));
	assert.equal(aborted, true);
	await pi.dispose();
});

test("when Pi compacts on the turn the background summary would start, it asks for one summary instead of two", async () => {
	let asks = 0;
	let asksBeforeNextRequest = -1;
	let calls = 0;
	const reply = (context: any) => {
		if (JSON.stringify(context.messages.at(-1)).includes("[Compaction]")) return asks++, fauxAssistantMessage("## Goal\nEarly.");
		if (++calls === 1) return fauxAssistantMessage([fauxToolCall("read", { path: "missing.txt" })]);
		asksBeforeNextRequest = asks;
		return fauxAssistantMessage("Done.");
	};
	// A threshold of 1k tokens, which the first turn is already over, so Pi compacts before the next request
	const pi = await startPi({ extensions, settings: { compaction: { reserveTokens: 127_000, keepRecentTokens: 1 } }, replies: [reply, reply, reply, reply] });
	await pi.session.prompt("read it");
	const compaction = (pi.session.sessionManager.getBranch() as any[]).find((e) => e.type === "compaction");
	assert.match(compaction.summary, /^## Goal\nEarly\./);
	assert.equal(asksBeforeNextRequest, 1);
	await pi.dispose();
});

test("no summary has what a context edit took out, whether it was before the background summary or after it", async () => {
	const asks: string[] = [];
	const reply = (context: any) => {
		const ask = JSON.stringify(context.messages);
		if (/\[Compaction\]|<conversation>|# Conversation/.test(ask)) return asks.push(ask), fauxAssistantMessage(`## Goal\nSummary ${asks.length}.`);
		return context.messages.at(-1).role === "toolResult" ? fauxAssistantMessage("The token is 4977.") : fauxAssistantMessage([fauxToolCall("read", { path: "secret.txt" })]);
	};
	// As above, the prompt lands between where the background summary starts and Pi's threshold
	const pi = await startPi({ extensions: [...extensions, "test/redact.ts"], settings: { compaction: { reserveTokens: 91_000, keepRecentTokens: 20_000 } }, replies: Array(6).fill(reply) });
	writeFileSync(join(pi.cwd, "secret.txt"), "token 8312");
	await pi.session.prompt(`read it ${"word ".repeat(20_000)}`);
	await until(() => asks.length);
	assert.match(asks[0], /\[redacted\].*4977/);
	assert.doesNotMatch(asks[0], /8312/);
	const manager = pi.session.sessionManager;
	manager.appendContextEdit((manager.getBranch() as any[]).at(-1).id, { content: "Withheld." });
	manager.appendMessage({ role: "user", content: "word ".repeat(20_000), timestamp: Date.now() });
	await pi.session.compact();
	assert.match(asks.slice(1).join(), /Withheld/);
	assert.doesNotMatch(asks.slice(1).join(), /4977|8312/);
	assert.doesNotMatch(summaries(pi)[0], /Summary 1/);
	await pi.dispose();
});

test("once the earlier summary outgrows its share, it's written again, carrying over the instructions it recorded", async () => {
	const asks: string[] = [];
	const look = (text: string) => (context: any) => (asks.push(JSON.stringify(context.messages.at(-1))), fauxAssistantMessage(text));
	// Over 5% of the faux model's 128k-token window
	const long = `## Goal\nShip it.\n## User Instructions\n- Keep dev cheap.\n## Progress\n${"Did a thing. ".repeat(3_000)}`;
	const pi = await startPi({
		extensions: ["test/fold.ts", ...extensions],
		settings: { compaction: { keepRecentTokens: 1 } },
		replies: [fauxAssistantMessage("First reply."), fauxAssistantMessage("Second reply."), look(long), fauxAssistantMessage("Third reply."), look("## Goal\nShipped.")],
	});
	await pi.session.prompt("first");
	await pi.session.prompt("second");
	await pi.session.compact();
	await pi.session.prompt("third");
	await pi.session.compact();
	assert.match(asks[1], /copy every one that may still apply/);
	assert.match(asks[1], /- Keep dev cheap\./);
	const summaries = (pi.session.sessionManager.getBranch() as any[]).filter((e) => e.type === "compaction").map((e) => e.summary);
	assert.match(summaries[1], /^## Goal\nShipped\./);
	await pi.dispose();
});

test("recall before compaction doesn't load its search model", async (t) => {
	const pi = await startPi({ extensions, replies: [fauxAssistantMessage(fauxToolCall("recall", { query: "anything" })), fauxAssistantMessage("Done.")] });
	t.after(() => pi.dispose());
	const read = fs.readFileSync;
	t.mock.method(fs, "readFileSync", ((file: any, ...args: any[]) => {
		if (String(file).includes("/shimmer/")) throw new Error("search model unavailable");
		return (read as any)(file, ...args);
	}) as typeof fs.readFileSync);
	syncBuiltinESMExports();
	t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
	await pi.session.prompt("search earlier work");
	const result: any = pi.session.messages.find((message: any) => message.role === "toolResult" && message.toolName === "recall");
	assert.equal(result.isError, false);
	assert.equal(result.content[0].text, "Nothing has been summarized away yet.");
});

test("recall finds what was summarized away, and only what the model may see of it", async () => {
	const pi = await startPi({
		extensions,
		settings: { compaction: { keepRecentTokens: 1 } },
		replies: [
			fauxAssistantMessage("The run ID is 4977."),
			fauxAssistantMessage("Noted."),
			fauxAssistantMessage("## Goal\nShip it."),
			...[1, 2].flatMap(() => [fauxAssistantMessage([fauxToolCall("recall", { query: "run ID" })]), fauxAssistantMessage("Found it.")]),
		],
	});
	await pi.session.prompt("first");
	const manager = pi.session.sessionManager;
	const said = manager.getLeafId()!;
	const bash = (output: string, excludeFromContext: boolean) => pi.session.recordBashResult("show run ID", { output, exitCode: 0, cancelled: false, truncated: false }, { excludeFromContext });
	bash("shared-1", false);
	bash("hidden-2", true);
	await pi.session.prompt("second");
	await pi.session.compact();
	assert.match((pi.session.sessionManager.getBranch() as any[]).filter((e) => e.type === "compaction").at(-1).summary, /recall tool/);
	await pi.session.prompt("what was the run ID?");
	const result = () => (manager.getBranch() as any[]).filter((e) => e.type === "message" && e.message.role === "toolResult").at(-1).message.content[0].text;
	assert.match(result(), /The run ID is 4977/);
	assert.match(result(), /shared-1/);
	assert.doesNotMatch(result(), /what was the run ID|hidden-2/);
	// An extension can take something out after it was found before
	manager.appendContextEdit(said, { content: "The run ID is withheld." });
	await pi.session.prompt("and again?");
	assert.match(result(), /withheld/);
	assert.doesNotMatch(result(), /4977/);
	await pi.dispose();
});
