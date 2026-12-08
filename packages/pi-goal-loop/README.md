# pi-goal-loop

Keeps [Pi](https://pi.dev) working until a goal is actually met, instead of stopping early or saying it's done before it is. You set a condition, and each time Pi stops, a check of the conversation decides whether it holds. If it doesn't, Pi gets what's still missing and keeps going.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-goal-loop-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-goal-loop-light.gif" alt="pi-goal-loop demo">
</picture>

```bash
pi install npm:pi-goal-loop
```

## Usage

```
/goal all tests in tests/ pass with python3 -m unittest
```

Pi starts on it right away. The goal, what it has used so far and how long it has run show above the input, and when it's met, a line in the chat says why. `/goal` shows the current goal and `/goal clear` drops it.

The goal pauses when Pi can't go on without you (a decision only you can make or access it doesn't have; a target Pi thinks is out of reach isn't enough), when Pi stops using tools for three turns in a row, or when you press Escape. It carries on after your next message.

Set limits with flags before the goal, for example to run overnight:

```
/goal --cost 10 --time 8h the model's validation accuracy is above 92% in eval.py's output
```

`--cost` is in dollars, at the price Pi has for the model (the provider's bill when it reports one), including the goal's checks. Local models have no price, so for those use `--time`. Only Pi's own model calls count, so put limits on anything else, such as a paid API your scripts call, in the condition. At 90% of a limit, Pi is told once to wrap up: commit its work and write down the results. Once a limit is reached, Pi isn't sent back to work, though background jobs that are still running finish. Without limits, a goal stops after 20 checks that find it isn't met.

## Writing a goal

The check only counts what Pi actually ran and saw, not what it says it did, so describe an end state the conversation can show: what should be true, how to verify it, and what must stay the same. For example, "the checkout benchmark's p95 is under 120 ms, without changing its tests" rather than "make checkout fast". How to get there can go in the goal too, but only the outcome is checked. What you say later in the chat counts too.

## With other extensions

- [pi-tasklist](../pi-tasklist): open items on the task list count as unfinished work.
- [pi-background](../pi-background): while a background job runs, the check waits for it to finish.
- [pi-heads-up](../pi-heads-up): while a goal is active, the goal check takes the place of the heads-up.

## How it works

Once Pi has fully stopped, after retries and compaction, the same model gets the conversation and is asked whether the goal holds. That reuses Pi's prompt cache, so a check costs little. When your main model is a small one, a stronger model can check more carefully; set it in Pi's `settings.json`:

```json
{ "goal": { "checkModel": "github-copilot/claude-sonnet-5.5" } }
```

The goal is saved in the session, so it comes back with `/resume` and follows `/tree`.

## License

MIT
