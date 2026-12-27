# pi-polish

A calm, clean look for [Pi](https://pi.dev) that follows your theme: folded tool calls, colored diffs, cleaner tables and code blocks, and a simpler input and start screen.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-polish-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-polish-light.gif" alt="pi-polish demo">
</picture>

```bash
pi install npm:pi-polish
```

## Features

- Shell commands, file reads, searches, web fetches, MCP calls and [pi-background](../pi-background) jobs in a row fold into one line, such as `Ran 3 shell commands, read 2 files, started 1 background job`. Click a row (or press `ctrl+o` for all of them) to see each command and its output.
- Edits show as diffs in a green and red that suit your terminal's background, and new files as plain code, both with syntax highlighting.
- A red dot marks tool calls that failed, and the time a group of calls took is at the right.
- A status line in your theme's accent color shows what Pi is doing, the time and the tokens so far, and a dim line says how long it worked when it's done.
- `❯` marks your messages and the input, and `●` marks Pi's replies.
- Pi starts with a small header that shows the folder, Pi's version and the main keys.
- Tables in Pi's replies get a muted rounded grid with numbers aligned right, and headings and code blocks lose their markdown symbols, so they're easier to read.
- Pi is asked to change files with its edit and write tools rather than `sed -i`, so changes show as diffs.

## Theme

pi-polish comes with a dark theme of its own, `ember`. Pick it under Theme in `/settings`. It's made for a slate background, which you set in your terminal; in Ghostty:

```
background = #212733
foreground = #D9D7CE
cursor-color = #EFAF83
selection-background = #524446
selection-foreground = #FFF9F2
```

## Settings

The code in edits uses VS Code's default colors. Pick another theme in `~/.pi/agent/settings.json`, for example `"polish": { "codeTheme": "nord" }`. You can use any of [Shiki's themes](https://shiki.style/themes), such as `dracula`, `catppuccin-mocha`, `gruvbox-dark-medium` or `tokyo-night`, or the path of a VS Code theme's `.json` file.

## Compatibility

The chat styling (the markers, the status line and markdown) uses Pi's internal UI, so a new Pi release can break that part until pi-polish is updated. Tested with Pi 1.8.

## License

MIT
