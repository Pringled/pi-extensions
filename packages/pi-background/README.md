# pi-background

Lets [Pi](https://pi.dev) run long commands in the background instead of waiting on them. Pi starts the job, carries on or hands back to you, and gets a message when the job finishes or prints something it's waiting for.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-background-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-background-light.gif" alt="pi-background demo">
</picture>

```bash
pi install npm:pi-background
```

## Features

- Long commands like downloads, builds, test suites and training runs run in the background, and Pi gets the exit code and the end of the output when they finish.
- Running jobs show above the input, for example `train model  bg1 · epoch 3/10 loss 0.41  4m12s`, and several jobs fold into one line that a click unfolds. Click a job to see and scroll its live output, or run `/bg` for a list of all jobs with what each last printed. Double-tap `x` in either, or run `/bg kill <id>`, to stop a running job, and press `←` to go from a job to the list. A job that has been silent for 10 minutes is flagged, so a stuck one stands out, and Pi is woken to check on it.
- A job that prints a counter, such as `encoded 300/2000`, `epoch 2/4 step 100/400` or `45%`, shows the time it has left at the pace it has kept so far (`· ~4m left`), once it has made enough progress to measure.
- With Pi's `"terminal": { "showTerminalProgress": true }` setting, the terminal tab shows that progress as a bar while Pi waits for you, in terminals that support it such as Ghostty and Windows Terminal.
- Pi can wait for a specific line, such as a dev server's `listening on`, without checking again and again.
- Jobs started together are reported together, so Pi answers once when the last one finishes instead of after each.
- Jobs keep running through `/reload`, so you can update or change extensions without losing them. Quitting Pi or switching sessions stops them.
- A shell command still running after 2 minutes moves to the background by itself, so it never holds up the turn. `ctrl+b` moves one sooner.
- In `pi -p` and `--mode json`, Pi waits for running jobs and reads their results before it exits. `--mode rpc` and the TUI wait too when the process that starts Pi sets `PI_BACKGROUND_SETTLE_WAIT=1`, for hosts that end the turn on the first settle, such as Open WebUI or a subagent extension that runs each agent in a terminal tab. Set it only for the Pi the host starts: exported from your shell profile, it makes your own chat wait for every job too.

Pi decides when a job belongs in the background, and you can also ask, for example "run the tests in the background and tell me when they're done".

## Settings

The running jobs line has three levels. Set one in `~/.pi/agent/settings.json`, for example `"background": { "jobs": "compact" }`.

| `jobs` | What it shows |
| --- | --- |
| `full` (default) | `train model  bg1 · epoch 3/10 loss 0.41  4m12s` |
| `compact` | `train model  bg1  4m12s` |
| `off` | Nothing |

In `pi -p` and `--mode json`, Pi waits up to 30 minutes for running jobs. Change it with `"background": { "exitWait": 120 }` (in minutes), or `0` for no limit.

The shortcut that moves a running command to the background is `ctrl+b`. Change it with `"background": { "key": "alt+b" }` (for example when tmux uses `ctrl+b`), or `"off"` to disable it.

## Tools

Pi gets three tools for this: `bg_run` starts a job, `bg_status` shows how it's doing and its latest output, and `bg_kill` stops it. Jobs run with the same environment and sandbox as Pi's own shell commands, and stop when you close Pi.

## License

MIT
