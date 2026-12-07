# pi-extensions

A set of extensions that make [Pi](https://pi.dev) nicer to use. They're minimal by design: most are under 300 lines with no dependencies, and each one can be installed on its own to fit your workflow. All of them are part of my daily setup.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-extensions-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-extensions-light.gif" alt="Pi with pi-polish, pi-context-bar and pi-next-prompt">
</picture>

## Look and feel

| Package | What it does | npm |
| --- | --- | --- |
| [`pi-polish`](packages/pi-polish) | Claude Code-style tool rows and diffs. | [![npm](https://img.shields.io/npm/v/pi-polish)](https://www.npmjs.com/package/pi-polish) |
| [`pi-context-bar`](packages/pi-context-bar) | A one-line footer with the model, branch, context bar and cost. | [![npm](https://img.shields.io/npm/v/pi-context-bar)](https://www.npmjs.com/package/pi-context-bar) |

<details>
<summary>Demos</summary>

**pi-polish**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-polish-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-polish-light.gif" alt="pi-polish demo">
</picture>

**pi-context-bar**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-context-bar-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-context-bar-light.gif" alt="pi-context-bar demo">
</picture>

</details>

## Workflow

| Package | What it does | npm |
| --- | --- | --- |
| [`pi-background`](packages/pi-background) | Background jobs and a bash timeout, so Pi never blocks or hangs. | [![npm](https://img.shields.io/npm/v/pi-background)](https://www.npmjs.com/package/pi-background) |
| [`pi-custom-agents`](packages/pi-custom-agents) | Write your own subagents as markdown files and run them in the background with `/agent`. | [![npm](https://img.shields.io/npm/v/pi-custom-agents)](https://www.npmjs.com/package/pi-custom-agents) |
| [`pi-web-lookup`](packages/pi-web-lookup) | Look things up on the web with no search API key, reading pages as markdown. | [![npm](https://img.shields.io/npm/v/pi-web-lookup)](https://www.npmjs.com/package/pi-web-lookup) |
| [`pi-tasklist`](packages/pi-tasklist) | A task list that stays up to date in long runs, even after compaction. | [![npm](https://img.shields.io/npm/v/pi-tasklist)](https://www.npmjs.com/package/pi-tasklist) |
| [`pi-goal-loop`](packages/pi-goal-loop) | Keep Pi working until a goal is met, checked after every turn. | [![npm](https://img.shields.io/npm/v/pi-goal-loop)](https://www.npmjs.com/package/pi-goal-loop) |
| [`pi-model-pick`](packages/pi-model-pick) | A model picker with favorite and recent models first. | [![npm](https://img.shields.io/npm/v/pi-model-pick)](https://www.npmjs.com/package/pi-model-pick) |
| [`pi-checkpoints`](packages/pi-checkpoints) | Rewind the files Pi edited along with the conversation. | [![npm](https://img.shields.io/npm/v/pi-checkpoints)](https://www.npmjs.com/package/pi-checkpoints) |

<details>
<summary>Demos</summary>

**pi-background**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-background-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-background-light.gif" alt="pi-background demo">
</picture>

**pi-custom-agents**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-custom-agents-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-custom-agents-light.gif" alt="pi-custom-agents demo">
</picture>

**pi-web-lookup**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-web-lookup-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-web-lookup-light.gif" alt="pi-web-lookup demo">
</picture>

**pi-tasklist**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-tasklist-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-tasklist-light.gif" alt="pi-tasklist demo">
</picture>

**pi-goal-loop**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-goal-loop-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-goal-loop-light.gif" alt="pi-goal-loop demo">
</picture>

**pi-model-pick**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-model-pick-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-model-pick-light.gif" alt="pi-model-pick demo">
</picture>

**pi-checkpoints**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-checkpoints-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-checkpoints-light.gif" alt="pi-checkpoints demo">
</picture>

</details>

## Helpers

| Package | What it does | npm |
| --- | --- | --- |
| [`pi-next-prompt`](packages/pi-next-prompt) | Suggests your next prompt in grey after each reply. | [![npm](https://img.shields.io/npm/v/pi-next-prompt)](https://www.npmjs.com/package/pi-next-prompt) |
| [`pi-away`](packages/pi-away) | A one-line recap of the session when you come back. | [![npm](https://img.shields.io/npm/v/pi-away)](https://www.npmjs.com/package/pi-away) |
| [`pi-heads-up`](packages/pi-heads-up) | Flags the one thing you might have missed after a task. | [![npm](https://img.shields.io/npm/v/pi-heads-up)](https://www.npmjs.com/package/pi-heads-up) |

<details>
<summary>Demos</summary>

**pi-next-prompt**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-next-prompt-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-next-prompt-light.gif" alt="pi-next-prompt demo">
</picture>

**pi-away**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-away-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-away-light.gif" alt="pi-away demo">
</picture>

**pi-heads-up**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-heads-up-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-heads-up-light.gif" alt="pi-heads-up demo">
</picture>

</details>

## Install

```bash
pi install npm:pi-polish
pi install npm:pi-context-bar
pi install npm:pi-background
pi install npm:pi-custom-agents
pi install npm:pi-web-lookup
pi install npm:pi-tasklist
pi install npm:pi-goal-loop
pi install npm:pi-model-pick
pi install npm:pi-checkpoints
pi install npm:pi-next-prompt
pi install npm:pi-away
pi install npm:pi-heads-up
```

## Where to start

If you only install two, make it `pi-polish` and `pi-background`: the first makes every session easier to read, and the second means Pi never sits blocked on a long command.

I'm a machine learning engineer, so most of my sessions are long-running tasks with a result I can check, such as training a model, running an eval or pushing a benchmark score. That's where the focus of this repo comes from: `pi-background`, `pi-tasklist` and `pi-goal-loop` work together so Pi can keep going for hours on that kind of task and keep track of what it tried.

**Don't these exist already?** Mostly, yes, and some of them are very popular. They also do a lot more than mine (pi-web-access reads PDFs and YouTube videos, for example), so this isn't a like-for-like comparison. I prefer small extensions that I can read in one sitting and change when I want something different. Non-blank source lines, without tests, as published on npm in December 2026:

| | This repo | Popular alternative |
| --- | --- | --- |
| Web search | `pi-web-lookup`: 126 | `pi-web-access`: 34,115 |
| Subagents | `pi-custom-agents`: 273 | `pi-subagents`: 102,476 |
| Task list | `pi-tasklist`: 279 | `@juicesharp/rpiv-todo`: 1,958 |
| Goals | `pi-goal-loop`: 260 | `pi-goal-x`: 19,390 |
| Background jobs | `pi-background`: 844 | `pi-background-tasks`: 37,599 |
| Tool rows and diffs | `pi-polish`: 926 | `@heyhuynhgiabuu/pi-pretty`: 5,361 |

## Author

Thomas van Dongen

## License

MIT
