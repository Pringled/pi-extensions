// Prints a made-up session that used much of the context: long-session.mjs FOLDER PROVIDER MODEL
const [cwd, provider, model] = process.argv.slice(2);
const now = Date.now();
const entries = [{ type: "session", version: 3, id: "01900000-0000-7000-8000-000000000001", timestamp: new Date(now).toISOString(), cwd }];
const push = (message) => {
	const id = entries.length.toString(16).padStart(8, "0");
	entries.push({ type: "message", id, parentId: entries.length > 1 ? entries.at(-1).id : null, timestamp: new Date(now).toISOString(), message: { timestamp: now, ...message } });
};
const none = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
const reply = (content, tokens = 1000) =>
	push({ role: "assistant", content, api: "openai-codex-responses", provider, model, usage: { ...none, input: tokens, totalTokens: tokens, cost: none }, stopReason: content.at(-1).type === "toolCall" ? "toolUse" : "stop" });
const filler = (tokens) => "epoch 12  loss 0.4\n".repeat(Math.ceil((tokens * 4) / 19));
const call = (name, args, tokens) => {
	const id = `call-${entries.length}`;
	reply([{ type: "toolCall", id, name, arguments: args }]);
	push({ role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text: filler(tokens) }], isError: false });
};

push({ role: "user", content: "The model got worse since last week. Find out why and fix it." });
reply([{ type: "thinking", thinking: filler(9000) }, { type: "text", text: "I'll start with the evaluation." }]);
call("bash", { command: "uv run evaluate.py --split dev --per-query" }, 31000);
call("read", { path: `${cwd}/ranking/train.py` }, 9000);
call("read", { path: `${cwd}/ranking/features/interactions.py` }, 11000);
call("read", { path: `${cwd}/tests/test_features.py` }, 5000);
call("bash", { command: `cd ${cwd} && git diff main -- ranking` }, 14000);
call("bash", { command: "uv run pytest -x --durations=20" }, 8000);
call("read", { path: `${cwd}/ranking/train.py` }, 9000);
call("web_lookup", { query: "feature normalization for ranking models" }, 6000);
call("write", { path: `${cwd}/tests/test_interactions.py`, content: filler(4000) }, 10);
call("write", { path: `${cwd}/ranking/features/interactions.py`, content: filler(7000) }, 10);
call("bash", { command: "uv run evaluate.py --split dev" }, 3000);
reply([{ type: "text", text: "The new interaction features were **normalized twice**, so rare queries lost their signal. I fixed that and added a test." }]);
push({ role: "user", content: "Did that help the rare queries too?" });
call("bash", { command: "uv run evaluate.py --split rare" }, 2000);
call("read", { path: `${cwd}/reports/rare.md` }, 1000);
reply([{ type: "text", text: "Yes, they gained the most:\n\n| Queries | Before | After |\n| --- | ---: | ---: |\n| All | 0.371 | **0.412** |\n| Rare | 0.198 | **0.305** |" }], 143000);
console.log(entries.map((entry) => JSON.stringify(entry)).join("\n"));
