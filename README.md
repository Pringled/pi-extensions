# pi-extensions

Minimal extensions that make [Pi](https://pi.dev) nicer to use. Most are under 400 lines with no dependencies. Each works on its own, so you can pick the ones that fit your workflow.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-extensions-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-extensions-light.gif" alt="Pi fixing code while a training job runs in the background, with pi-polish, pi-background, pi-tasklist, pi-context-bar and pi-next-prompt">
</picture>

## Install

Install any extension by its package name. For example:

```bash
pi install npm:pi-polish
```

<details>
<summary>Install all extensions</summary>

```bash
pi install npm:pi-polish
pi install npm:pi-context-bar
pi install npm:pi-ember
pi install npm:pi-background
pi install npm:pi-web-lookup
pi install npm:pi-goal-loop
pi install npm:pi-custom-agents
pi install npm:pi-model-pick
pi install npm:pi-outputs
pi install npm:pi-checkpoints
pi install npm:pi-memo
pi install npm:pi-tasklist
pi install npm:pi-compress
pi install npm:pi-next-prompt
pi install npm:pi-away
pi install npm:pi-heads-up
```

</details>

## Look and feel

| Package | What it does | npm |
| --- | --- | --- |
| [`pi-polish`](packages/pi-polish) | A calm, clean look with folded tool calls, colored diffs and easier-to-read tables. | [![npm](https://img.shields.io/npm/v/pi-polish)](https://www.npmjs.com/package/pi-polish) |
| [`pi-context-bar`](packages/pi-context-bar) | Model, branch, context usage and cost in one line. Click for a context breakdown. | [![npm](https://img.shields.io/npm/v/pi-context-bar)](https://www.npmjs.com/package/pi-context-bar) |
| [`pi-ember`](packages/pi-ember) | A warm, dark theme with a slate background. | [![npm](https://img.shields.io/npm/v/pi-ember)](https://www.npmjs.com/package/pi-ember) |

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
| [`pi-background`](packages/pi-background) | Run long commands in the background, so they don't block Pi. | [![npm](https://img.shields.io/npm/v/pi-background)](https://www.npmjs.com/package/pi-background) |
| [`pi-web-lookup`](packages/pi-web-lookup) | Look things up on the web without an API key. | [![npm](https://img.shields.io/npm/v/pi-web-lookup)](https://www.npmjs.com/package/pi-web-lookup) |
| [`pi-goal-loop`](packages/pi-goal-loop) | Keep Pi working until it meets your goal. | [![npm](https://img.shields.io/npm/v/pi-goal-loop)](https://www.npmjs.com/package/pi-goal-loop) |
| [`pi-custom-agents`](packages/pi-custom-agents) | Define subagents in Markdown and run them in the background with `/agent`. | [![npm](https://img.shields.io/npm/v/pi-custom-agents)](https://www.npmjs.com/package/pi-custom-agents) |
| [`pi-model-pick`](packages/pi-model-pick) | See favorite and recent models first in the model picker. | [![npm](https://img.shields.io/npm/v/pi-model-pick)](https://www.npmjs.com/package/pi-model-pick) |
| [`pi-outputs`](packages/pi-outputs) | Find and open the plots, tables and reports Pi made. | [![npm](https://img.shields.io/npm/v/pi-outputs)](https://www.npmjs.com/package/pi-outputs) |
| [`pi-checkpoints`](packages/pi-checkpoints) | Rewind the files Pi edited along with the conversation. | [![npm](https://img.shields.io/npm/v/pi-checkpoints)](https://www.npmjs.com/package/pi-checkpoints) |

<details>
<summary>Demos</summary>

**pi-background**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-background-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-background-light.gif" alt="pi-background demo">
</picture>

**pi-web-lookup**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-web-lookup-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-web-lookup-light.gif" alt="pi-web-lookup demo">
</picture>

**pi-goal-loop**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-goal-loop-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-goal-loop-light.gif" alt="pi-goal-loop demo">
</picture>

**pi-custom-agents**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-custom-agents-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-custom-agents-light.gif" alt="pi-custom-agents demo">
</picture>

**pi-model-pick**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-model-pick-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-model-pick-light.gif" alt="pi-model-pick demo">
</picture>

**pi-outputs**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-outputs-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-outputs-light.gif" alt="pi-outputs demo">
</picture>

**pi-checkpoints**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-checkpoints-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-checkpoints-light.gif" alt="pi-checkpoints demo">
</picture>

</details>

## Memory and context

| Package | What it does | npm |
| --- | --- | --- |
| [`pi-memo`](packages/pi-memo) | Let Pi remember your corrections and preferences across sessions. | [![npm](https://img.shields.io/npm/v/pi-memo)](https://www.npmjs.com/package/pi-memo) |
| [`pi-tasklist`](packages/pi-tasklist) | A task list that Pi keeps up to date, even after compaction. | [![npm](https://img.shields.io/npm/v/pi-tasklist)](https://www.npmjs.com/package/pi-tasklist) |
| [`pi-compress`](packages/pi-compress) | Compact context in the background and look up details the summary left out. | [![npm](https://img.shields.io/npm/v/pi-compress)](https://www.npmjs.com/package/pi-compress) |

<details>
<summary>Demos</summary>

**pi-memo**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-memo-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-memo-light.gif" alt="pi-memo demo">
</picture>

**pi-tasklist**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-tasklist-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-tasklist-light.gif" alt="pi-tasklist demo">
</picture>

**pi-compress**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-compress-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-compress-light.gif" alt="pi-compress demo">
</picture>

</details>

## Helpers

| Package | What it does | npm |
| --- | --- | --- |
| [`pi-next-prompt`](packages/pi-next-prompt) | See a suggested prompt after each reply. | [![npm](https://img.shields.io/npm/v/pi-next-prompt)](https://www.npmjs.com/package/pi-next-prompt) |
| [`pi-away`](packages/pi-away) | Get a one-line session recap when you come back. | [![npm](https://img.shields.io/npm/v/pi-away)](https://www.npmjs.com/package/pi-away) |
| [`pi-heads-up`](packages/pi-heads-up) | Points out the one thing you might have missed after a task. | [![npm](https://img.shields.io/npm/v/pi-heads-up)](https://www.npmjs.com/package/pi-heads-up) |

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

## License

[MIT](LICENSE)
