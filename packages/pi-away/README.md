# pi-away

A one-line recap of where things stand when you come back to [Pi](https://pi.dev).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-away-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-away-light.gif" alt="pi-away demo">
</picture>

```bash
pi install npm:pi-away
```

## Usage

The recap appears at the end of the conversation:

```
  Recap  Added median() to stats.py. All 4 tests pass. Still to decide: how to handle empty lists.
```

- Three minutes after Pi finishes, the recap is written in the background, so it's ready whenever you come back.
- `/recap` writes one right away, for example in a session you just resumed.

Short sessions, under three messages, don't get an automatic recap.

## How it works

The recap reuses Pi's prompt cache, which lasts about five minutes, so the automatic one is written after three.

## More extensions

Part of [pi-extensions](https://github.com/Pringled/pi-extensions), a collection of minimal extensions that make Pi nicer to use.

## License

[MIT](LICENSE)
