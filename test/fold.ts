import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Drops the first message of every request, as an extension that folds the context does
export default (pi: ExtensionAPI) => pi.on("context", async (event) => ({ messages: event.messages.slice(1) }));
