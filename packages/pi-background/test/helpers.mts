import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall, plain, type PiOptions, startPi, theme } from "../../../test/harness.mts";

export const extensions = ["packages/pi-background/extensions/background.ts"];
export const text = (message: any) => (typeof message.content === "string" ? message.content : message.content.map((c: any) => c.text ?? "").join(""));
export const last = (pi: { session: any }, role: string) => pi.session.messages.filter((m: any) => m.role === role).at(-1);
// How a report shows in the chat, collapsed
export const shown = (pi: { runner: any }, message: any) => plain(pi.runner.getMessageRenderer("background-job")!(message, { expanded: false } as any, theme)!.render(100));

/** A session whose model starts the command with bg_run and then answers each message with the given replies. */
// Relative paths and a shebang, so the same command runs in Git Bash on Windows
export async function bgRun(command: string, replies: string[], { wake_on, ...options }: Partial<PiOptions> & { wake_on?: string } = {}) {
	const pi = await startPi({ extensions, ...options });
	mkdirSync(join(pi.cwd, "scripts"));
	writeFileSync(join(pi.cwd, "scripts/job.sh"), "#!/bin/sh\necho step 1\nsleep 1\necho finished\n");
	chmodSync(join(pi.cwd, "scripts/job.sh"), 0o755);
	pi.faux.setResponses([fauxAssistantMessage(fauxToolCall("bg_run", { command, ...(wake_on && { wake_on }) })), ...replies.map((reply) => fauxAssistantMessage(reply))]);
	return pi;
}
