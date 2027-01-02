# pi-compress

Background compaction for [Pi](https://pi.dev), so you can keep working without waiting for a summary. Pi can look up details the summary left out.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-compress-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-compress-light.gif" alt="pi-compress demo">
</picture>

```bash
pi install npm:pi-compress
```

## Usage

There's nothing to set up. Pi compacts when it normally would, with your own compaction settings, and `/compact` works as before, including any instructions you give it.

Pi can also search the part of the session that was summarized away, with a tool called `recall`. When it needs an exact path, ID, number or error message that isn't in the summary, it looks it up instead of guessing. You can also just ask, for example "what was the error we got on the first deploy?".

## How it works

When the context is almost full, Pi writes the summary while it keeps working, so it's ready by the time it's needed. Besides the usual sections, it records what was tried and failed, why decisions were made, and your instructions close to your own words.

The next compaction keeps that summary and only adds what's new, so details from early in a session don't fade a little every time. Once it gets too big, everything is summarized again.

`recall` runs on your machine with [Shimmer](https://huggingface.co/minishlab/shimmer), a small search model that ships with the package. If anything goes wrong, Pi's own compaction takes over.

## More extensions

Part of [pi-extensions](https://github.com/Pringled/pi-extensions), a collection of minimal extensions that make Pi nicer to use.

## License

[MIT](LICENSE)
