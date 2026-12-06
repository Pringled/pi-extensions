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

- Done items fold into a count; click it to see them. Click an open item to fold the whole list into one line.
- The list goes away once everything is done and Pi has replied, or when you move on to something else.

## The card

Click the heading, run `/tasks` or press `alt+t` to open a card over the conversation with more than the list above the input: what each finished item showed, such as a score, and Pi's summary of where the work stands. With [pi-goal-loop](../pi-goal-loop), it also shows the goal with its cost and time so far. In long runs, such as experiments overnight, it's how you see what was tried and what worked without asking Pi. `esc` closes it, and opened over `/bg`'s output it goes back to that.

## How it keeps track

While items are open, Pi sees the current list on every request, with the results and its summary, with a reminder to update it as soon as an item is done and before its final answer, so it doesn't lose its place after compaction. Each update rewrites the whole list rather than changing single items, and a list left untouched for two prompts is cleared. This keeps the list up to date in long sessions that compact often, and it keeps Pi focused on what's left to do.

## License

MIT
