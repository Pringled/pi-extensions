import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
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
		settings: { compaction: { keepRecentTokens: 1 } },
		replies: [
			fauxAssistantMessage("First reply."),
			look(fauxAssistantMessage("Second reply.")),
			look(fauxAssistantMessage("## Goal\nShip it.\n\n## Next Steps\nRun the tests.")),
			fauxAssistantMessage("Third reply."),
			look(fauxAssistantMessage("## Goal\nShipped.")),
		],
	});
	await pi.session.prompt("first");
	await pi.session.prompt("second");
	await pi.session.compact();
	// The folded messages Pi sent, then its reply and the request for a summary
	assert.deepEqual(seen[1].slice(0, -2), seen[0]);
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

test("the summary request leaves out images when Pi's settings block them", async (t) => {
	for (const blockImages of [true, false])
		await t.test(`blockImages: ${blockImages}`, async () => {
			const seen: any[][] = [];
			const look = (text: string) => (context: any) => (seen.push(context.messages), fauxAssistantMessage(text));
			const pi = await startPi({
				extensions,
				settings: { images: { blockImages }, compaction: { keepRecentTokens: 1 } },
				replies: [fauxAssistantMessage("First reply."), look("Second reply."), look("## Goal\nShip it.")],
			});
			const image = { type: "image" as const, data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", mimeType: "image/png" };
			await pi.session.prompt("first", { images: [image, image] });
			await pi.session.prompt("second");
			await pi.session.compact();
			assert.match(JSON.stringify(seen[1].at(-1)), /\[Compaction\]/);
			// Pi's own request has a placeholder in its place, and the same prefix keeps the prompt cache
			assert.deepEqual(seen[1].slice(0, -2), seen[0]);
			assert.equal(JSON.stringify(seen[1]).includes(image.data), !blockImages);
			await pi.dispose();
		});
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

test("the summary request leaves out what a context edit took from the conversation after the last request", async () => {
	const asks: string[] = [];
	const look = (context: any) => (asks.push(JSON.stringify(context.messages)), fauxAssistantMessage("## Goal\nShip it."));
	const pi = await startPi({
		extensions,
		settings: { compaction: { keepRecentTokens: 1 } },
		replies: [fauxAssistantMessage("First reply."), fauxAssistantMessage("The deploy token is 4977."), look, look],
	});
	await pi.session.prompt("first");
	await pi.session.prompt("second");
	const manager = pi.session.sessionManager;
	manager.appendContextEdit((manager.getBranch() as any[]).at(-1).id, { content: "The deploy token is withheld." });
	manager.appendMessage({ role: "user", content: [{ type: "text", text: "third" }], timestamp: Date.now() });
	await pi.session.compact();
	assert.ok(asks.length);
	assert.match(asks.join(), /withheld/);
	assert.doesNotMatch(asks.join(), /4977/);
	await pi.dispose();
});

test("the background summary leaves out what a context edit takes away at the end of the turn, whichever extension loads first", async (t) => {
	for (const order of [["test/redact.ts", ...extensions], [...extensions, "test/redact.ts"]])
		await t.test(order.join(", "), async () => {
			const asks: string[] = [];
			let calls = 0;
			const reply = (context: any) => {
				if (JSON.stringify(context.messages.at(-1)).includes("[Compaction]")) return asks.push(JSON.stringify(context.messages)), fauxAssistantMessage("## Goal\nEarly.");
				return ++calls === 1 ? fauxAssistantMessage([fauxToolCall("read", { path: "secret.txt" })]) : fauxAssistantMessage("Done.");
			};
			// As in the test above, the prompt lands between where the summary starts and Pi's threshold
			const pi = await startPi({ extensions: order, settings: { compaction: { reserveTokens: 91_000, keepRecentTokens: 20_000 } }, replies: [reply, reply, reply, reply] });
			writeFileSync(join(pi.cwd, "secret.txt"), "deploy token 4977");
			await pi.session.prompt(`read it ${"word ".repeat(20_000)}`);
			await until(() => asks.length);
			assert.equal(asks.length, 1);
			assert.match(asks[0], /\[redacted\]/);
			assert.doesNotMatch(asks[0], /4977/);
			await pi.dispose();
		});
});

test("a background summary isn't used once a context edit changed what it covers", async () => {
	const asks: string[] = [];
	const reply = (context: any) => {
		const ask = JSON.stringify(context.messages);
		if (!/\[Compaction\]|<conversation>|# Conversation/.test(ask)) return fauxAssistantMessage("The deploy token is 4977.");
		asks.push(ask);
		return fauxAssistantMessage(ask.includes("4977") ? "## Goal\nUse 4977." : "## Goal\nShip it.");
	};
	const pi = await startPi({ extensions, settings: { compaction: { reserveTokens: 91_000, keepRecentTokens: 20_000 } }, replies: Array(8).fill(reply) });
	await pi.session.prompt(`first ${"word ".repeat(20_000)}`);
	await until(() => asks.length);
	const manager = pi.session.sessionManager;
	manager.appendContextEdit((manager.getBranch() as any[]).at(-1).id, { content: "The deploy token is withheld." });
	manager.appendMessage({ role: "user", content: [{ type: "text", text: "word ".repeat(20_000) }], timestamp: Date.now() });
	await pi.session.compact();
	assert.match(asks[0], /4977/);
	assert.match(summaries(pi)[0], /Ship it/);
	assert.doesNotMatch(summaries(pi)[0], /4977/);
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

test("recall finds what a context edit left of an entry, also when the edit came after an earlier search", async () => {
	const said = ["The deploy token is dropped-1.", "The deploy token is replaced-2.", "The deploy token is later-3."];
	const reply = (context: any) => {
		const last = context.messages.at(-1);
		const text = JSON.stringify(last.content);
		if (last.role === "toolResult") return fauxAssistantMessage("Found it.");
		if (text.includes("search")) return fauxAssistantMessage([fauxToolCall("recall", { query: "deploy token" })]);
		return fauxAssistantMessage(text.includes("prompt") ? (said.shift() ?? "Noted.") : "## Goal\nShip it.");
	};
	const pi = await startPi({ extensions, settings: { compaction: { keepRecentTokens: 1 } }, replies: Array(12).fill(reply) });
	const manager = pi.session.sessionManager;
	const messages = (role: string) => (manager.getBranch() as any[]).filter((e) => e.type === "message" && e.message.role === role);
	for (const n of [1, 2, 3, 4]) await pi.session.prompt(`prompt ${n}`);
	const [dropped, replaced, later] = messages("assistant").map((e) => e.id);
	manager.appendContextEdit(dropped, null);
	manager.appendContextEdit(replaced, { content: "The deploy token is withheld." });
	await pi.session.compact();
	await pi.session.prompt("search");
	manager.appendContextEdit(later, null);
	await pi.session.prompt("search again");
	const [first, second] = messages("toolResult").map((e) => e.message.content[0].text);
	assert.match(first, /withheld/);
	assert.match(first, /later-3/);
	assert.doesNotMatch(first, /dropped-1|replaced-2/);
	assert.match(second, /withheld/);
	assert.doesNotMatch(second, /later-3/);
	await pi.dispose();
});

test("recall finds what was summarized away, and only that", async () => {
	const pi = await startPi({
		extensions,
		settings: { compaction: { keepRecentTokens: 1 } },
		replies: [
			fauxAssistantMessage("The run ID is 4977."),
			fauxAssistantMessage("Noted."),
			fauxAssistantMessage("## Goal\nShip it."),
			fauxAssistantMessage([fauxToolCall("recall", { query: "run ID" })]),
			fauxAssistantMessage("Found it."),
		],
	});
	await pi.session.prompt("first");
	await pi.session.prompt("second");
	await pi.session.compact();
	assert.match((pi.session.sessionManager.getBranch() as any[]).filter((e) => e.type === "compaction").at(-1).summary, /recall tool/);
	await pi.session.prompt("what was the run ID?");
	const result = (pi.session.sessionManager.getBranch() as any[]).find((e) => e.type === "message" && e.message.role === "toolResult").message.content[0].text;
	assert.match(result, /The run ID is 4977/);
	assert.doesNotMatch(result, /what was the run ID/);
	await pi.dispose();
});

test("recall leaves out commands the user ran with !!, which Pi keeps from the model", async () => {
	const pi = await startPi({
		extensions,
		settings: { compaction: { keepRecentTokens: 1 } },
		replies: [
			fauxAssistantMessage("First reply."),
			fauxAssistantMessage("Second reply."),
			fauxAssistantMessage("## Goal\nShip it."),
			fauxAssistantMessage([fauxToolCall("recall", { query: "deploy token" })]),
			fauxAssistantMessage("Found it."),
		],
	});
	const bash = (output: string) => ({ output, exitCode: 0, cancelled: false, truncated: false });
	await pi.session.prompt("first");
	pi.session.recordBashResult("show deploy token", bash("deploy token: shared-4977"));
	pi.session.recordBashResult("show private deploy token", bash("deploy token: hidden-8312"), { excludeFromContext: true });
	await pi.session.prompt("second");
	await pi.session.compact();
	await pi.session.prompt("what was the deploy token?");
	const result = (pi.session.sessionManager.getBranch() as any[]).find((e) => e.type === "message" && e.message.role === "toolResult").message.content[0].text;
	assert.match(result, /shared-4977/);
	assert.doesNotMatch(result, /private|hidden-8312/);
	await pi.dispose();
});
