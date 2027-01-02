# pi-context-bar

A one-line footer for [Pi](https://pi.dev) with your model, git branch, context usage and session cost. Click the context bar to see what's taking up space.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-context-bar-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-context-bar-light.gif" alt="pi-context-bar">
</picture>

```bash
pi install npm:pi-context-bar
```

## What it shows

- The current model, as `provider/model`, and its thinking level.
- The git branch, or `no git` outside a repository.
- A context bar with used and total tokens. It turns yellow at 50% and red at 80%.
- With a Codex subscription, how much of your limits is used and when they reset.
- The total cost of the session so far, left out for local and other free models while it's $0.
- Statuses other extensions set, such as a quota or a running job, when there's room for them.

In a narrow window the bar shrinks first, and then the least important details go. The model and the context percentage always stay, and so does a limit that's at 80% or more.

It replaces Pi's default footer and is styled after [ccstatusline](https://github.com/sirmalloc/ccstatusline).

## What fills the context

Click the context bar or run `/context` to see how much goes to commands, files, instructions and the rest. Click a row, or press `enter` on it, for its biggest items. The split is an estimate.

## More extensions

Part of [pi-extensions](https://github.com/Pringled/pi-extensions), a collection of minimal extensions that make Pi nicer to use.

## License

[MIT](LICENSE)
