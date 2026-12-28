# pi-checkpoints

See what [Pi](https://pi.dev) changed, and rewind it along with the conversation.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-checkpoints-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-checkpoints-light.gif" alt="pi-checkpoints demo">
</picture>

```bash
pi install npm:pi-checkpoints
```

## Usage

### See what changed

Press `alt+c` or run `/changes` to see what Pi changed since your last message, as one diff per file. However often Pi edited a file, you only see the end result.

- `←` goes back further, to everything since the message before that and so on, for example to look over your work before a commit. `→` comes forward again.
- Click a file or press `enter` on it to open or fold its diff.
- With [pi-context-bar](../pi-context-bar), the number of changed files is at the end of its line when there's room. Click it to open the view.
- With [pi-polish](../pi-polish), the diffs look the same as in the conversation.

It works for sessions from before you updated too, as long as pi-checkpoints was installed.

### Rewind

Pi's `/tree` and `/fork` already take you back to any earlier message, but your files stay as they are. With this installed, they offer to put the files back too.

- `/tree` and pick an earlier message: Pi asks whether to restore the files it changed since then. Pick a later message again, even on a branch you left, and they come back, so this works as both undo and redo.
- `/fork` from an earlier message does the same before it starts the new session.

## How it works

Before Pi first edits or writes a file in a run, the file's content is saved, and again once the run is done. Each saved version is kept once under `~/.pi/agent/checkpoints`, and the session keeps track of which files each run changed. Undoing a new file also removes the folders Pi made for it, as long as they're empty.

Only changes made with Pi's `edit` and `write` tools are tracked; changes made by shell commands aren't.

If you changed one of these files yourself after Pi edited it, by hand or with a shell command, the dialog marks it, because restoring would discard your change:

```
Restore 2 files?
Put these back to how they were at this point:
  stats.py  (changed since Pi's last edit; restoring discards those changes)
  test_stats.py
```

Choose No to keep your files as they are; the conversation still moves to the point you picked.

## License

MIT
