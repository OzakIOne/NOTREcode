#!/usr/bin/env bash
# The periodic check `agent-runtimes/no-orphans` (plans/17 C9, plans/work/runtime-hardening.md R9): one real Claude Code
# turn on a warm session of a scratch `mao serve`, then the idle keeper must end it, and nothing naming the scratch home
# may run 30 s after the server stopped. It spends the subscription, so it skips unless NOTRECODE_SMOKE_CLAUDE=1.
# Run from the repository root; prints one JSON line and exits 0 only when every step held.
set -uo pipefail
if [ "${NOTRECODE_SMOKE_CLAUDE:-}" != 1 ]; then
  echo 'Skipped: set NOTRECODE_SMOKE_CLAUDE=1 to run one real warm Claude Code turn (it spends your subscription).'
  exit 0
fi
root=$(pwd)
idle_ms=${NOTRECODE_SMOKE_IDLE_MS:-5000}
work=$(mktemp -d "${TMPDIR:-/tmp}/maocode-no-orphans-XXXXXX")
home=$work/home
mkdir -p "$home" "$work/project"
git -C "$work/project" init -q
mao() { (cd "$work/project" && NOTRECODE_HOME=$home node "$root/apps/cli/src/main.ts" "$@"); }
of_home() { pgrep -f "$home" | tr '\n' ' '; }
keepers() { pgrep -f "mao keeper .* for $home" | tr '\n' ' '; }
# A pretty-printed document (`threads new --json`) or the first line of a JSON-lines stream (`serve --json`).
field() {
  node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{const read=t=>{try{return JSON.parse(t)}catch{return null}};const v=read(s)??read(s.split("\n")[0])??{};console.log(v[process.argv[1]]??"")})' "$1"
}
serve=''
finish() {
  [ -n "$serve" ] && kill -TERM "$serve" 2>/dev/null
  for pid in $(of_home); do kill -KILL "$pid" 2>/dev/null; done
  rm -rf "$work"
}
trap finish EXIT

mao plugins enable agent-runtimes --yes >/dev/null 2>&1
mao config set --scope installation agent-runtimes.claudeSessions true >/dev/null 2>&1
mao config set --scope installation agent-runtimes.claudeIdleMs "$idle_ms" >/dev/null 2>&1
(cd "$work/project" && NOTRECODE_HOME=$home exec node "$root/apps/cli/src/main.ts" serve --port 0 --json >"$work/serve.out" 2>"$work/serve.err") &
serve=$!
for _ in $(seq 1 240); do grep -q '"url"' "$work/serve.out" 2>/dev/null && break; kill -0 "$serve" 2>/dev/null || break; sleep 0.5; done
url=$(field url <"$work/serve.out")
thread=$(mao threads new 'no-orphans check' --remote-url "$url" --json | field id)
state=$(mao chat "$thread" 'Reply with exactly the word pong. Use no tools.' --agent claude-code --model claude-code/haiku --yes --remote-url "$url" --json | field state)
warm=$(keepers)
for _ in $(seq 1 $((idle_ms / 500 + 40))); do [ -z "$(keepers)" ] && break; sleep 0.5; done
reaped=$([ -z "$(keepers)" ] && echo true || echo false)
kill -TERM "$serve" 2>/dev/null
for _ in $(seq 1 60); do kill -0 "$serve" 2>/dev/null || break; sleep 0.5; done
stopped=$(kill -0 "$serve" 2>/dev/null && echo false || echo true)
serve=''
for _ in $(seq 1 60); do [ -z "$(of_home)" ] && break; sleep 0.5; done
left=$(of_home)
ok=$([ "$state" = completed ] && [ -n "$warm" ] && [ "$reaped" = true ] && [ "$stopped" = true ] && [ -z "$left" ] && echo true || echo false)
printf '{"state":"%s","warmKeeper":"%s","reapedWithin":"%sms+20s","reaped":%s,"serverStopped":%s,"leftAfter30s":"%s","ok":%s}\n' \
  "$state" "${warm% }" "$idle_ms" "$reaped" "$stopped" "${left% }" "$ok"
[ "$ok" = true ]
