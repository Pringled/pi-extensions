# pi-heads-up

After [Pi](https://pi.dev) finishes a task, a quick second look at the conversation flags the one thing you might have missed that changes what you should do next: a claim Pi didn't actually check, a result that looks wrong, a tradeoff it made without saying so, or a change beyond what you asked for. Most tasks get no heads-up.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-heads-up-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-heads-up-light.gif" alt="pi-heads-up demo">
</picture>

```bash
pi install npm:pi-heads-up
```

## Usage

When there's something worth knowing, a note shows above the input:

```
✦ heads-up: The rename removed spread() outright with no alias, so any code outside this folder that imports spread will break.
```

Quick questions don't get a second look, only tasks where Pi used a few tools. The note clears when you send your next message.

To have Pi act on the note itself, for example during a long run you're not watching, set this in Pi's `settings.json`. Pi gets the note as a message instead, and its answer to it gets no second look.

```json
{ "headsUp": { "send": true } }
```

## How it works

The second look reuses Pi's model and prompt cache, so it's quick and cheap. It's told to leave out anything Pi's reply already says and anything minor.

## License

MIT
