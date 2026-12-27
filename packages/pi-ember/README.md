# pi-ember

A calm, warm dark theme for [Pi](https://pi.dev), with a peach accent on a slate background. It goes well with [pi-polish](../pi-polish), but works on its own too.

![pi-ember demo](https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-extensions-dark.gif)

```bash
pi install npm:pi-ember
```

## Usage

Pick `ember` under Theme in `/settings`. To use it only when your terminal is dark, choose separate themes for light and dark there, such as `light` and `ember`.

## Background color

A Pi theme can't change your terminal's background, so set that in your terminal. The theme is made for `#212733`. In [Ghostty](https://ghostty.org), add this to your config:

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

## License

MIT
