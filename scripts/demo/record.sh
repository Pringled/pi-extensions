#!/usr/bin/env bash
# Records the README demos (assets/images/pi-*-{dark,light}.gif and .png) from the tapes in this folder.
# Pass demo names (full, polish, background, model-pick, context-bar, checkpoints, next-prompt, away, heads-up, custom-agents, web-lookup, tasklist, goal-loop, memo, compress) to record only those, and THEMES=dark or THEMES=light for one theme. Uses your pi login. Set PI_PREFIX to wrap pi in a sandbox, e.g. PI_PREFIX="nono run --profile pi --allow-cwd --allow $TMPDIR --".
set -euo pipefail

cd "$(dirname "$0")/../.."
command -v vhs >/dev/null || { echo "vhs not found, install it with: brew install vhs" >&2; exit 1; }
command -v pi >/dev/null || { echo "pi not found, see https://pi.dev" >&2; exit 1; }
agent="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"
[ -f "$agent/auth.json" ] || { echo "No pi login at $agent/auth.json, run pi and /login first" >&2; exit 1; }
provider="${DEMO_PROVIDER:-openai-codex}"
model="${DEMO_MODEL:-gpt-6-luna}"
# Luna is so fast that it hardly updates its task list along the way, and in the full demo it starts the training twice
steady_model="${DEMO_MODEL:-gpt-6.1-terra}"
demos=("$@")
[ $# -eq 0 ] && demos=(full polish background model-pick context-bar checkpoints next-prompt away heads-up custom-agents web-lookup tasklist goal-loop memo compress)

root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
# pi shows the real path of its working directory, so resolve symlinks for the footer to read ~/stats
root=$(cd "$root" && pwd -P)

# Load the packages from a copy next to the demo homes, so a sandbox only needs access to the temp folder
(cd packages/pi-polish && npm install --omit=peer --no-audit --no-fund --silent)
cp -R packages "$root/packages"
export PI_PREFIX="${PI_PREFIX:-}"
export PI_FLAGS="--no-session --no-extensions -e $root/packages/pi-ember -e $root/packages/pi-polish -e $root/packages/pi-background -e $root/packages/pi-model-pick -e $root/packages/pi-context-bar -e $root/packages/pi-checkpoints -e $root/packages/pi-next-prompt -e $root/packages/pi-away -e $root/packages/pi-heads-up -e $root/packages/pi-custom-agents -e $root/packages/pi-web-lookup -e $root/packages/pi-tasklist -e $root/packages/pi-goal-loop -e $root/packages/pi-memo -e $root/packages/pi-compress -e $root/packages/pi-outputs"
# VHS can't click, so the custom-agents demo runs pi through click.py, which clicks text the tape names
export CLICK="uv run -q --with pyte python $PWD/scripts/demo/click.py"

# Each demo and theme gets its own $HOME with a fresh copy of the stats project and only these extensions loaded.
# The light tapes are the dark ones with the light style and file names.
pids=()
for theme in ${THEMES:-dark light}; do for demo in "${demos[@]}"; do
  home="$root/$theme/$demo"
  mkdir -p "$home/.pi/agent"
  ln -s "$agent/auth.json" "$home/.pi/agent/auth.json"
  # Reuse pi's fd and rg so a fresh home doesn't download them on screen
  [ -d "$agent/bin" ] && ln -s "$agent/bin" "$home/.pi/agent/bin"
  # The compress demo's threshold is 14k tokens, so the background summary starts right after its sweep's output. That's for
  # a model with a 272k window, such as openai-codex/gpt-6-luna
  extra=""
  demo_model="$model"
  # The dark demos use pi-ember
  pi_theme="$theme"
  [ "$theme" = dark ] && pi_theme=ember
  [[ "$demo" = tasklist || "$demo" = full ]] && demo_model="$steady_model"
  [ "$demo" = compress ] && extra=', "compaction": {"reserveTokens": 258000, "keepRecentTokens": 3000}'
  # The full and polish demos start with pi-polish's header
  quiet=true
  [[ "$demo" = full || "$demo" = polish ]] && quiet='"header"'
  cat > "$home/.pi/agent/settings.json" <<EOF
{"quietStartup": $quiet, "theme": "$pi_theme", "defaultProvider": "$provider", "defaultModel": "$demo_model", "defaultThinkingLevel": "medium", "hideThinkingBlock": true$extra}
EOF
  cat > "$home/.pi/agent/model-picker-state.json" <<EOF
{"favorites": ["github-copilot/claude-sonnet-5.5", "github-copilot/claude-opus-5.5"], "recents": ["$provider/$model", "github-copilot/claude-haiku-5.5"]}
EOF
  cp -R scripts/demo/agents "$home/.pi/agent/agents"
  cp -R scripts/demo/stats "$home/stats"
  # The full demo trains for longer, so Pi is done with the code first and wakes up for the result
  [ "$demo" = full ] && sed -i.bak "s/EPOCHS, LR = 40, 10000, 20, 5,/EPOCHS, LR = 40, 10000, 20, 16,/" "$home/stats/train.py" && rm "$home/stats/train.py.bak"
  # The background demo has a second job, and trains long enough to look at both
  if [ "$demo" = background ]; then
    cp scripts/demo/embed/embed.py "$home/stats/"
    sed -i.bak "s/20, 5, 0.5/20, 15, 0.5/" "$home/stats/train.py" && rm "$home/stats/train.py.bak"
  fi
  # The goal demo trains a small classifier of its own
  if [ "$demo" = goal-loop ]; then
    cp -R scripts/demo/classifier "$home/classifier"
    git -C "$home/classifier" init -q && git -C "$home/classifier" add . && git -C "$home/classifier" -c user.name=demo -c user.email=demo@example.com commit -qm "Add classifier"
  fi
  # So do the compress and outputs demos, with a sweep that prints a lot
  if [[ "$demo" = compress || "$demo" = outputs ]]; then
    cp -R scripts/demo/sweep "$home/sweep"
    git -C "$home/sweep" init -q && git -C "$home/sweep" add . && git -C "$home/sweep" -c user.name=demo -c user.email=demo@example.com commit -qm "Add sweep"
  fi
  # The context-bar demo opens a long session, since a new one has little to show
  [ "$demo" = context-bar ] && node scripts/demo/long-session.mjs "$home/stats" "$provider" "$demo_model" > "$home/session.jsonl"
  git -C "$home/stats" init -q
  git -C "$home/stats" add .
  git -C "$home/stats" -c user.name=demo -c user.email=demo@example.com commit -qm "Add stats helpers and training script"
  sed "s/-dark\./-$theme./g" "scripts/demo/$demo.tape" > "$root/$theme-$demo.tape"
  # The outputs and background demos leave out remarks about what Pi makes or runs
  flags="$PI_FLAGS"
  [[ "$demo" = outputs || "$demo" = background ]] && flags=$(sed -E 's# -e [^ ]*/pi-(memo|heads-up)( |$)#\2#g' <<< "$PI_FLAGS")
  PI_FLAGS="$flags" DEMO_HOME="$home" vhs "$root/$theme-$demo.tape" >/dev/null &
  pids+=($!)
done; done
for pid in "${pids[@]}"; do wait "$pid"; done
# The feedback demo's browser half is recorded separately and spliced into its terminal recording
if [[ " ${demos[*]} " == *" feedback "* ]]; then
  for theme in ${THEMES:-dark light}; do scripts/demo/feedback/splice.sh "$theme"; done
fi
echo "Recorded ${demos[*]} (${THEMES:-dark light}) to assets/images"
