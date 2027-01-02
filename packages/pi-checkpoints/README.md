# pi-checkpoints

Lets you rewind the files [Pi](https://pi.dev) edited along with the conversation. Pi's `/tree` and `/fork` already take you back to any earlier message, but your files stay as they are. With this installed, they offer to put the files back too.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-checkpoints-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-checkpoints-light.gif" alt="pi-checkpoints demo">
</picture>

```bash
pi install npm:pi-checkpoints
```

## Usage

- `/tree` and pick an earlier message: Pi asks whether to restore the files it changed since then. Pick a later message again and they come back, so this works as both undo and redo.
- `/fork` from an earlier message does the same before it starts the new session.

Only changes made with Pi's `edit` and `write` tools are tracked; changes made by shell commands aren't.

### Files you changed yourself

If you changed one of these files after Pi edited it, the dialog marks it, because restoring would discard your change:

```
Restore 2 files?
Put these back to how they were at this point:
  stats.py  (changed since Pi's last edit; restoring discards those changes)
  test_stats.py
```

Choose No to keep your files as they are; the conversation still moves to the point you picked.

## How it works

Before Pi first edits a file in a run, its content is saved, and again once the run is done. The saved versions are kept in `~/.pi/agent/checkpoints`.

## More extensions

Part of [pi-extensions](https://github.com/Pringled/pi-extensions), a collection of minimal extensions that make Pi nicer to use.

## License

[MIT](LICENSE)
