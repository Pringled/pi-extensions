# pi-tasklist

A task list for [Pi](https://pi.dev) that stays up to date in long runs. For multi-step work, Pi writes down the steps, ticks them off as it goes, and shows its progress above the input. It keeps doing that after compaction has dropped earlier messages, instead of leaving items open.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-tasklist-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-tasklist-light.gif" alt="pi-tasklist demo">
</picture>

```bash
pi install npm:pi-tasklist
```

## Usage

Give Pi a task with several parts, such as "add rate limiting, request logging and a health check endpoint", and it writes the list before it starts. Updates stay out of the chat (`ctrl+o` shows them).

- The list shows what's in progress and the next few items. Done items fold into a count and the rest into "N more"; click either to unfold it. The switch at the end of the heading sets its size: `−` folds the list into one line, `≡` shows it, and `□` opens the card.
- The list goes away once everything is done and Pi has replied, or when you move on to something else. While a goal is set, it stays as the record of what was tried.
- With [pi-background](../pi-background), while a job with a progress counter runs, the heading shows how long it has left at its measured pace (`2/5 · ~12m left`). There's no estimate otherwise, since a model's own guesses at how long something takes are often far off.
- Click `□`, run `/tasks` or press `alt+t` for a card with the whole list, what each finished item showed (such as a score), Pi's summary of where the work stands, and the goal if [pi-goal-loop](../pi-goal-loop) has one set. `esc` closes it.

## How it keeps track

While items are open, Pi sees the current list on every request, with the results and its summary, with a reminder to update it as soon as an item is done and before its final answer, so it doesn't lose its place after compaction. Each update rewrites the whole list rather than changing single items, and a list left untouched for two prompts is cleared. This keeps the list up to date in long sessions that compact often, and it keeps Pi focused on what's left to do.

## License

MIT
