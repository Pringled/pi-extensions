# pi-web-lookup

Lets [Pi](https://pi.dev) look things up on the web with no search API key. It adds one tool, `web_fetch`, which takes a URL and returns the page's main content as markdown, without the menus, scripts and footers. Pi finds the right page through the site's own index or a search API that needs no key, such as Crossref, arXiv or Wikipedia.

```bash
pi install npm:pi-web-lookup
```

## Usage

Give Pi a URL, or ask about something on a site it knows, for example "check the Mistral OCR pricing". Pi fetches the page and reads it.

- HTML becomes markdown with headings, lists, links, tables and code. Sites that serve markdown themselves (many docs sites do) send that instead.
- Text and markdown come back as they are, JSON indented and a sitemap as a list of its pages. A file on GitHub comes back as its raw text.
- A long page is cut, with the full text saved to a file Pi can read the rest from.

## How it finds pages

Most searches are for docs, pricing, papers and code on sites the model already knows. Many docs sites list their pages in `/llms.txt` or `/sitemap.xml`, so Pi fetches those first when it knows the site but not the page. Papers and facts come from Crossref, arXiv and Wikipedia, which need no key, and GitHub from the `gh` CLI.

The main benefit is that you don't need an API key, which [pi-web-access](https://www.npmjs.com/package/pi-web-access) and other search packages do, for search APIs such as OpenAI, Brave, Exa or Tavily. For broad, open-ended questions (what's out there for X, news, blog posts) you still need one of those, but for most lookups this gets you most of the way without a key.
