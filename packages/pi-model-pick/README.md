# pi-model-pick

A model picker for [Pi](https://pi.dev) with your favorite and recently used models at the top. Pi's own `/model` shows every model from every provider in one long list; this one puts the ones you use first.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-model-pick-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-model-pick-light.gif" alt="pi-model-pick demo">
</picture>

```bash
pi install npm:pi-model-pick
```

## Usage

- `/pick` or `ctrl+shift+m` opens the picker: favorites first, then the last 8 models you used, then all models. Type to filter.
- `tab` in the picker adds the highlighted model to your favorites or removes it; `/fav` does the same for the current model.

Favorites and recents are kept in `~/.pi/agent/model-picker-state.json`. Pi's own `/model` picker stays available.

## Settings

A model you pick, with `/pick`, `/model` or `ctrl+p`, also becomes the default, so new sessions start on the model you used last. Resuming a session brings back that session's model without changing the default. To keep Pi's own behaviour, where only `ctrl+s` in `/model` saves a default, add this to `~/.pi/agent/settings.json`:

```json
"modelPick": { "rememberLast": false }
```

To use different models in different places, such as one for your own projects and another for work, list the folders that should remember their own model:

```json
"modelPick": { "folders": ["~/code/personal"] }
```

New sessions anywhere under `~/code/personal` then start on the model you last picked there, and everywhere else on the model you last picked outside it.

## License

MIT
