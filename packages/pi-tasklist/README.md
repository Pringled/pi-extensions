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

Give Pi a task with several parts, such as "add rate limiting, request logging and a health check endpoint", and it writes the list before it starts.

- The list shows what's in progress and the next few items. Click `▾` to fold it into one line.
- Click `Tasks`, run `/tasks` or press `alt+t` for a card with the whole list and what each finished item showed, such as a score. `esc` closes it.
- The list goes away once everything is done, or when you move on to something else.

With [pi-goal-loop](../pi-goal-loop), the card shows the goal too, and the list stays while the goal is set, as the record of what was tried.

## How it works

While items are open, Pi sees the current list on every request, with a reminder to update it as soon as an item is done. That's how it keeps its place after compaction. Pi changes single items rather than sending the whole list again, so a long list stays cheap.

## License

MIT
