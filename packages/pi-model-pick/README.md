# pi-model-pick

A model picker for [Pi](https://pi.dev) with your favorite and recently used models at the top.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-model-pick-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-model-pick-light.gif" alt="pi-model-pick demo">
</picture>

```bash
pi install npm:pi-model-pick
```

## Usage

- `/pick` or `ctrl+shift+m` opens the picker: favorites first, then the last 8 models you used, then all models. Type to filter.
- `tab` in the picker adds the highlighted model to your favorites or removes it. `/fav` does the same for the current model.

The model you pick also becomes the default, so new sessions start on the one you used last. Resuming a session brings back that session's model. Pi's own `/model` picker stays available.

## Settings

Settings go under `modelPick` in `~/.pi/agent/settings.json`. Both are optional. For example:

```json
{
  "modelPick": {
    "folders": ["~/code/personal"]
  }
}
```

| Setting | Default | What it does |
| --- | --- | --- |
| `folders` | none | Folders that remember their own model, for example to use one model for your own projects and another for work. New sessions anywhere under such a folder start on the model you last picked there |
| `rememberLast` | `true` | `false` keeps Pi's own behaviour, where only `ctrl+s` in `/model` saves a default |

## More extensions

Part of [pi-extensions](https://github.com/Pringled/pi-extensions), a collection of minimal extensions that make Pi nicer to use.

## License

[MIT](LICENSE)
