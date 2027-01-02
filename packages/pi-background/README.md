# pi-background

Run long commands in the background while you keep working with [Pi](https://pi.dev). Pi gets a message when a job finishes or prints a line it's waiting for.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-background-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-background-light.gif" alt="pi-background demo">
</picture>

```bash
pi install npm:pi-background
```

## Usage

Pi decides when something belongs in the background, such as a download, build, test suite or training run. You can also ask, for example "run the tests in the background and tell me when they're done". When a job finishes, Pi gets its exit code and the end of its output.

A shell command that's still running after 2 minutes moves to the background by itself. Press `ctrl+b` to move it sooner.

### Following jobs

Running jobs show above the input:

```
▸ train model  bg1 · epoch 3/10 loss 0.41                    4m12s · ~9m left
```

- Click a job to see and scroll its live output. Several jobs share one line, which a click unfolds.
- `/bg` lists all jobs with what each last printed.
- The time left shows for jobs that print a counter, such as `encoded 300/2000`, `epoch 2/4` or `45%`.
- A job that has been silent for 10 minutes is flagged, and Pi is woken to check on it.

### Stopping jobs

Double-tap `x` in a job's output or in the `/bg` list, or run `/bg kill <id>`. Quitting Pi or switching sessions stops all jobs, and `/reload` keeps them running.

### Waiting for jobs

- Pi can wait for a specific line, such as a dev server's `listening on`, without checking again and again.
- Jobs started together are reported together, so Pi answers once when the last one finishes.
- If you switch to another branch with `/tree`, a job's result waits until you're back on the branch that started it.
- In `pi -p` and `--mode json`, Pi waits for running jobs and reads their results before it exits.

## Settings

Settings go under `background` in `~/.pi/agent/settings.json`. All of them are optional. For example:

```json
{
  "background": {
    "jobs": "compact",
    "key": "alt+b",
    "exitWait": 120
  }
}
```

| Setting | Default | What it does |
| --- | --- | --- |
| `jobs` | `full` | How much the jobs line shows. `compact` leaves out what the job last printed, and `off` hides the line |
| `key` | `ctrl+b` | The shortcut that moves a running command to the background, for example when tmux uses `ctrl+b`. `off` disables it |
| `exitWait` | `30` | How many minutes `pi -p` and `--mode json` wait for running jobs. `0` is no limit |

To see a job's progress in the terminal tab while Pi waits for you, turn on Pi's own `"terminal": { "showTerminalProgress": true }`. This works in terminals such as Ghostty and Windows Terminal.

## Running Pi from another program

Some programs that run Pi, such as Open WebUI or an extension that runs each subagent in a terminal tab, end the turn as soon as Pi stops. Set `PI_BACKGROUND_SETTLE_WAIT=1` for the Pi they start, and it waits for running jobs first in `--mode rpc` and in the terminal too. Don't set it in your shell profile, or your own chat waits for every job as well.

## How it works

Pi gets three tools: `bg_run` starts a job, `bg_status` shows how it's doing, and `bg_kill` stops it. Jobs run with the same environment and sandbox as Pi's own shell commands.

## More extensions

Part of [pi-extensions](https://github.com/Pringled/pi-extensions), a collection of minimal extensions that make Pi nicer to use.

## License

[MIT](LICENSE)
