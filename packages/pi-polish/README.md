# pi-polish

A calm, clean look for [Pi](https://pi.dev) that follows your theme: folded tool calls, colored diffs, cleaner tables and code blocks, and a simpler input and start screen. If you want a theme to go with it, see [pi-ember](../pi-ember).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-polish-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-polish-light.gif" alt="pi-polish demo">
</picture>

```bash
pi install npm:pi-polish
```

## Features

- Shell commands, file reads, searches, web fetches, MCP calls and [pi-background](../pi-background) jobs in a row fold into one line, such as `Ran 3 shell commands, read 2 files, started 1 background job`. Click a row (or press `ctrl+o` for all of them) to see each command and its output.
- Edits show as diffs in a green and red that suit your terminal's background, and new files as plain code, both with syntax highlighting. Each change is shown under the function it's in, and long ones are shortened; click one to see all of it.
- A red dot marks tool calls that failed. Click `2 failed` to open only those.
- A status line in your theme's accent color shows what Pi is doing, the time and the tokens so far, and after 30 seconds or more, a dim line says how long it worked and when it was done. `ctrl+o` shows the times of shorter runs and of tool calls too.
- `❯` marks your messages and the input, and `●` marks Pi's replies.
- Pi starts with a small header that shows the folder, Pi's version and the main keys.
- Tables in Pi's replies get a muted rounded grid with numbers aligned right, and headings and code blocks lose their markdown symbols, so they're easier to read.
- Pi is asked to change files with its edit and write tools rather than `sed -i`, so changes show as diffs.

## Settings

Settings go under `polish` in `~/.pi/agent/settings.json`. All of them are optional, and `/reload` applies a change. For example:

```json
{
  "polish": {
    "inputTop": "solid",
    "inputBottom": "solid",
    "codeTheme": "nord",
    "toolCalls": "open"
  }
}
```

### Input lines

`inputTop` and `inputBottom` set the lines above and below the input. Set both to `solid` to get Pi's own look back.

| Value | What it shows |
| --- | --- |
| `fade` (default for `inputTop`) | A line in your theme's accent color that fades out |
| `solid` | Pi's own line, in the color of the thinking level |
| `none` (default for `inputBottom`) | No line |

### Code theme

`codeTheme` sets the colors of the code in edits and new files. The default is VS Code's dark or light theme, whichever suits your terminal. It can be:

- one of [Shiki's themes](https://shiki.style/themes), such as `dracula`, `catppuccin-mocha`, `gruvbox-dark-medium` or `tokyo-night`
- the path of a VS Code theme's `.json` file

### Tool calls

`toolCalls` sets how shell commands, file reads and other calls that fold into one line first show. Either way, a click opens or folds them.

| Value | What it shows |
| --- | --- |
| `folded` (default) | One line for all calls in a row |
| `open` | Each call with its output |

## Compatibility

The chat styling (the markers, the status line and markdown) uses Pi's internal UI, so a new Pi release can break that part until pi-polish is updated. Tested with Pi 1.8.

## License

MIT
