# pi-goal-loop

Give [Pi](https://pi.dev) a goal. Each time Pi stops, a model checks the conversation to see if the goal is met. If not, it tells Pi what's missing so it can keep working.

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

Pi starts on it right away. The goal and what it has used so far show above the input, and when it's met, a line in the chat says why.

- `/goal` shows the current goal.
- `/goal clear` drops it.

The goal is saved in the session, so it's still there after `/resume`.

### When it pauses

The goal pauses when:

- Pi needs you, for a decision only you can make or access it doesn't have
- Pi stops using tools for three turns in a row
- you press `esc`

It carries on after your next message. It also pauses when you reach your provider's usage limit, unless you let it [try again](#settings).

### Limits

Without limits, a goal stops after 20 checks that find it isn't met. To let it run longer, for example overnight, set limits before the goal:

```
/goal --cost 10 --time 8h the model's validation accuracy is above 92% in eval.py's output
```

| Flag | What it limits |
| --- | --- |
| `--cost` | What Pi's model calls cost, in dollars, including the goal's checks. Local models have no price, so use `--time` for those |
| `--time` | How long it runs |

At 90% of a limit, Pi is told to wrap up: commit its work and write down the results. At the limit it stops, though background jobs that are still running finish.

`--cost` doesn't count anything else that costs money, such as a paid API your scripts call. Put a limit on that in the goal itself.

## Writing a goal

Describe an end state that the conversation can show, because the check only counts what Pi actually ran and saw. Say what should be true, how to verify it and what must stay the same:

- **Good:** the checkout benchmark's p95 is under 120 ms, without changing its tests
- **Too vague:** make checkout fast

You can also say how to get there, but only the outcome is checked. What you say later in the chat counts too.

## Settings

The model you're on also does the checks. If that's a small one, a stronger model can check more carefully. Set it in `~/.pi/agent/settings.json`:

```json
{
  "goal": {
    "checkModel": "github-copilot/claude-sonnet-5.5"
  }
}
```

To let a goal carry on by itself once your usage limit has reset, turn on `retryOnUsageLimit`:

```json
{
  "goal": {
    "retryOnUsageLimit": true
  }
}
```

It tries again about every 10 minutes until the limit has reset, so keep Pi open and your computer awake. The wait counts toward `--time`. A message from you or `/goal clear` ends it.

## How it works

Each time Pi has fully stopped, the model gets the conversation and is asked whether the goal holds. That reuses Pi's prompt cache, so a check costs little. While a [pi-background](../pi-background) job or a [pi-custom-agents](../pi-custom-agents) agent runs, the check waits for it to finish.

## More extensions

Part of [pi-extensions](https://github.com/Pringled/pi-extensions), a collection of minimal extensions that make Pi nicer to use.

## License

[MIT](LICENSE)
