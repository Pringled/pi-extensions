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

When Pi saves something, a short note shows:

```
Remembered: Run Python with uv run
```

Most turns save nothing. Pi saves corrections, preferences about how you like to work, lasting facts about the project, and gotchas it had to work around (a build that needs an env var, a script that isn't executable). It leaves out details that only matter for the task you're on.

Each memory is a short file with the rule and why, and `MEMORY.md` indexes them in one line each. Every session starts with the index, and Pi opens a file when it needs the details. For example, `MEMORY.md` can look like:

```
- Run Python through uv run, never bare python or pip. (python-runner.md)
- Run the build as BUILD_ENV=local bash scripts/build.sh. (build-environment.md)
- Put throwaway scripts in scratch/, never in the repo root. (scratch-scripts.md)
```

And `python-runner.md`:

```
Run Python through `uv run`, never bare `python` or `pip`. The project's dependencies live in uv's environment, so a bare `python` misses them.
```

When you change your mind, the memory is replaced rather than saved twice. You can also ask Pi to remember or forget something directly.

Each project has its own folder in `~/.pi/agent/memory/`, shared across all folders and worktrees of the same git repo. They're plain markdown files, so you can read, edit or delete them yourself. For things that hold in every project, use your global `AGENTS.md`.

## How it works

After each turn, a small separate request with Pi's own model and thinking level decides what to save. It sees only your message, Pi's replies around it, any errors from the turn and the current memories, so it can update a memory instead of adding a second one, and drop one that's no longer true. Your session gets nothing extra apart from the index, which Pi reads when the session starts and after compaction, so the prompt cache stays intact. When a memory and the code disagree, Pi follows the memory, since it usually records a change the code hasn't caught up with yet.

## License

MIT
