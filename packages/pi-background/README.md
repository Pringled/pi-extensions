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
- Running jobs show above the input, for example `⏵ bg1 python3 train.py · 4m12s · epoch 3/10 loss 0.41`. Click one or run `/bg` to see and scroll its live output (double-tap `x` or run `/bg kill <id>` to stop a running job, `←` to go back to the job list). A job that has been silent for 10 minutes is flagged, so a stuck one stands out, and Pi is woken to check on it.
- A job that prints nothing and uses no CPU (across its whole process tree) for 15 minutes is hung: it is killed with its process group, and Pi is woken with `bg6 hung (no output and no CPU for 15 min), killed; log: <path>` instead of waiting for it for good.
- If Pi dies (a crash, `kill -9`, an out-of-memory kill), jobs started with `bg_run` keep running: each job's shell writes its own log, pid and exit code, and the session keeps a record of its jobs in `~/.pi/agent/background/`. When Pi starts again in that session it wakes the model with every job that ended meanwhile (`bg15 ended while Pi was down, exit 0`), and follows the ones that still run, `wake_on` included. Jobs Pi itself stopped when it shut down are reported the same way, without a turn after `/reload`. This needs macOS or Linux.
- Pi can wait for a specific line, such as a dev server's `listening on`, without checking again and again.
- Jobs started together are reported together, so Pi answers once when the last one finishes instead of after each.
- A shell command still running after 2 minutes moves to the background by itself, so it never holds up the turn. `ctrl+b` moves one sooner.
- In `pi -p` and `--mode json`, Pi waits for running jobs and reads their results before it exits. `--mode rpc` waits too when the process that starts it sets `PI_BACKGROUND_SETTLE_WAIT=1`, for hosts such as Open WebUI that end the turn on the first settle.

Pi decides when a job belongs in the background, and you can also ask, for example "run the tests in the background and tell me when they're done".

## Settings

The running jobs line has three levels. Set one in `~/.pi/agent/settings.json`, for example `"background": { "jobs": "compact" }`.

| `jobs` | What it shows |
| --- | --- |
| `full` (default) | `⏵ bg1 python3 train.py · 4m12s · epoch 3/10 loss 0.41` |
| `compact` | `⏵ bg1 python3 train.py · 4m12s` |
| `off` | Nothing |

In `pi -p` and `--mode json`, Pi waits up to 30 minutes for running jobs. Change it with `"background": { "exitWait": 120 }` (in minutes), or `0` for no limit.

A hung job is killed after 15 minutes of no output and no CPU use. Change it with `"background": { "stall": 30 }` (in minutes), or `0` to never kill a quiet job. Jobs started with `wake_on`, such as a dev server, are left alone. A job that waits quietly for something far away, such as a long `ssh` or HTTP call, uses no CPU either, so give it `0` or a longer time. Starting a process counts as work, so a loop that polls with `sleep` isn't killed. It needs `ps`, so it applies on macOS and Linux.

The shortcut that moves a running command to the background is `ctrl+b`. Change it with `"background": { "key": "alt+b" }` (for example when tmux uses `ctrl+b`), or `"off"` to disable it.

## Tools

Pi gets three tools for this: `bg_run` starts a job, `bg_status` shows how it's doing and its latest output, and `bg_kill` stops it. Jobs run with the same environment and sandbox as Pi's own shell commands, and stop when you close Pi.

## License

MIT
