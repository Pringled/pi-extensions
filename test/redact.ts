import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Takes every tool result out of the conversation at the end of the turn, as an extension that hides secrets from the model does
export default (pi: ExtensionAPI) =>
	pi.on("turn_end", async (event) => ({
		entries: [...event.entries, ...event.toolResultEntryIds.map((targetId) => ({ type: "context_edit" as const, targetId, replacement: { content: "[redacted]" } }))],
	}));
