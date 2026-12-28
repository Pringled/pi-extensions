# pi-outputs

Keeps the plots, pages and reports that [Pi](https://pi.dev) made in a session one click away.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-outputs-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-outputs-light.gif" alt="pi-outputs demo">
</picture>

```bash
pi install npm:pi-outputs
```

## Usage

When Pi made something to look at, a line under its reply says what. Click it, press `alt+a` or run `/artifacts` for a list of the images, HTML pages, PDFs, tables and Markdown files that were made in the session, by Pi itself or by a script or background job it ran.

- Click a file or press `enter` to open it. Markdown and CSV files open full screen in Pi unless they're very large, and `enter` again opens them in their own app. Everything else opens in its app right away.
- Press `space` to preview an image, Markdown or CSV file. Image previews need a terminal such as Ghostty or Kitty.
- With [pi-context-bar](../pi-context-bar), the number of files is at the end of its line when there's room. Click it to open the list.

Files that were already in git aren't listed, and neither are caches, test output, Markdown drafts in a temporary folder or Markdown that changes while no command or background job runs.

## License

MIT
