import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ExtensionAPI, formatSize, truncateHead } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const TIMEOUT_MS = 30_000;
const MAX_DOWNLOAD = 10 * 1024 * 1024;
// Some sites turn away clients that don't look like a browser, and others (Wikipedia) the ones that pretend to be one
const BROWSER = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36";
const HONEST = "pi-web-lookup (+https://github.com/pringled/pi-extensions)";

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", copy: "©" };
const decode = (text: string) =>
	text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (whole, code: string) => {
		if (code[0] !== "#") return ENTITIES[code.toLowerCase()] ?? whole;
		const point = Number(code.slice(1).replace(/^x/i, "0x"));
		return point <= 0x10ffff ? String.fromCodePoint(point) : whole;
	});

/** Turns a page's HTML into markdown: the main content's headings, paragraphs, lists, links, tables and code, without menus or scripts. */
export function toMarkdown(html: string, base: string): string {
	// A ">" inside a quoted attribute would end the tag early for the patterns below, so escape it first
	html = html.replace(/<!--[^]*?-->/g, "").replace(/=("[^"]*"|'[^']*')/g, (value) => value.replace(/</g, "&lt;").replace(/>/g, "&gt;"));
	const title = decode(/<title[^>]*>([^]*?)<\/title>/i.exec(html)?.[1]?.trim() ?? "");
	// The page's own main content when it marks it, so menus and footers stay out
	let body = /<main[^>]*>([^]*?)<\/main>/i.exec(html)?.[1] ?? /<article[^>]*>([^]*?)<\/article>/i.exec(html)?.[1] ?? /<body[^>]*>([^]*?)<\/body>/i.exec(html)?.[1] ?? html;
	// Code is kept aside, since the steps below would take out its indentation and what looks like a tag in it
	const blocks: string[] = [];
	body = body
		.replace(/<(script|style|noscript|svg|nav|header|footer|aside|form|iframe|template|button)\b[^]*?<\/\1>/gi, "")
		.replace(/<pre[^>]*>([^]*?)<\/pre>/gi, (_, code: string) => `\n\n\0${blocks.push(decode(code.replace(/<[^>]+>/g, "")).replace(/^\s*\n|\s+$/g, "")) - 1}\0\n\n`)
		.replace(/<h([1-6])[^>]*>([^]*?)<\/h\1>/gi, (_, level: string, text: string) => `\n\n${"#".repeat(Number(level))} ${text.replace(/<[^>]+>/g, "").trim()}\n\n`)
		.replace(/<a\b[^>]*href=(["'])(.*?)\1[^>]*>([^]*?)<\/a>/gi, (_, _quote: string, href: string, text: string) => {
			const label = text.replace(/<[^>]+>/g, "").trim();
			if (!label || href.startsWith("#") || href.startsWith("javascript:")) return label;
			try {
				return `[${label}](${new URL(decode(href), base).href})`;
			} catch {
				return label;
			}
		})
		.replace(/<code[^>]*>([^]*?)<\/code>/gi, (_, code: string) => `\`${code.replace(/<[^>]+>/g, "")}\``)
		.replace(/<(strong|b)\b[^>]*>([^]*?)<\/\1>/gi, "**$2**")
		.replace(/<li[^>]*>/gi, "\n- ")
		.replace(/<\/(td|th)>/gi, " | ")
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<\/?(p|div|section|ul|ol|table|tr|blockquote|dl|dt|dd|figure|h[1-6])\b[^>]*>/gi, "\n\n")
		.replace(/<[^>]+>/g, "");
	const text = decode(body)
		.split("\n")
		.map((line) => line.replace(/[ \t ]+/g, " ").trim())
		.join("\n")
		// A list item whose text sits in its own paragraph
		.replace(/^- *\n+(?!-( |$))/gm, "- ")
		// and one with no text at all
		.replace(/^-$/gm, "")
		.replace(/^(- .*)\n{2,}(?=- )/gm, "$1\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim()
		.replace(/\0(\d+)\0/g, (_, i: string) => `\`\`\`\n${blocks[Number(i)]}\n\`\`\``);
	return title && !text.startsWith(`# ${title}`) ? `# ${title}\n\n${text}` : text;
}

// Some HTML pages declare their charset only in a meta tag. Like browsers, look at the first 1024 bytes.
function htmlCharset(bytes: Buffer): string | undefined {
	// A byte order mark takes precedence over a meta declaration
	if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "utf-8";
	const prefix = bytes.subarray(0, 1024).toString("latin1").replace(/<!--[^]*?(?:-->|$)/g, "");
	for (const [tag] of prefix.matchAll(/<meta\s[^>]*>/gi)) {
		const attrs = new Map<string, string>();
		for (const [, name, double, single, bare] of tag.matchAll(/([a-z_:][-a-z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/gi)) {
			const key = name.toLowerCase();
			if (!attrs.has(key)) attrs.set(key, double ?? single ?? bare ?? "");
		}
		let charset = attrs.get("charset")?.trim();
		if (!charset && attrs.get("http-equiv")?.toLowerCase() === "content-type")
			charset = /charset\s*=\s*["']?([^"';\s]+)/i.exec(attrs.get("content") ?? "")?.[1];
		if (!charset) continue;
		try {
			const encoding = new TextDecoder(charset).encoding;
			// ASCII bytes were enough to read this declaration, so UTF-16 declared here means UTF-8
			return encoding === "utf-16le" || encoding === "utf-16be" ? "utf-8" : encoding;
		} catch {
			// Skip an unknown charset and look for another declaration
		}
	}
	return undefined;
}

// An API answers JSON on one line, which can't be cut by lines, so spread it out
const indented = (json: string) => {
	try {
		return JSON.stringify(JSON.parse(json), null, 1);
	} catch {
		return json;
	}
};

// A sitemap as a plain list of its pages, a fifth of its XML
const sitemap = (xml: string) => [...xml.matchAll(/<loc>\s*([^<]*?)\s*<\/loc>/g)].map((match) => decode(match[1])).join("\n");

// A file on GitHub reads better as its raw text than as the page around it
const rawGitHub = (url: URL) => {
	const blob = url.hostname === "github.com" && /^\/([^/]+\/[^/]+)\/blob\/(.+)$/.exec(url.pathname);
	return blob ? new URL(`https://raw.githubusercontent.com/${blob[1]}/${blob[2]}`) : url;
};

const NO_SEARCH = "There is no web search. When you know the site but not the page, fetch its /llms.txt (an index of its docs pages) or /sitemap.xml first, then the page you need.";
// With a search extension such as pi-web-access as well, search stays for what fetching can't find
const WITH_SEARCH = "Fetch pages on sites you know directly instead of searching: when you know the site but not the page, fetch its /llms.txt (an index of its docs pages) or /sitemap.xml first, then the page you need. Use web_search only for open-ended questions, or when fetching doesn't find it.";

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "web_fetch",
		label: "Fetch",
		description:
			"Fetch a web page and return it as markdown (HTML is converted; text, markdown and JSON come back as they are). Long pages are cut, with the full text saved to a file you can read.",
		promptSnippet: "Fetch a URL and read it as markdown",
		promptGuidelines: [
			NO_SEARCH,
			"For papers and facts, fetch a search API that needs no key, such as api.crossref.org/works?query=..., export.arxiv.org/api/query?search_query=... or en.wikipedia.org/w/api.php?action=query&list=search&srsearch=...&format=json.",
			"Search engines' results pages (Google, DuckDuckGo, Brave, Ecosia, Yahoo) are blocked, so don't fetch them.",
			"For GitHub, use the gh CLI through bash when it's installed; otherwise fetch api.github.com, which needs no key.",
		],
		parameters: Type.Object({ url: Type.String({ description: "The full http(s) URL" }) }),
		async execute(_id, { url: raw }, signal): Promise<{ content: { type: "text"; text: string }[]; details: { url: string; file?: string } }> {
			const url = rawGitHub(new URL(raw));
			const get = (agent: string) =>
				fetch(url, {
					headers: { "user-agent": agent, accept: "text/markdown, text/html;q=0.9, text/plain;q=0.8, */*;q=0.5" },
					redirect: "follow",
					signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS),
				});
			let response = await get(BROWSER);
			if (response.status === 403 || response.status === 429) response = await get(HONEST);
			if (!response.ok) throw new Error(`${response.status} ${response.statusText} from ${url}`);
			const type = response.headers.get("content-type") ?? "";
			if (!/^text\/|json|xml|javascript/.test(type) && type) throw new Error(`${url} is ${type.split(";")[0]}, which can't be read as text`);
			// Counted while it downloads, since a streamed response doesn't say its size up front
			const chunks: Uint8Array[] = [];
			let size = 0;
			for await (const chunk of response.body ?? []) {
				if ((size += chunk.length) > MAX_DOWNLOAD) throw new Error(`${url} is larger than ${formatSize(MAX_DOWNLOAD)}`);
				chunks.push(chunk);
			}
			const bytes = Buffer.concat(chunks);
			const isHtml = /html/.test(type) || (!type && /^\s*<(!doctype|html)/i.test(bytes.subarray(0, 1024).toString("latin1")));
			let decoder: TextDecoder | undefined;
			const headerCharset = /charset="?([^";\s]+)/i.exec(type)?.[1];
			try {
				if (headerCharset) decoder = new TextDecoder(headerCharset);
			} catch {
				// A charset that doesn't exist is ignored
			}
			if (!decoder) {
				const metaCharset = isHtml ? htmlCharset(bytes) : undefined;
				decoder = new TextDecoder(metaCharset ?? "utf-8");
			}
			const body = decoder.decode(bytes);
			const html = /html/.test(type) || (!type && /^\s*<(!doctype|html)/i.test(body));
			const text = html ? toMarkdown(body, response.url) : /json/.test(type) ? indented(body) : /<(urlset|sitemapindex)\b/.test(body) ? sitemap(body) : body;
			const cut = truncateHead(text);
			// A first line longer than the whole limit, such as minified code, is cut within the line
			if (cut.firstLineExceedsLimit) cut.content = text.slice(0, cut.maxBytes);
			if (!cut.truncated) return { content: [{ type: "text", text: text || `(the page has no text${html ? "; it probably needs JavaScript to show its content" : ""})` }], details: { url: response.url } };
			const file = join(mkdtempSync(join(tmpdir(), "pi-web-lookup-")), "page.md");
			writeFileSync(file, text);
			const note = `\n\n[Cut at ${cut.outputLines} of ${cut.totalLines} lines (${formatSize(cut.totalBytes)}). The full page is in ${file}; read it from line ${cut.outputLines + 1} for the rest.]`;
			return { content: [{ type: "text", text: cut.content + note }], details: { url: response.url, file } };
		},
	});

	pi.on("before_agent_start", async (event) => {
		const guidelines = event.systemPromptOptions.toolGuidelines;
		// Registered is enough: pi-web-access keeps web_search off until Pi asks for it with web_enable
		if (guidelines.web_fetch && pi.getAllTools().some((tool) => tool.name === "web_search")) guidelines.web_fetch = guidelines.web_fetch.map((line) => (line === NO_SEARCH ? WITH_SEARCH : line));
	});
}
