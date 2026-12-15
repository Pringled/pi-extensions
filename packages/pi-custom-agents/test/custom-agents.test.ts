import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, plain, startPi, theme, until } from "../../../test/harness.mts";

const extensions = ["packages/pi-custom-agents/extensions/custom-agents.ts"];

// Agents run the Pi that's running, which in tests is this stand-in: it reads a file, then answers with the arguments it got
const fake = join(getAgentDir(), "fake-pi.mjs");
writeFileSync(
	fake,
	`const say = (event) => console.log(JSON.stringify(event));
say({ type: "tool_execution_start", toolName: "read", args: { path: "src/auth.ts" } });
setTimeout(() => say({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: JSON.stringify(process.argv.slice(2)) }] } }), 400);
`,
);
process.argv[1] = fake;
mkdirSync(join(getAgentDir(), "agents"), { recursive: true });
writeFileSync(join(getAgentDir(), "agents", "explore.md"), "---\ncontext: fork\n---\nTry the other approach.\n");
writeFileSync(join(getAgentDir(), "agents", "review.md"), "---\ndescription: Reviews the branch\nmodel: openai/gpt-5\n---\nReview $ARGUMENTS for bugs.\n");

for (const [line, label, prompt, model] of [
	["/agent review the auth code", "agent review the auth code", "Review the auth code for bugs.", "openai/gpt-5"],
	["/agent  fix   the tests", 'agent "fix the tests"', "fix   the tests", "faux/faux-1"],
	["/agent --model sonnet:high review the auth code", "agent review the auth code", "Review the auth code for bugs.", "sonnet:high"],
]) {
	test(`${line} runs in the background and its report comes back`, async () => {
		const seen: string[] = [];
		const pi = await startPi({ extensions, replies: [(context: any) => (seen.push(JSON.stringify(context.messages.at(-1).content)), fauxAssistantMessage("I agree."))] });
		await pi.command(line);
		assert.match(pi.ui.widget("subagents")![0], new RegExp(`^▸ ${label} · 0:0\\d$`));
		const message: any = await until(() => pi.session.messages.find((m: any) => m.customType === "subagent"));
		const args = JSON.parse(message.content.split("\n\n")[1]);
		assert.equal(args[args.indexOf("--mode") + 1], "json");
		assert.equal(args.at(-1), prompt);
		assert.equal(args[args.indexOf("--model") + 1], model);
		const id = args[args.indexOf("--session-id") + 1];
		assert.match(message.content, new RegExp(`^${label} finished\\. Check its report[^\\n]*:[\\s\\S]*pi --session ${id}\\)$`));
		// Pi was idle, and answers the report without a new prompt
		await until(() => seen.length && !pi.session.isStreaming);
		assert.match(seen[0], /finished\. Check its report/);
		const shown = (expanded: boolean) => plain(pi.runner.getMessageRenderer("subagent")!(message, { expanded } as any, theme)!.render(100));
		assert.match(shown(false)[0], new RegExp(`^● ${label} · done in 0:0\\d$`));
		// The command that opens its session only shows with ctrl+o
		assert.ok(!shown(false).join("\n").includes("pi --session"));
		assert.equal(shown(true).at(-1), `    pi --session ${id}`);
		assert.deepEqual(pi.ui.widget("subagents"), []);
		await pi.dispose();
	});
}

for (const [line, label] of [["/agent explore", "agent explore"], ["/agent --fork try it", 'agent "try it"']]) {
	test(`${line} starts from a copy of this conversation, which has to be saved`, async () => {
		const pi = await startPi({ extensions });
		await pi.command(line);
		assert.deepEqual(pi.ui.notes.at(-1), { message: `${label} starts from this conversation, which isn't saved`, type: "warning" });
		(pi.session.sessionManager as any).getSessionFile = () => "/saved/session.jsonl";
		await pi.command(line);
		const message: any = await until(() => pi.session.messages.find((m: any) => m.customType === "subagent"));
		const args = JSON.parse(message.details.text);
		assert.equal(args[args.indexOf("--fork") + 1], "/saved/session.jsonl");
		await pi.dispose();
	});
}

test("an agent file with broken frontmatter says what's wrong without breaking the other agents", async () => {
	writeFileSync(join(getAgentDir(), "agents", "broken.md"), "---\ndescription: Shrink it: fast\n---\nShrink it.\n");
	const pi = await startPi({ extensions });
	const completions = await pi.runner.getCommand("agent")!.getArgumentCompletions!("");
	assert.deepEqual(completions!.map((item) => item.value).sort(), ["broken", "explore", "review"]);
	await pi.command("/agent broken");
	assert.match(pi.ui.notes.at(-1)!.message, /^broken\.md can't be read: /);
	assert.equal(pi.ui.notes.at(-1)!.type, "error");
	assert.deepEqual(pi.ui.widget("subagents"), []);
	await pi.dispose();
});

test("clicking an agent's line shows what it's doing, and clicking its title closes it again; several agents share a line that unfolds", async () => {
	const pi = await startPi({ extensions });
	await pi.command("/agent review");
	await pi.command("/agent fix the tests");
	const click = (component: any, y: number) => component.handleMouse({ type: "click", button: "left", x: 0, y });
	await until(() => pi.ui.widget("subagents")!.length);
	assert.match(pi.ui.widget("subagents")!.join("\n"), /^▸ 2 agents · 0:0\d · agent review$/);
	click(pi.ui.widgets.get("subagents"), 0);
	assert.match(pi.ui.widget("subagents")!.join("\n"), /^▾ 2 agents · 0:0\d\n {2}agent review · 0:0\d\n {2}agent "fix the tests" · 0:0\d$/);
	click(pi.ui.widgets.get("subagents"), 1);
	const view = await until(() => pi.ui.open && plain(pi.ui.open.component.render(60)));
	assert.match(view[1], /^ ● agent review +running · 0:0\d$/);
	await until(() => plain(pi.ui.open!.component.render(60)).includes("   read src/auth.ts"));
	click(pi.ui.open!.component, 1);
	assert.equal(pi.ui.open, undefined);
	await until(() => pi.session.messages.find((m: any) => m.customType === "subagent"));
	await pi.dispose();
});

test("Pi only gets the agent tool in runs a command or prompt template started", async () => {
	const offered: boolean[] = [];
	const reply = () => {
		offered.push(pi.session.getActiveToolNames().includes("agent"));
		return fauxAssistantMessage("ok");
	};
	const pi = await startPi({ extensions, replies: [reply, reply, reply, reply] });
	await pi.session.prompt("hello");
	await pi.session.prompt("/review the branch");
	await pi.session.prompt("hello again");
	await pi.session.prompt("run the workflow", { source: "extension" });
	assert.deepEqual(offered, [false, true, false, true]);
	await pi.dispose();
});
