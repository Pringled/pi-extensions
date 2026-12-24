# pi-custom-agents

A minimal way to write your own subagents for [Pi](https://pi.dev). An agent is a markdown file with a prompt and, if you like, a model. `/agent <name>` starts it in the background while you keep working, and you can click it to follow what it's doing. Agents only run when you start them: Pi doesn't spin them up on its own, unless you [let it](#letting-pi-start-agents).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-custom-agents-dark.gif">
  <img src="https://raw.githubusercontent.com/Pringled/pi-extensions/main/assets/images/pi-custom-agents-light.gif" alt="pi-custom-agents demo">
</picture>

```bash
pi install npm:pi-custom-agents
```

## Usage

- `/agent review` runs the agent in `~/.pi/agent/agents/review.md` in the background while you keep working. `/agent review focus on the auth code` gives it something extra to go on.
- `/agent <prompt>` runs any other prompt the same way, with the model you're on.
- `/agent` on its own lists your agents.
- `--model <model>` and `--fork` before the name or prompt override the agent's model and context for one run, for example `/agent --model github-copilot/claude-sonnet-5.5 review` or `/agent --fork try the other approach`. Pi matches model names loosely, so `--model sonnet:high` works too.

Each running agent gets a line above the input; click it to see what the agent is doing, and click its title or press esc to close that again. When it's done, its report appears in the chat. Every agent's session is saved, so you can open it with `pi --session <id>` (the report says which) and carry on where it stopped.

Prompt templates can use agents too: in a run started by a command or template, Pi gets an `agent` tool, for example "use the agent tool with github-copilot/claude-sonnet-5.5 to look for bugs, then sum up its report". Pi waits for the report, so a template can stop and ask you something in between.

## Writing an agent

An agent is a markdown file in `~/.pi/agent/agents/`. The file name is the agent's name, the text is its prompt, and the settings go at the top:

```markdown
---
description: Review this branch before merging
model: github-copilot/claude-sonnet-5.5
---
Review this branch against main for bugs. $ARGUMENTS
```

What you type after the agent's name goes where the prompt says `$ARGUMENTS`, or after the prompt when it doesn't. All settings are optional:

| Setting | What it does |
|---|---|
| `description` | Shows in the list of agents and when completing its name |
| `model` | The model to use, with a thinking level if you like (`openai-codex/gpt-6.1-sol:high`). Without it, the agent uses the model you're on |
| `context` | `fork` starts the agent from a copy of your conversation. Without it, the agent starts from scratch |
| `tools` | The tools it can use, for example `[read, grep, find]` for an agent that only looks around. Pi has `read`, `bash`, `edit`, `write`, `grep`, `find` and `ls`, and tools from your extensions work too. Without it, the agent gets your usual tools |
| `skills` | Skills it always follows, for example `[python-testing]`. Their instructions go straight into its prompt, so it doesn't have to load them itself |
| `check` | A command that has to pass before it's done, for example `npm test`. When it fails, the agent gets the output and carries on, up to 3 times |
| `worktree` | `true` gives it its own copy of the repo, see [below](#working-in-a-copy) |
| `steps` | Runs several agents instead of one, see [below](#steps) |
| `auto` | `true` lets Pi start this agent when you ask for it, see [below](#letting-pi-start-agents) |

### Steps

With `steps`, one file can run several agents, one after another or at the same time. This one goes through a fixed routine to fix a bug:

```markdown
---
description: Fix a bug, starting from a failing test
steps:
  - reproduce
  - { name: fix, context: reproduce }
  - { name: check, model: openai-codex/gpt-6.1-sol }
---
# reproduce
Write a test that fails because of this bug, and don't fix it yet: $ARGUMENTS

# fix
Fix the bug, and run the tests.

# check
Look at the uncommitted changes with fresh eyes. Is the cause fixed, and does anything else break? Don't edit files.
```

Each step has a `# name` section with its prompt, and any text above the first section goes to every step. Every step gets the reports of the steps before it, and only the last report ends up in your chat.

Steps wait for the one before them. To run some at the same time, put them under `parallel`:

```yaml
steps:
  - parallel: [bugs, design]
  - summary
```

A step is just a name, or a name with settings:

| Setting | What it does |
|---|---|
| `name` | The section with its prompt. Without that section, the step runs the agent file with this name |
| `model` | The model for this step, instead of the one at the top |
| `context` | The name of an earlier step to carry on from, so `fix` above already knows everything `reproduce` found out. `fork` starts from a copy of your conversation |
| `tools`, `skills`, `check`, `worktree` | The same as for an agent, for this step only |
| `pause` | `true` stops after this step so you can read its report first, see [below](#pausing-and-continuing) |
| `each` | Runs the step once for every item in an earlier step's list, see [below](#one-agent-per-item) |
| `max` | With `each`, how many agents run at the same time. The rest wait their turn. 4 by default |

If a step fails, the ones after it don't run, and you get every report so far.

### Pausing and continuing

This agent makes a plan, waits for you, and then builds it:

```markdown
---
description: Work on a ticket
worktree: true
steps:
  - { name: plan, tools: [read, grep, find], pause: true }
  - { name: build, context: plan, skills: [python-testing], check: make test }
  - { name: review, model: openai-codex/gpt-6.1-sol }
  - { name: fix, context: build, check: make test }
---
# plan
Read this ticket and the code it's about, and write a short plan. List anything that's unclear. $ARGUMENTS

# build
Build the plan, with tests.

# review
Review the uncommitted changes against the ticket and the plan. Don't edit files.

# fix
Fix what the review found, where you agree with it.
```

`/agent --continue` goes on after a pause, and `/agent --continue leave the API as it is` also passes on what you want to say. After a failure, it tries again from the step that failed. That still works after you restart Pi, as long as you're in the same conversation. When several agents are waiting, put the name of the one you mean first.

### One agent per item

With `each`, a step runs once for every item that an earlier step lists, so you don't have to know up front how many agents you need:

```markdown
---
description: Review a big branch in parts
steps:
  - split
  - { name: review, each: split, max: 5 }
  - verify
---
# split
List the parts of this branch's diff against main that should be reviewed separately.

# review
Review this part of the diff against main for bugs: $ITEM

# verify
Check every reported bug and drop the ones that don't hold up.
```

The item goes where the prompt says `$ITEM`, or after the prompt when it doesn't. You can also give the items yourself, for example `each: [security, speed, tests]`. A list can have at most 50 items, and every item is an agent of its own, so say in the prompt how many you want at most. When some of them fail, the rest carry on.

### Working in a copy

Steps that run at the same time share your folder, so let only one of them edit files, or give them `worktree: true`. Each then works in its own copy of the repo, including your uncommitted changes, but without untracked and ignored files such as `node_modules`. What an agent changed ends up on a branch that its report names (`agent/...`), and the copy is removed. Your own files stay as they are, and merging a branch is up to you or a later step.

On a step, `worktree` gives that step its own copy. At the top of the file, all steps share one copy, and everything they changed ends up on one branch.

### Letting Pi start agents

With `auto: true` in an agent's file, you can ask for it in your own words, like "pick up these two tickets", and Pi starts it for you. Pi picks agents by their `description`, so make that clear. When an agent pauses, Pi checks its report and tells you what it thinks. Say "go on, but leave the API alone" and it lets the agent continue, along with what you decided and anything it found wrong itself. It can't continue an agent before you've answered.

Pi reads these files when it starts, so use `/reload` after adding `auto` to one.

## License

MIT
