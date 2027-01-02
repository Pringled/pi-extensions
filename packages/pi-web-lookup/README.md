# pi-web-lookup

Lets [Pi](https://pi.dev) look up docs, prices, papers and code without an API key. Pi fetches pages directly rather than running a general web search.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-web-lookup-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-web-lookup-light.gif" alt="pi-web-lookup demo">
</picture>

```bash
pi install npm:pi-web-lookup
```

## Usage

Give Pi a URL, or ask it to look something up, for example:

- "what does GPT-5 cost per million tokens?"
- "find the paper that introduced LoRA"
- "how do I configure hooks in Claude Code?"

The `web_fetch` tool takes a URL and returns the page's main content as Markdown, without menus, scripts or footers. Text, JSON and GitHub files come back as they are. For long pages, Pi gets the start of the page and a file with the full text.

### What it can't do

It covers most day-to-day lookups, but not broad, open-ended questions such as comparisons, news and blog posts. For those you need a search extension with an API key, such as [pi-web-access](https://www.npmjs.com/package/pi-web-access). Sites that require JavaScript or a login don't work either.

## How it works

Most searches are for docs, pricing, papers and code on sites the model already knows. When Pi knows the site but not the page, it looks at the site's own list of pages first (`/llms.txt` or `/sitemap.xml`). Papers and facts come from Crossref, arXiv and Wikipedia, and code from GitHub, none of which need a key.

## More extensions

Part of [pi-extensions](https://github.com/Pringled/pi-extensions), a collection of minimal extensions that make Pi nicer to use.

## License

[MIT](LICENSE)
