# pi-ember

A warm, dark theme for [Pi](https://pi.dev) with a peach accent. It's designed for a slate background (`#212733`), which you set in your terminal.

![pi-ember demo](https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-extensions-dark.gif)

```bash
pi install npm:pi-ember
```

It goes well with [pi-polish](../pi-polish), but works on its own too.

## Usage

Pick `ember` under Theme in `/settings`. To use it only when your terminal is dark, choose separate themes for light and dark there, such as `light` and `ember`.

## Background color

Pi themes can't change your terminal's background. In [Ghostty](https://ghostty.org), add this to your config:

```
background = #212733
foreground = #D9D7CE
cursor-color = #EFAF83
selection-background = #524446
selection-foreground = #FFF9F2
```

In [Kitty](https://sw.kovidgoyal.net/kitty), add this to `kitty.conf`:

```
background #212733
foreground #D9D7CE
cursor #EFAF83
selection_background #524446
selection_foreground #FFF9F2
```

Other terminals have the same settings, so you can use these colors there too.

## More extensions

Part of [pi-extensions](https://github.com/Pringled/pi-extensions), a collection of minimal extensions that make Pi nicer to use.

## License

[MIT](LICENSE)
