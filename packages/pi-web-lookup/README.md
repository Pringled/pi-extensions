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

## Why no search

Most of my own searches were for docs, pricing, papers and code on sites I could already name. Many docs sites list their pages in `/llms.txt` or `/sitemap.xml`, so Pi fetches those first when it knows the site but not the page, papers and facts come from Crossref, arXiv and Wikipedia, and GitHub from the `gh` CLI.

I checked this on 60 of my past searches: Pi with only `web_fetch` gave the same answer as the original web search for 6 in 10, and part of it for most of the rest. What it can't do is open-ended discovery (what's out there for X, news, blog posts) and pages that need JavaScript to show anything.
