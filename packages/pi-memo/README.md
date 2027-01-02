# pi-memo

Lets [Pi](https://pi.dev) remember your corrections, preferences and project details across sessions. It stores them in plain Markdown files, without a database or embeddings.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-memo-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-memo-light.gif" alt="pi-memo demo">
</picture>

```bash
pi install npm:pi-memo
```

## Usage

There's nothing to set up. For example, tell Pi to run Python through `uv run` instead of calling `python` or `pip` directly. When Pi saves that preference, you'll see:

```
Remembered  Run Python with uv run
```

You can also ask Pi to remember or forget something directly. When you change your mind, the memory is replaced rather than saved twice.

### What it saves

- your corrections
- how you like to work
- lasting facts about the project
- problems it had to work around, such as a build that needs an env var

Most turns save nothing, and details that only matter for the task you're on are left out.

### Where it's kept

Each project has its own folder in `~/.pi/agent/memory/`, shared across all folders and worktrees of the same git repo. You can read, edit or delete the files yourself. For things that hold in every project, use your global `AGENTS.md`.

`MEMORY.md` lists the memories in one line each:

```
- Run Python through uv run, never bare python or pip. (python-runner.md)
- Run the build as BUILD_ENV=local bash scripts/build.sh. (build-environment.md)
- Put throwaway scripts in scratch/, never in the repo root. (scratch-scripts.md)
```

Each memory is a short file with the rule and why, such as `python-runner.md`:

```
Run Python through `uv run`, never bare `python` or `pip`. The project's dependencies live in uv's environment, so a bare `python` misses them.
```

## How it works

After each turn, a small separate request with Pi's own model decides what to save. It sees your message, Pi's replies around it, any errors and the current memories.

Every session starts with `MEMORY.md`, and Pi opens a file when it needs the details. Nothing else is added to your session, so the prompt cache stays intact. When a memory and the code disagree, Pi follows the memory, since it usually records a change the code hasn't caught up with yet.

## More extensions

Part of [pi-extensions](https://github.com/Pringled/pi-extensions), a collection of minimal extensions that make Pi nicer to use.

## License

[MIT](LICENSE)
