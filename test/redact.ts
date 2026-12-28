import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Replaces the result of every read with a context edit at the end of the turn, as an extension that keeps secrets from the model does
export default (pi: ExtensionAPI) =>
	pi.on("turn_end", async (event) => {
		const edits = event.toolResults.flatMap((result, i) =>
			result.toolName === "read" ? [{ type: "context_edit" as const, targetId: event.toolResultEntryIds[i], replacement: { content: "[redacted]" } }] : [],
		);
		return { entries: [...event.entries, ...edits] };
	});
