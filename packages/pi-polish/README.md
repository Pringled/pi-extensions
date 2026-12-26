# pi-polish

Makes [Pi](https://pi.dev)'s output look like Claude Code's: tool calls fold into short summary lines, and edits show as colored diffs.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-polish-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-polish-light.gif" alt="pi-polish demo">
</picture>

```bash
pi install npm:pi-polish
```

## Features

- Shell commands, file reads, searches, web fetches, MCP calls and [pi-background](../pi-background) jobs in a row fold into one line, such as `Ran 3 shell commands, read 2 files, started 1 background job`. Click a row (or press `ctrl+o` for all of them) to see each command and its output.
- Edits and new files show as diffs with syntax highlighting, in a green and red that suit your terminal's background.
- A dot shows each tool's state: pulsing while it runs, grey when done, red when it failed, green for edits.
- A status line in your theme's accent color shows what Pi is doing, the time and the tokens so far, and a dim line says how long it worked when it's done.
- `❯` marks your messages and `●` marks Pi's replies.
- Tables in Pi's replies get a muted rounded grid with numbers aligned right, and headings and code blocks lose their markdown symbols, so they're easier to read.
- Pi is asked to change files with its edit and write tools rather than `sed -i`, so changes show as diffs.

## Settings

The code in edits uses VS Code's default colors. Pick another theme in `~/.pi/agent/settings.json`, for example `"polish": { "codeTheme": "nord" }`. You can use any of [Shiki's themes](https://shiki.style/themes), such as `dracula`, `catppuccin-mocha`, `gruvbox-dark-medium` or `tokyo-night`, or the path of a VS Code theme's `.json` file.

Prefer something calmer than Claude Code's look? Set `"polish": { "look": "line" }`, or try the looks in a running session with `/look`:

- `line`: a thin line above the input that fades from your theme's accent color, and a small bar and soft background for your messages.
- `box`: a rounded input box, and your messages on a soft panel.
- `panel`: your messages in bold, and the input on a soft panel.

In all three, dots are grey, tables have no grid, and [pi-context-bar](../pi-context-bar), [pi-tasklist](../pi-tasklist) and [pi-background](../pi-background) take one quiet line each.

## Compatibility

The chat styling (the markers, the status line and markdown) uses Pi's internal UI, so a new Pi release can break that part until pi-polish is updated. Tested with Pi 1.4.

## License

MIT
