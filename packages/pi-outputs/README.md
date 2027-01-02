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

When Pi creates a file you can view, it appears under the reply. Click that line, press `alt+a` or run `/artifacts` to see all outputs from the session.

The list includes images, HTML pages, PDFs, tables and Markdown files, even when a script or background job created them.

- Click a file or press `enter` to open it in its app. Markdown and CSV files open full screen in Pi first unless they're very large. Press `enter` again to open them in their app.
- Press `space` to preview an image, Markdown or CSV file. Image previews need a terminal such as Ghostty or Kitty.
- With [pi-context-bar](../pi-context-bar), the number of files is at the end of its line when there's room. Click it to open the list.

Files that were already in git aren't listed, and neither are caches, test output, Markdown drafts in a temporary folder or Markdown that changes while no command or background job runs.

## More extensions

Part of [pi-extensions](https://github.com/Pringled/pi-extensions), a collection of minimal extensions that make Pi nicer to use.

## License

[MIT](LICENSE)
