# pi-heads-up

A second pair of eyes on [Pi](https://pi.dev)'s work. After a task, it flags one thing you might have missed if it changes what you should do next. Most tasks get no heads-up.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-heads-up-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-heads-up-light.gif" alt="pi-heads-up demo">
</picture>

```bash
pi install npm:pi-heads-up
```

## Usage

A note appears under Pi's reply if it spots an unchecked claim, a suspicious result, an unmentioned tradeoff or a change beyond what you asked for:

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

## More extensions

Part of [pi-extensions](https://github.com/Pringled/pi-extensions), a collection of minimal extensions that make Pi nicer to use.

## License

[MIT](LICENSE)
