# pi-compress

Compaction for [Pi](https://pi.dev) without the wait, made for long sessions. The summary is written in the background before Pi needs it, keeps more of what happened, and Pi can look up anything it left out.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-compress-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-compress-light.gif" alt="pi-compress demo">
</picture>

```bash
pi install npm:pi-compress
```

## Usage

There's nothing to set up. Pi compacts when it normally would, with your own compaction settings, and `/compact` works as before, including any instructions you give it.

Pi also gets a `recall` tool, which searches the part of the session that was summarized away. When it needs an exact path, ID, number or error message that isn't in the summary, it can look it up instead of guessing. You can also just ask, for example "what was the error we got on the first deploy?".

## How it works

When the context gets close to Pi's compaction threshold, the summary is written while Pi keeps working. The request continues the conversation Pi already sent, so nearly all of it comes from the prompt cache.

Later compactions only summarize what's new and keep the earlier summary, so details from early in a session don't fade a little every time. Once that summary gets too big, everything is summarized again. Next to Pi's usual sections, it also records what was tried and failed, what Pi found, the decisions and why they were made, and your instructions close to your own words.

`recall` runs locally with [Shimmer](https://huggingface.co/minishlab/shimmer), a small search model that ships with the package. If anything goes wrong, Pi's own compaction takes over.

## License

MIT
