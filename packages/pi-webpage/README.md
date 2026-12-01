# pi-webpage

Lets [Pi](https://pi.dev) read web pages as markdown, with no API key. It adds one tool, `web_fetch`, which takes a URL and returns the page's main content without the menus, scripts and footers.

```bash
pi install npm:pi-webpage
```

## Usage

Give Pi a URL, or ask about something on a site it knows, for example "check the Mistral OCR pricing". Pi fetches the page and reads it.

- HTML becomes markdown with headings, lists, links, tables and code. Sites that serve markdown themselves (many docs sites do) send that instead.
- Text, markdown and JSON come back as they are. A file on GitHub comes back as its raw text.
- A long page is cut, with the full text saved to a file Pi can read the rest from.

There's no web search. Most of my own searches were for docs, pricing and code on sites I already knew, and many docs sites list their pages in `/llms.txt` or `/sitemap.xml`, so Pi is told to fetch those first when it knows the site but not the page. For GitHub, it uses the `gh` CLI.
