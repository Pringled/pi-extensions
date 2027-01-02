# pi-polish

A calm, clean look for [Pi](https://pi.dev) that follows your theme. It folds tool calls, colors diffs and makes tables and code blocks easier to read.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-polish-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-polish-light.gif" alt="pi-polish demo">
</picture>

```bash
pi install npm:pi-polish
```

If you want a theme to go with it, see [pi-ember](../pi-ember).

## What it changes

**Tool calls**

- Shell commands, file reads, searches, web fetches and MCP calls in a row fold into one line, such as `Ran 3 shell commands, read 2 files`. [pi-background](../pi-background) jobs fold in too.
- Click a row to see each command and its output, or press `ctrl+o` to open everything.
- Failed calls are counted at the end of a row, and show in red once you open it. Click `2 failed` to open only those.

**Edits**

- Edits show as green and red diffs that suit your terminal's background. New files show as plain code. Both get syntax highlighting.
- Each change is shown under the function it's in. Long ones are shortened; click one to see all of it.
- Pi is asked to change files with its edit and write tools rather than `sed -i`, so changes show as diffs.

**Replies**

- `❯` marks your messages and the input, and `●` marks Pi's replies.
- Tables get a muted rounded grid with numbers aligned right, and headings and code blocks lose their markdown symbols.

**Status**

- A line in your theme's accent color shows what Pi is doing, the time and the tokens so far.
- After 30 seconds or more, a dim line says how long Pi worked and when it was done.
- Pi starts with a small header that shows the folder, Pi's version and the main keys.

## Settings

Settings go under `polish` in `~/.pi/agent/settings.json`. All of them are optional, and `/reload` applies a change. For example:

```json
{
  "polish": {
    "inputTop": "solid",
    "inputBottom": "solid",
    "codeTheme": "nord"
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

`codeTheme` sets the colors of the code in edits, new files and replies. The default is VS Code's dark or light theme, whichever suits your terminal. It can be:

- one of [Shiki's themes](https://shiki.style/themes), such as `dracula`, `catppuccin-mocha`, `gruvbox-dark-medium` or `tokyo-night`
- the path of a VS Code theme's `.json` file

### Past tool calls

Set `collapsePastToolCalls` to `true` to fold what Pi did in earlier turns into one line, such as `▸ Edited 5 files +16 -11, ran 5 shell commands`. This happens when you send your next message, so the latest changes and all replies stay visible. Click the line to open it again.

## Compatibility

The chat styling (the markers, the status line and markdown) uses Pi's internal UI, so a new Pi release can break that part until pi-polish is updated. Tested with Pi 1.8.

## More extensions

Part of [pi-extensions](https://github.com/Pringled/pi-extensions), a collection of minimal extensions that make Pi nicer to use.

## License

[MIT](LICENSE)
