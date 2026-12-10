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

- Shell commands, file reads, searches, web fetches and MCP calls in a row fold into one line, such as `Ran 3 shell commands, read 2 files`. Click a row (or press `ctrl+o` for all of them) to see each command and its output.
- Edits and new files show as diffs with syntax highlighting, in your Pi theme's colors.
- A dot shows each tool's state: pulsing while it runs, grey when done, red when it failed, green for edits.
- An orange status line shows what Pi is doing, the time and the tokens so far, and a dim line says how long it worked when it's done.
- `❯` marks your messages and `●` marks Pi's replies.
- Tables in Pi's replies drop the grid: a bold header over a rule, a faint shade on every other row, and numbers that stay whole and line up on the right. `###` headings lose their hashes, and code blocks their ``` fences.
- Pi is asked to change files with its edit and write tools rather than `sed -i`, so changes show as diffs.

## Compatibility

The chat styling (the markers, the status line, tables, headings and code blocks) uses Pi's internal UI, so a new Pi release can break that part until pi-polish is updated. Tested with Pi 1.4.

## License

MIT
