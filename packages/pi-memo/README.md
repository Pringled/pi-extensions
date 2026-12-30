# pi-memo

Extremely simple agentic memory for [Pi](https://pi.dev). No database, no embeddings or search, and no extra tools or rules in the session: just plain markdown files and one small request after each turn. Tell Pi once to run Python through `uv run`, never bare `python` or `pip`, and future sessions use `uv run` without being told.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-memo-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-memo-light.gif" alt="pi-memo demo">
</picture>

```bash
pi install npm:pi-memo
```

## Usage

There's nothing to set up. When Pi saves something, a short note shows:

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

Each project has its own folder in `~/.pi/agent/memory/`, shared across all folders and worktrees of the same git repo. They're plain markdown files, so you can read, edit or delete them yourself. For things that hold in every project, use your global `AGENTS.md`.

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

## License

MIT
