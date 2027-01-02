import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall, startPi } from "../../../test/harness.mts";

const extensions = ["packages/pi-web-lookup/extensions/web-lookup.ts"];
const latinPage = (head: string) => Buffer.from("<html><head>" + head + "</head><body><p>café</p></body></html>", "latin1");
const encoded: Record<string, [string, Buffer]> = {
	"/meta": ["text/html", latinPage('<meta charset="ISO-8859-1">')],
	"/meta-equiv": ["text/html; charset=unknown", latinPage("<meta http-equiv='Content-Type' content='text/html; charset=windows-1252'>")],
	"/meta-untyped": ["", latinPage("<meta charset=windows-1252>")],
	"/meta-header": ["text/html; charset=utf-8", Buffer.from("<html><head><meta charset=windows-1252></head><body><p>café</p></body></html>")],
	"/meta-comment": ["text/html", Buffer.from("<html><head><!-- <meta charset=windows-1252> --></head><body><p>café</p></body></html>")],
	"/meta-text": ["text/plain", Buffer.from("<meta charset=windows-1252> café")],
};

const pages: Record<string, [string, string]> = {
	"/page": [
		"text/html",
		`<html><head><title>Docs</title><script>track()</script></head><body><nav><a href="/">Home</a></nav><main><h2>Install</h2><p>Run <code>pi install</code> &amp; <a href="/next">read on</a>.</p><ul><li><p>one</p></li><li></li><li>two</li></ul><pre><code>
  def a():


    return List&lt;T&gt;
</code></pre></main><footer>©</footer></body></html>`,
	],
	"/odd": ["text/html", "<p>&#65; &#999999999; <a href='/next?x=1>0'>read on</a></p>"],
	"/notes.md": ["text/markdown", "# Notes\n\nPlain text comes back as it is."],
	"/long": ["text/plain", Array.from({ length: 3000 }, (_, i) => `line ${i + 1}`).join("\n")],
	"/file.pdf": ["application/pdf", "%PDF-1.7"],
	"/sitemap.xml": ["application/xml", `<?xml version="1.0"?><urlset><url><loc>https://a.dev/</loc></url><url>\n<loc>https://a.dev/docs</loc></url></urlset>`],
	// Bigger than the cut limit, all on one line, like a search API's answer
	"/api.json": ["application/json", JSON.stringify({ items: Array.from({ length: 2000 }, (_, i) => ({ title: `paper ${i}` })) })],
};

async function fetchPage(path: string) {
	const server = createServer((req, res) => {
		if (req.url === "/latin1") return res.writeHead(200, { "content-type": "text/plain; charset=ISO-8859-1" }).end(Buffer.from("café", "latin1"));
		if (req.url && req.url in encoded) {
			const [type, body] = encoded[req.url];
			return res.writeHead(200, type ? { "content-type": type } : {}).end(body);
		}
		// Streamed without a content-length, so only counting while it downloads catches it
		if (req.url === "/huge") {
			res.writeHead(200, { "content-type": "text/plain" });
			for (let i = 0; i < 11; i++) res.write("x".repeat(1024 * 1024));
			return res.end();
		}
		// Like Wikipedia, which turns away clients that pretend to be a browser
		if (req.url === "/wiki" && req.headers["user-agent"]?.startsWith("Mozilla")) return res.writeHead(429).end();
		const page = req.url === "/wiki" ? pages["/notes.md"] : pages[req.url ?? ""];
		res.writeHead(page ? 200 : 404, { "content-type": page?.[0] ?? "text/plain" }).end(page?.[1] ?? "missing");
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const url = `http://127.0.0.1:${(server.address() as { port: number }).port}${path}`;
	const pi = await startPi({ extensions, replies: [fauxAssistantMessage(fauxToolCall("web_fetch", { url })), fauxAssistantMessage("Done.")] });
	await pi.session.prompt("read it");
	const result = pi.session.messages.find((m: any) => m.role === "toolResult") as any;
	await pi.dispose();
	server.close();
	return { text: result.content.map((c: any) => c.text).join(""), isError: result.isError, details: result.details, url };
}

test("an HTML page comes back as markdown of its main content, without menus or scripts", async () => {
	const { text, url } = await fetchPage("/page");
	const base = url.replace("/page", "");
	assert.equal(text, `# Docs\n\n## Install\n\nRun \`pi install\` & [read on](${base}/next).\n\n- one\n- two\n\n\`\`\`\n  def a():\n\n\n    return List<T>\n\`\`\``);
});

for (const [path, expected] of [
	["/odd", /^A &#999999999; \[read on\]\(http.*\/next\?x=1%3E0\)$/],
	["/latin1", /^café$/],
	["/notes.md", /^# Notes\n\nPlain text comes back as it is\.$/],
	["/file.pdf", /is application\/pdf, which can't be read as text/],
	["/missing", /^404 Not Found/],
	["/sitemap.xml", /^https:\/\/a\.dev\/\nhttps:\/\/a\.dev\/docs$/],
	["/wiki", /^# Notes/],
	["/huge", /is larger than 10/],
	["/api.json", /^\{\n "items": \[\n  \{\n   "title": "paper 0"\n  \},[^]*\[Cut at/],
] as const) {
	test(`${path} comes back as ${expected}`, async () => {
		assert.match((await fetchPage(path)).text, expected);
	});
}

for (const [path, expected] of [
	["/meta", "café"],
	["/meta-equiv", "café"],
	["/meta-untyped", "café"],
	["/meta-header", "café"],
	["/meta-comment", "café"],
	["/meta-text", "<meta charset=windows-1252> café"],
] as const) {
	test(path + " is read with the charset the server or the page declares", async () => {
		assert.equal((await fetchPage(path)).text, expected);
	});
}

test("a long page is cut, with the whole page saved to a file to read the rest from", async () => {
	const { text, details } = await fetchPage("/long");
	assert.match(text, /^line 1\n[^]*\nline 2000\n\n\[Cut at 2000 of 3000 lines [^\]]*read it from line 2001 for the rest\.\]$/);
	assert.equal(readFileSync(details.file, "utf8"), pages["/long"][1]);
});

// Another extension's search tool, kept off until it's needed, as pi-web-access does
const search = join(mkdtempSync(join(tmpdir(), "search-")), "search.ts");
writeFileSync(
	search,
	`export default (pi) => {
	pi.registerTool({ name: "web_search", label: "Search", description: "Search the web", parameters: { type: "object", properties: {} }, execute: async () => ({ content: [] }) });
	pi.on("session_start", () => pi.setActiveTools(pi.getActiveTools().filter((name) => name !== "web_search")));
};`,
);

for (const [withSearch, shown, hidden] of [[false, "There is no web search.", "Use web_search only"], [true, "Use web_search only for open-ended questions", "There is no web search."]] as const) {
	test(`${withSearch ? "with" : "without"} a web_search tool, Pi is told ${withSearch ? "to search only when fetching can't find it" : "there's no search"}`, async () => {
		let prompt = "";
		// The system prompt travels in the request's messages
		const reply = (context: any) => ((prompt = JSON.stringify(context.messages)), fauxAssistantMessage("Hi."));
		const pi = await startPi({ extensions: withSearch ? [...extensions, search] : extensions, replies: [reply] });
		await pi.session.prompt("hi");
		assert.ok(prompt.includes(shown));
		assert.ok(!prompt.includes(hidden));
		await pi.dispose();
	});
}
