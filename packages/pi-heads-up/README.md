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

When there's something worth knowing, a note shows under Pi's reply:

```
  Heads-up  The rename removed spread() outright with no alias, so any code outside this folder that imports spread will break.
```

Quick questions don't get a second look, only tasks where Pi used a few tools.

## Settings

By default the note is only for you. To have Pi act on it, for example during a long run you're not watching, add this to `~/.pi/agent/settings.json`:

```json
{
  "headsUp": {
    "send": true
  }
}
```

Pi then gets the note as a message. Its answer to it gets no second look.

## How it works

The second look reuses Pi's model and prompt cache, so it's quick and cheap. It leaves out anything minor and anything Pi's reply already says.

## License

MIT
