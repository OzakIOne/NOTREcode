#!/usr/bin/env bash
# landq.sh — the fleet's landing queue: one consumer, an owned lock, one state per entry, nobody waits to enqueue.
#
#   landq.sh enqueue <branch>... [--by <who>]   queue lines (pushed fleet branches); prints `QUEUED <seq> <branch>`
#   landq.sh status [--json] [--all]            queued and running entries, the consumer, the lander it picked
#   landq.sh cancel <seq|branch>                cancel a queued entry (a running one finishes its gate)
#   landq.sh wait <seq> [--timeout <s>]         block until the entry is pushed, refused, cancelled or failed
#   landq.sh run                                the consumer: drain the queue through land-git.sh on the lander
#   landq.sh unlock                             remove a consumer lock whose owner is gone, unreachable or silent
#   landq.sh stats [--days N] [--json]          gate times: p50/p90 per task, full-run rate and reasons, slow gates
#   landq.sh landers                            probe each candidate and print whether it can land, and why not
#
# Landing fails over: a batch goes to the first `host` line of landq.conf (or $LANDQ_LANDERS) that answers, has
# the clone and proves it can push in principle (`git push --dry-run` through its own ssh alias). A host that cannot is
# skipped and named in the ledger: it never runs a gate it cannot land. A host the queue's `never=` line excludes never
# lands main (a spare box that crashes and runs one suite at a time stays a test shard).
# The lander never pushes main. It gates and leaves the verified commit in its clone; this queue host fetches that sha
# over ssh and pushes main itself, fast-forward only, so a sleeping or stale lander has nothing to push with. The push
# lock ($LANDQ_DIR/push.lock) names the lander, the batch, the token and a lease; output is pushed only when its token
# still names the lock (an aged lease is no reason), so a batch from an older consumer re-gates instead of landing.
# State (test map, known reds, flakes, gate records) is mirrored in $LANDQ_DIR/state, so any lander takes the next batch
# from the last good map.
#
# State lives in $LANDQ_DIR (default $NOTRECODE_FLEET_DIR/landq): `ledger.tsv` is append-only, one event per line
# (`<seq>\t<time>\t<branch>\t<state>\t<detail>`), and an entry's state is its last event. States: queued, running,
# pushed, refused, host-failed (requeued at most twice), cancelled. `status --json` adds `repro{sha,run}` and `tail` to a
# refused entry, read raw from the gate record the consumer mirrors in gates.jsonl: the failing commit, one command that
# reproduces the red step, and the log's last 40 lines (2026-12-08). `consumer.lock/owner` names the consumer (pid,
# host, start, command) and `consumer.lock/heartbeat` is rewritten every LANDQ_HEARTBEAT seconds (60). The lock is taken
# over at once when its pid is gone or its host does not answer, and after LANDQ_HEARTBEAT_STALE seconds (300) without
# a heartbeat; every entry it left running goes back to the queue, written down. A running batch has its own budget:
# LANDQ_MAX_SELECTED (600 s) while the lander runs a test selection, LANDQ_MAX_FULL (3600 s) for a line gated alone as
# full, LANDQ_MAX_BATCH_FULL (1500 s) for a batch the lander's select.note turns FULL; past it the consumer ends its own
# land-git process group and the batch is host-failed. Why: on 2026-12-06 two shell loops each waited on the other's
# lock for two hours (land-line ran land-remote.sh, which exited at once because another drainer held its lock).
# Heavy lines (2026-12-13: l-research-fold and l-web-testing each ran past the 1 500 s gate alone, then again inside a
# batch with four small lines): a line is gated alone, full, with every selected unit file sharded over the fleet
# (LAND_SHARD_ABOVE=0 for land-git), when its diff trips the toolchain rule or changes more than LANDQ_HEAVY_CHANGED
# files (150, about the p99 of a main commit), when an earlier gate of it selected more than LANDQ_HEAVY_SELECTED unit
# files (1000: 5 of the 6 recorded gates over 600 s, 27 of the 553 under it) or the whole project, or when it timed out
# before. A timed-out batch is requeued one line at a time; a line's second timeout refuses it with the next step.
set -uo pipefail
# Every location comes from landq.conf (written by setup-lander.sh --queue) or an explicit variable; nothing is derived
# from a home directory. LANDQ_CONFIG names the file (default: landq.conf beside this script). Keys: fleet, state, repo,
# delete_landed, main_check, retake_main, stats_cmd, never, origin, then ordered `host <name>[,ssh=<alias>][,config=<lander.conf on
# that host>][,when=unreachable][,cmd=<land-git command>]` lines: the failover order. `when=unreachable` makes a host the
# last resort: it is picked only when every earlier candidate is unreachable or down (the queue host itself, `local`).
CONF=${LANDQ_CONFIG:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/landq.conf}
CONF_HOSTS=()
if [ -f "$CONF" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    case $line in
      host\ *) CONF_HOSTS+=("${line#host }") ;;
      fleet=* | state=* | repo=* | delete_landed=* | main_check=* | retake_main=* | stats_cmd=* | never=* | origin=*) eval "conf_$line" ;;
    esac
  done <"$CONF"
elif [ -n "${LANDQ_CONFIG:-}" ]; then
  echo "landq: LANDQ_CONFIG=$LANDQ_CONFIG does not exist; write it with tooling/land-queue/setup-lander.sh --queue" >&2; exit 78
fi
FLEET=${NOTRECODE_FLEET_DIR:-${conf_fleet:-}}
[ -n "$FLEET" ] || { echo "landq: no fleet folder: write $CONF with tooling/land-queue/setup-lander.sh --queue --config $CONF --fleet <dir> … (or set NOTRECODE_FLEET_DIR)" >&2; exit 78; }
Q=${LANDQ_DIR:-$FLEET/landq}
L=$Q/ledger.tsv
LOCK=$Q/consumer.lock
HB_EVERY=${LANDQ_HEARTBEAT:-60}
HB_STALE=${LANDQ_HEARTBEAT_STALE:-300}
MAX_SELECTED=${LANDQ_MAX_SELECTED:-600}
MAX_FULL=${LANDQ_MAX_FULL:-3600}
MAX_BATCH_FULL=${LANDQ_MAX_BATCH_FULL:-1500}
HEAVY_CHANGED=${LANDQ_HEAVY_CHANGED:-150}
HEAVY_SELECTED=${LANDQ_HEAVY_SELECTED:-1000}
TOO_BIG="too big for the gate: split it or verify with test:remote and direct-push"
POLL=${LANDQ_POLL:-30}
# The lander's own lock dir (land-git.sh writes its pid there); a test points it at a scratch dir.
LANDER_LOCK=${LANDQ_LANDER_LOCK:-/tmp/land-git.lock}
BATCH=${LANDQ_BATCH:-4}
# A line whose own change trips the selector's toolchain rule runs the whole unit project: it is gated alone, so the
# lines around it keep their selection and no batch pays its full run (council 2026-12-07, Sol and DeepSeek Flash).
FULL_RE='^(pnpm-lock\.yaml|pnpm-workspace\.yaml|vitest\.config\.ts|\.node-version|tooling/vitest/)|(^|/)tsconfig[^/]*\.json$'
LANDER=${LANDQ_LANDER:-}
# Ordered candidates, first that can land takes the batch: LANDQ_LANDERS (or one LANDQ_LANDER) overrides the host lines
# of landq.conf, and its hosts take their config and command from LANDQ_LANDER_CONFIG and LANDQ_LAND_CMD. A host under
# `never` never lands: it takes test shards only.
declare -A H_SSH=() H_CONFIG=() H_CMD=() H_WHEN=()
for spec in "${CONF_HOSTS[@]:-}"; do
  [ -n "$spec" ] || continue
  name=${spec%%,*}; rest=${spec#"$name"}; rest=${rest#,}
  case $rest in *cmd=*) H_CMD[$name]=${rest#*cmd=}; rest=${rest%%cmd=*} ;; esac
  for kv in ${rest//,/ }; do case $kv in ssh=*) H_SSH[$name]=${kv#ssh=} ;; config=*) H_CONFIG[$name]=${kv#config=} ;; when=*) H_WHEN[$name]=${kv#when=} ;; esac; done
  CONF_LANDERS="${CONF_LANDERS:-}${CONF_LANDERS:+ }$name"
done
LANDERS=${LANDQ_LANDERS:-${LANDER:-${CONF_LANDERS:-}}}
[ -n "$LANDERS" ] || { echo "landq: no lander candidates: add --host lines to $CONF with tooling/land-queue/setup-lander.sh --queue" >&2; exit 78; }
LANDERS_NEVER=${LANDQ_LANDERS_NEVER:-${conf_never:-}}  # the queue's own `never=` line; no host name is baked in here
ssh_of() { echo "${H_SSH[$1]:-$1}"; }
config_of() { echo "${H_CONFIG[$1]:-${LANDQ_LANDER_CONFIG:-}}"; }
cmd_of() { echo "${H_CMD[$1]:-${LANDQ_LAND_CMD:-}}"; }
PUSHLOCK=$Q/push.lock
# The mirror of the lander's state, kept here so a failover host starts from the last good test map.
STATE=${LANDQ_STATE:-${conf_state:-$Q/state}}
# A probe result is cached for LANDQ_PROBE_TTL seconds (600): a batch does not re-ssh every candidate. A failed batch
# forgets its host at once, and an expired entry is reprobed.
PROBE_DIR=$Q/probe
PROBE_TTL=${LANDQ_PROBE_TTL:-600}
# A host that answered nothing during this consumer is skipped until the next consumer starts, so one dead host cannot
# burn every batch of a run.
DOWN_DIR=$Q/down
# The bare repo this host fetches a verified commit into and pushes main from (never another agent's checkout).
REPO=${LANDQ_REPO:-${conf_repo:-$Q/git}}
# Optional: unset means that step is off (no branch deletion, no main-check, stats from the mirror only).
DELETE_LANDED=${LANDQ_DELETE_LANDED:-${conf_delete_landed:-}}
MAIN_CHECK=${LANDQ_MAIN_CHECK:-${conf_main_check:-}}
# A command that retakes the captures main left stale and pushes them (tooling/land-queue/retake-main.sh, with its
# RETAKE_MAIN_WORKTREE): a capture conflict takes main's side, so main retakes after every push, never the line.
RETAKE_MAIN=${LANDQ_RETAKE_MAIN:-${conf_retake_main:-}}
STATS_CMD=${LANDQ_STATS_CMD:-${conf_stats_cmd:-}}
mkdir -p "$Q"; touch "$L"

now() { date '+%F %T'; }
event() { printf '%s\t%s\t%s\t%s\t%s\n' "$1" "$(now)" "$2" "$3" "${4:-}" >>"$L"; }
# The last event of every entry, in seq order: `<seq>\t<time>\t<branch>\t<state>\t<detail>`.
latest() { awk -F'\t' '{last[$1]=$0} END{for (s in last) print last[s]}' "$L" | sort -n; }
state_of() { latest | awk -F'\t' -v s="$1" '$1==s{print $4}'; }
# The lines still waiting for a consumer: what the consumer line counts, so `status` can say DEAD with a number.
pending_count() { latest | awk -F'\t' '$4=="queued"' | wc -l | tr -d ' '; }

# A short lock for writers of seq numbers (enqueue runs from many shells at once); never held across a landing.
with_seq_lock() {
  local tries=0
  until mkdir "$Q/.seq.lock" 2>/dev/null; do
    tries=$((tries + 1))
    # A writer that died inside the critical section: its lock is older than any enqueue takes.
    [ $tries -gt 50 ] && [ -n "$(find "$Q/.seq.lock" -maxdepth 0 -mmin +1 2>/dev/null)" ] && rm -rf "$Q/.seq.lock"
    sleep 0.1
  done
  "$@"; local rc=$?
  rmdir "$Q/.seq.lock"
  return $rc
}

enqueue_one() { # enqueue_one <branch> <by>
  local b=$1 by=$2 open seq
  open=$(latest | awk -F'\t' -v b="$b" '$3==b && ($4=="queued" || $4=="running"){print $1; exit}')
  if [ -n "$open" ]; then echo "QUEUED $open $b (already $(state_of "$open"))"; return 0; fi
  seq=$(($(cut -f1 "$L" | sort -n | tail -1 | grep -E '^[0-9]+$' || echo 0) + 1))
  event "$seq" "$b" queued "by=$by"
  echo "QUEUED $seq $b"
}

budget_of() { case $1 in *mode=full*) echo "$MAX_FULL" ;; *) echo "$MAX_SELECTED" ;; esac; }

# probe_lander <host>: 0 when the host can land — reachable over ssh, has its lander.conf (the `config=` of its host line)
# with every required key, the clone that config names with origin/main, the gate's node + pnpm + git, the land command's
# script, and can fetch origin. Prints the one-line reason it cannot land (empty on success): `missing-config` and
# `missing-scripts` name what to run. On success it keeps the paths that config names in $PROBE_DIR/<host>.env, which every
# later ssh to that host reads (clone, gates, test map, known reds, flakes, gate records, gate logs). Under the queue-host
# push (C) a lander fetches only; LANDQ_REQUIRE_PUSH=1 also proves `git push --dry-run` through its own ssh alias.
# rssh <host> <command>: the same command on a fleet host or, for `local`, on this queue host (the last-resort lander).
local_host() { [ "$1" = local ] || [ "$1" = "$(hostname -s)" ]; }
rssh() { local h=$1; shift; if local_host "$h"; then bash -c "$*"; else ssh -n -o ConnectTimeout=8 -o BatchMode=yes -o ServerAliveInterval=5 -o ServerAliveCountMax=3 "$(ssh_of "$h")" "$*"; fi; }
# rpath <host> <path>: an scp/rsync/git location on that host (a plain path for `local`).
rpath() { if local_host "$1"; then echo "$2"; else echo "$(ssh_of "$1"):$2"; fi; }
ENV_KEYS="LANDER_CLONE LANDER_WT LANDER_GATES LANDER_GATE_LOGS LANDER_TEST_MAP LANDER_KNOWN_REDS LANDER_FLAKES LANDER_GATES_FILE LANDER_SHARD_HOSTS"
# henv <host> <KEY>: a path from that host's lander.conf, as its last successful probe reported it.
henv() { [ -f "$PROBE_DIR/$1.env" ] && sed -n "s/^$2=//p" "$PROBE_DIR/$1.env" | tail -1; }

probe_lander() {
  local h=$1 why proof fail=cannot-fetch at cached force=${2:-0} cfg cmd script out sh="bash -lc"
  mkdir -p "$PROBE_DIR"
  if [ "$force" != 1 ] && [ -f "$PROBE_DIR/$h" ]; then
    IFS='|' read -r at cached <"$PROBE_DIR/$h"
    # An ok without the paths it reported (a probe from before lander.conf) is probed again.
    if [ $(( $(date +%s) - ${at:-0} )) -lt "$PROBE_TTL" ] && { [ "$cached" != ok ] || [ -s "$PROBE_DIR/$h.env" ]; }; then
      [ "$cached" = ok ] && return 0
      echo "$cached"; return 1
    fi
  fi
  proof='GIT_SSH_COMMAND="ssh -o ConnectTimeout=10 -o BatchMode=yes" git fetch --dry-run origin main'
  [ "${LANDQ_REQUIRE_PUSH:-0}" = 1 ] && { proof='GIT_SSH_COMMAND="ssh -o ConnectTimeout=10 -o BatchMode=yes" git push --dry-run origin origin/main:main'; fail=cannot-push; }
  # This host runs the probe in its own environment; a remote one in a login shell (its PATH as its owner sees it).
  if local_host "$h"; then sh="bash -c"; else
    ssh -n -o ConnectTimeout=5 -o BatchMode=yes -o ServerAliveInterval=5 -o ServerAliveCountMax=3 "$(ssh_of "$h")" true >/dev/null 2>&1 \
      || { printf '%s|%s\n' "$(date +%s)" unreachable >"$PROBE_DIR/$h" 2>/dev/null; echo "unreachable"; return 1; }
  fi
  cfg=$(config_of "$h"); cmd=$(cmd_of "$h")
  # The land command's own script (the first *.sh word of `cmd=`) must exist there: a host without it is skipped.
  script=$(printf '%s\n' "$cmd" | tr ' ' '\n' | grep -m1 '\.sh$')
  if [ -z "$cfg" ] || [ -z "$cmd" ]; then why="missing-config"
  else
    out=$(rssh "$h" "$sh 'c=$cfg; [ -f \"\$c\" ] || { echo missing-config; exit 1; }; . \"\$c\"; [ -n \"\${LANDER_PATH:-}\" ] && export PATH=\"\$LANDER_PATH:\$PATH\"; for k in $ENV_KEYS; do [ -n \"\${!k:-}\" ] || { echo missing-config:\$k; exit 1; }; done; [ -z \"$script\" ] || [ -f $script ] || { echo missing-scripts:$script; exit 1; }; cd \"\$LANDER_CLONE\" || { echo no-clone; exit 1; }; command -v node >/dev/null && command -v pnpm >/dev/null && command -v git >/dev/null || { echo no-node-pnpm; exit 1; }; git rev-parse --verify -q origin/main >/dev/null || { echo no-origin-main; exit 1; }; for t in tooling/land-queue/gates-main.ts tooling/land-shard/shard-unit.sh tooling/land-shard/rerun-alone.sh tooling/land-line/set-budgets.sh; do git show origin/main:\$t >/dev/null 2>&1 || { echo missing-scripts:\$t; exit 1; }; done; $proof >/dev/null 2>&1 || { echo $fail; exit 1; }; for k in $ENV_KEYS; do echo \"@env \$k=\${!k}\"; done'" 2>&1) \
      && { printf '%s\n' "$out" | sed -n 's/^@env //p' >"$PROBE_DIR/$h.env"; why=""; } \
      || { why=$(printf '%s\n' "$out" | grep -v '^@env ' | tail -1); why=${why:-$fail}; }
  fi
  if [ -n "$why" ]; then
    case $why in
      missing-config*) why="$why (write ${cfg:-its lander.conf} on $h with tooling/land-queue/setup-lander.sh, and name it in $CONF: host $h,config=…,cmd=…)";;
      no-clone*) why="no-clone (the clone LANDER_CLONE names in $cfg is missing on $h)";;
      no-node-pnpm*) why="no-node-pnpm (install node+pnpm on $h, or set its LANDER_PATH with setup-lander.sh --path)";;
      missing-scripts:tooling*) why="$why (deploy main: the gate runs its helpers from the gated tree)";;
      missing-scripts*) why="$why (copy the land command's script to $h)";;
    esac
    printf '%s|%s\n' "$(date +%s)" "$(printf '%s' "$why" | tr '\n' ' ')" >"$PROBE_DIR/$h.tmp" && mv "$PROBE_DIR/$h.tmp" "$PROBE_DIR/$h"
    echo "$why"; return 1
  fi
  printf '%s|%s\n' "$(date +%s)" ok >"$PROBE_DIR/$h.tmp" && mv "$PROBE_DIR/$h.tmp" "$PROBE_DIR/$h"
  return 0
}

# probe_forget <host>: a host that just failed a batch is probed again before it is trusted with the next one.
probe_forget() { rm -f "$PROBE_DIR/$1" 2>/dev/null; }

# choose_lander <seq> <branch>: sets LANDER to the first candidate that can land the batch; a skipped candidate leaves a
# ledger event naming it (the entry stays queued), and $Q/lander + $Q/lander.skipped feed `status`. 1 when none can.
choose_lander() {
  local s=$1 b=$2 h why skip="" answered=""
  LANDER=""
  for h in $LANDERS; do
    case " $LANDERS_NEVER " in
      *" $h "*) why="never-lands" ;;
      *) if [ "${H_WHEN[$h]:-}" = unreachable ] && [ -n "$answered" ]; then why="last resort, and${answered%,} answered"
         elif [ -f "$DOWN_DIR/$h" ]; then why="down after a failed batch"
         else why=$(probe_lander "$h") && { LANDER=$h; break; }; fi ;;
    esac
    case $why in unreachable* | down* | never-lands | last\ resort*) ;; *) answered="$answered $h," ;; esac
    skip="$skip$h ($why), "
    [ -n "$s" ] && event "$s" "$b" queued "lander $h skipped: $why"
  done
  printf '%s\n' "${LANDER:-none}" >"$Q/lander"
  printf '%s\n' "${skip%, }" >"$Q/lander.skipped"
  [ -n "$LANDER" ]
}

# The push lock lives here: which lander holds the batch, the token its output must carry, and a lease that ends after
# the batch's budget. A verified commit is pushed only while the lock holds its token, never from an older consumer's batch.
push_lock_begin() { # push_lock_begin <seq> <branches> <budget-seconds>
  local at; at=$(date +%s)
  PUSH_TOKEN="$at-$$-$1"
  printf '%s\t%s\t%s\t%s\t%s\n' "$PUSH_TOKEN" "${LANDER:-none}" "$2" "$at" "$((at + $3 + 120))" >"$PUSHLOCK.tmp" && mv "$PUSHLOCK.tmp" "$PUSHLOCK"
}
# push_lock_ours <token>: the lock still names this batch. 2026-12-08 (it was push_lock_valid, which also required the
# lease, the first gate's budget + 120 s): a batch that bisects runs several gates under one lock, so two green batches
# (16:10 l-r92-keeper, 17:16 l-main-reds/l-r92-inbox/l-r93-skills) were refused "verified commit not pushed twice
# (lease-expired)" while their consumer was alive and beating. Ownership is the token: a consumer that takes the lock
# over writes its own, and a dead consumer pushes nothing. What keeps main safe is push_verified's fast-forward check,
# which re-checks that main did not move, so an aged lease is no reason to refuse a verified commit.
push_lock_ours() { local tok; [ -f "$PUSHLOCK" ] && IFS=$'\t' read -r tok _ <"$PUSHLOCK" && [ "$tok" = "$1" ]; }
push_lock_end() { [ -f "$PUSHLOCK" ] && { push_lock_ours "${PUSH_TOKEN:-none}" && rm -f "$PUSHLOCK"; }; true; }

# The verified commit: the lander leaves it in its clone (branch `_lander`), this host fetches it and pushes main.
ensure_repo() {
  [ -f "$REPO/HEAD" ] && return 0
  mkdir -p "$REPO" && git init -q --bare "$REPO" || return 1
  local url=${LANDQ_ORIGIN_URL:-${conf_origin:-}}
  [ -n "$url" ] || { echo "landq: $REPO has no repo yet and no origin: set origin in $CONF (setup-lander.sh --queue --origin <url>)" >&2; return 1; }
  git --git-dir="$REPO" remote add origin "$url"
}

fetch_verified() { # fetch_verified <lander> <sha>
  ensure_repo || return 1
  local clone; clone=$(henv "$1" LANDER_CLONE)
  [ -n "$clone" ] || return 1
  git --git-dir="$REPO" fetch -q --no-tags "$(rpath "$1" "$clone")" "$2" 2>/dev/null && return 0
  # A server that refuses an arbitrary sha still advertises the staging branch the gate just moved.
  git --git-dir="$REPO" fetch -q --no-tags "$(rpath "$1" "$clone")" refs/heads/_lander:refs/landq/lander 2>/dev/null \
    && [ "$(git --git-dir="$REPO" rev-parse refs/landq/lander 2>/dev/null)" = "$2" ]
}

push_verified() { # push_verified <sha> → 0 pushed; 1 with the reason when main moved or the push was refused
  ensure_repo || { echo "no-push-repo"; return 1; }
  git --git-dir="$REPO" fetch -q --no-tags origin main 2>/dev/null || { echo "cannot-fetch-origin"; return 1; }
  git --git-dir="$REPO" merge-base --is-ancestor origin/main "$1" 2>/dev/null || { echo "main-moved"; return 1; }
  git --git-dir="$REPO" push -q origin "$1:refs/heads/main" 2>/dev/null || { echo "push-refused"; return 1; }
  return 0
}

# The mirror: test map and read traces from the primary lander (main-check writes them there), known reds, flakes and
# gate records from whichever host just gated. Pushed to a failover host before its batch.
sync_state_from() {
  local runner=$1 src=$1 h
  mkdir -p "$STATE/test-map" "$STATE/gate-logs"
  for h in $LANDERS; do
    [ -f "$PROBE_DIR/$h.env" ] || continue
    rssh "$h" true >/dev/null 2>&1 && { src=$h; break; }
  done
  [ -f "$PROBE_DIR/$src.env" ] && rsync -a --timeout=30 "$(rpath "$src" "$(henv "$src" LANDER_TEST_MAP)")/" "$STATE/test-map/" 2>/dev/null
  [ -f "$PROBE_DIR/$runner.env" ] || return 0
  rsync -a --timeout=30 "$(rpath "$runner" "$(henv "$runner" LANDER_GATE_LOGS)")/" "$STATE/gate-logs/" 2>/dev/null
  scp -q -o ConnectTimeout=8 "$(rpath "$runner" "$(henv "$runner" LANDER_KNOWN_REDS)")" "$STATE/known-reds.txt" 2>/dev/null
  scp -q -o ConnectTimeout=8 "$(rpath "$runner" "$(henv "$runner" LANDER_FLAKES)")" "$STATE/flakes.txt" 2>/dev/null
  scp -q -o ConnectTimeout=8 "$(rpath "$runner" "$(henv "$runner" LANDER_GATES_FILE)")" "$STATE/gates.jsonl" 2>/dev/null
  return 0
}

sync_state_to() { # sync_state_to <host>: a failover host starts from the mirror, never from a stale map of its own
  local h=$1 tm
  [ "$h" = "${LANDERS%% *}" ] && return 0
  [ -d "$STATE/test-map" ] || sync_state_from "$h"
  tm=$(henv "$h" LANDER_TEST_MAP); [ -n "$tm" ] || return 0
  rssh "$h" "mkdir -p '$tm' '$(henv "$h" LANDER_GATE_LOGS)'" >/dev/null 2>&1 || true
  rsync -a --timeout=30 "$STATE/test-map/" "$(rpath "$h" "$tm")/" 2>/dev/null || true
  [ -f "$STATE/known-reds.txt" ] && scp -q -o ConnectTimeout=8 "$STATE/known-reds.txt" "$(rpath "$h" "$(henv "$h" LANDER_KNOWN_REDS)")" 2>/dev/null
  [ -f "$STATE/flakes.txt" ] && scp -q -o ConnectTimeout=8 "$STATE/flakes.txt" "$(rpath "$h" "$(henv "$h" LANDER_FLAKES)")" 2>/dev/null
  [ -f "$STATE/gates.jsonl" ] && scp -q -o ConnectTimeout=8 "$STATE/gates.jsonl" "$(rpath "$h" "$(henv "$h" LANDER_GATES_FILE)")" 2>/dev/null
  return 0
}

# The gate record is computed on the lander but appended here, after the push: a gate that never lands records nothing
# under a pushed verdict (a refused gate still records its honest verdict).
append_gate_records() { # append_gate_records <lander> <output-file> [pushed]
  local h=$1 out=$2 json file
  json=$(sed -n 's/^GATE_RECORD //p' "$out")
  file=$(henv "$h" LANDER_GATES_FILE)
  [ -n "$json" ] && [ -n "$file" ] || return 0
  [ "${3:-}" = pushed ] && json=$(printf '%s\n' "$json" | sed 's/"verdict":"READY"/"verdict":"PUSHED"/')
  if local_host "$h"; then printf '%s\n' "$json" >>"$file"
  else printf '%s\n' "$json" | ssh -o ConnectTimeout=8 -o BatchMode=yes "$(ssh_of "$h")" "cat >> '$file'" 2>/dev/null || true; fi
  return 0
}

owner_alive() { # 0 when the lock's owner runs, answers, beats and has no batch far past its budget
  [ -f "$LOCK/owner" ] || return 1
  local pid host started beat t
  read -r pid host started _ <"$LOCK/owner"
  if [ "$host" = "$(hostname -s)" ]; then kill -0 "$pid" 2>/dev/null || return 1
  else ssh -n -o ConnectTimeout=5 -o BatchMode=yes "$host" "kill -0 $pid" >/dev/null 2>&1 || return 1; fi
  beat=$(cat "$LOCK/heartbeat" 2>/dev/null || echo "$started"); t=$(date +%s)
  [ $((t - beat)) -gt "$HB_STALE" ] && return 1
  # A consumer whose own watchdog did not end a batch: that batch is past its budget by more than a heartbeat timeout.
  latest | awk -F'\t' '$4=="running"{print $2"\t"$5}' | while IFS=$'\t' read -r at detail; do
    [ $((t - $(date -j -f '%F %T' "$at" +%s 2>/dev/null || date -d "$at" +%s))) -gt $(($(budget_of "$detail") + HB_STALE)) ] && echo overdue
  done | grep -q overdue && return 1
  return 0
}

# The lock is ours while its owner file names this pid on this host; a consumer that took it over wrote its own.
lock_ours() { local pid host; read -r pid host _ <"$LOCK/owner" 2>/dev/null && [ "$pid" = "$$" ] && [ "$host" = "$(hostname -s)" ]; }
# Read, compare, then remove: never the lock of a consumer that took this one's over (2026-12-10 00:15).
release_lock() { lock_ours && rm -rf "$LOCK"; true; }

take_lock() {
  local why="left running by a consumer that exited mid-batch"
  if mkdir "$LOCK" 2>/dev/null; then :; elif owner_alive; then return 1; else
    why="consumer $(cut -d' ' -f1,2 "$LOCK/owner" 2>/dev/null) gone"
    rm -rf "$LOCK" && mkdir "$LOCK" || return 1
  fi
  echo "$$ $(hostname -s) $(date +%s) landq run" >"$LOCK/owner"
  # Only the lock holder starts batches and this one has not: anything still running was left by a consumer that is
  # gone, whether it was taken over or released the lock on its way out, so it goes back to the queue.
  latest | awk -F'\t' '$4=="running"{print $1"\t"$3}' | while IFS=$'\t' read -r s b; do event "$s" "$b" queued "requeued: $why"; done
  date +%s >"$LOCK/heartbeat"
  # The heartbeat runs beside the landing, so a long gate never looks like a dead consumer; it stops with the lock.
  (while sleep "$HB_EVERY"; do lock_ours || exit 0; date +%s >"$LOCK/heartbeat"; done) &
  HB=$!
  trap 'kill $HB 2>/dev/null; release_lock' EXIT
}

# Fleet scripts and people still append to land-remote.txt: each line there is an enqueue.
import_legacy() {
  [ -s "$FLEET/land-remote.txt" ] || return 0
  mv "$FLEET/land-remote.txt" "$Q/.import.$$"
  while read -r b; do [ -n "$b" ] && with_seq_lock enqueue_one "$b" land-remote.txt >/dev/null; done <"$Q/.import.$$"
  rm -f "$Q/.import.$$"
}

host_failed() { # host_failed <seq> <branch> <why>: requeued twice, then refused
  case $3 in "gate over its"*) timed_out "$@"; return ;; esac
  if [ "$(awk -F'\t' -v s="$1" '$1==s && $4=="host-failed"' "$L" | wc -l)" -lt 2 ]; then event "$1" "$2" host-failed "$3"; event "$1" "$2" queued "requeued after a host failure"
  else event "$1" "$2" refused "host failed three times: $3"; fi
}

# timeouts_of <seq>: how many of this entry's gates the consumer ended past their budget.
timeouts_of() { awk -F'\t' -v s="$1" '$1==s && $4=="host-failed" && index($5, "gate over its")==1' "$L" | wc -l | tr -d ' '; }

# timed_out <seq> <branch> <why>: a gate past its budget. The line goes back alone (next_batch reads the timeout), never
# into a batch whose small lines it would kill again; its second timeout refuses it, because a third gate would spend
# the same budget on the same answer.
timed_out() {
  local before; before=$(timeouts_of "$1")
  event "$1" "$2" host-failed "$3"
  if [ "$before" -ge 1 ]; then event "$1" "$2" refused "$TOO_BIG ($3, twice)"; else event "$1" "$2" queued "requeued alone after a timeout"; fi
}

record_verdicts() { # record_verdicts <seq:branch>... < lander output
  local out; out=$(cat)
  printf '%s\n' "$out" >>"$FLEET/land-queue.log"
  for sb in "$@"; do
    local s=${sb%%:*} b=${sb#*:} v kind detail
    v=$(printf '%s\n' "$out" | grep -E "^VERDICT agent-imp-$b " | tail -1)
    kind=$(echo "$v" | awk '{print $3}'); detail=$(echo "$v" | cut -d' ' -f4- | cut -c1-300)
    case $kind in
      PUSHED) event "$s" "$b" pushed "$detail" ;;
      READY) if [ -n "${PUSH_WHY:-}" ]; then event "$s" "$b" queued "verified commit not pushed: $PUSH_WHY; re-gating"
             else event "$s" "$b" refused "READY from the lander with no push"; fi ;;
      HOST_FAILED) host_failed "$s" "$b" "$detail" ;;
      NO_TIP) event "$s" "$b" pushed "already on main" ;;
      "") if [ -n "${OVER:-}" ]; then host_failed "$s" "$b" "$OVER"; else event "$s" "$b" refused "no verdict from the lander"; fi ;;
      *) event "$s" "$b" refused "$kind $detail" ;;
    esac
  done
  if [ -n "$MAIN_CHECK" ] && printf '%s\n' "$out" | grep -q ' PUSHED '; then (cd "$FLEET" && nohup bash "$MAIN_CHECK" >>main-check.log 2>&1 &); fi
  if [ -n "$RETAKE_MAIN" ] && printf '%s\n' "$out" | grep -q ' PUSHED '; then (cd "$FLEET" && nohup bash -c "$RETAKE_MAIN" >>retake-main.log 2>&1 &); fi
  scp -q -o ConnectTimeout=8 "$(rpath "$LANDER" "$(henv "$LANDER" LANDER_KNOWN_REDS)")" "$FLEET/known-reds.txt" 2>/dev/null || true
  scp -q -o ConnectTimeout=8 "$(rpath "$LANDER" "$(henv "$LANDER" LANDER_FLAKES)")" "$FLEET/flakes.txt" 2>/dev/null || true
  # The lander's gate records (one JSON line per gate, tooling/land-queue/gates.ts), mirrored beside the ledger.
  scp -q -o ConnectTimeout=8 "$(rpath "$LANDER" "$(henv "$LANDER" LANDER_GATES_FILE)")" "$Q/gates.jsonl" 2>/dev/null || true
  sync_state_from "$LANDER"
}

full_lane() { # full_lane <branch>...: `<branch> <why>` for each whose own diff against main trips FULL_RE or changes more than HEAVY_CHANGED files, asked of any lander's clone
  local h out
  for h in ${LANDER:-} $LANDERS; do
    [ -f "$PROBE_DIR/$h.env" ] || continue
    out=$(rssh "$h" "cd '$(henv "$h" LANDER_CLONE)' && git fetch -q origin && for b in $*; do f=\$(git diff --name-only origin/main...origin/\$b 2>/dev/null); t=0; [ -n \"\$f\" ] && printf '%s\n' \"\$f\" | grep -qE '$FULL_RE' && t=1; echo \"\$b \$(printf '%s\n' \"\$f\" | grep -c .) \$t\"; done" 2>/dev/null) || continue
    printf '%s\n' "$out" | while read -r b n t; do
      [ -n "$b" ] || continue
      if [ "$t" = 1 ]; then echo "$b toolchain files"; elif [ "${n:-0}" -gt "$HEAVY_CHANGED" ]; then echo "$b $n changed files"; fi
    done
    return 0
  done
  return 0
}

# heavy_lines <seq:branch>...: `<branch> <why>` for each candidate that is gated alone: one that timed out before, one an
# earlier gate (the mirrored gates.jsonl) ran full or with more than HEAVY_SELECTED selected files, and full_lane's.
heavy_lines() {
  local sb
  for sb in "$@"; do [ "$(timeouts_of "${sb%%:*}")" -ge 1 ] && echo "${sb#*:} timed out before"; done
  [ -s "$Q/gates.jsonl" ] && for sb in "$@"; do
    awk -v b="\"${sb#*:}\"" -v n="$HEAVY_SELECTED" -v name="${sb#*:}" '
      match($0, /"lines":\[[^]]*\]/) && index(substr($0, RSTART, RLENGTH), b) {
        if (index($0, "\"mode\":\"full\"")) why = "an earlier gate ran the whole project"
        else if (match($0, /"selectedFiles":[0-9]+/) && substr($0, RSTART + 16, RLENGTH - 16) + 0 > n) why = "an earlier gate selected " substr($0, RSTART + 16, RLENGTH - 16) " files"
      }
      END { if (why != "") print name " " why }' "$Q/gates.jsonl"
  done
  full_lane $(for sb in "$@"; do printf '%s ' "${sb#*:}"; done)
}

# The next batch: the queue's FIFO prefix, up to BATCH lines, never waiting to fill it. A heavy line (heavy_lines) ends
# the prefix before it, and is a batch of one when it heads the queue.
# Prints `full <why>` or `selected` first, then the batch's `<seq>:<branch>` lines.
next_batch() {
  local cands=() heavy sb why
  while IFS=$'\t' read -r s _ b _ _; do cands+=("$s:$b"); [ ${#cands[@]} -ge "$BATCH" ] && break; done < <(latest | awk -F'\t' '$4=="queued"')
  [ ${#cands[@]} = 0 ] && return 0
  heavy=$(heavy_lines "${cands[@]}")
  why=$(printf '%s\n' "$heavy" | awk -v b="${cands[0]#*:}" '$1==b { sub(/^[^ ]+ /, ""); print; exit }')
  [ -n "$why" ] && { printf 'full %s\n%s\n' "$why" "${cands[0]}"; return 0; }
  echo selected
  for sb in "${cands[@]}"; do printf '%s\n' "$heavy" | awk -v b="${sb#*:}" '$1==b{f=1} END{exit !f}' && break; echo "$sb"; done
}

# verify_landing <out>: every LANDED line names the token and a verified commit. This host fetches those commits and pushes
# main fast-forward only, in order. 0 all pushed, 1 some not (PUSH_WHY says why; they stay READY and re-gate), 2 nothing
# to push (the lander refused the batch).
verify_landing() {
  local out=$1 shas sha token ok="" last="" pattern
  cp "$out" "$out.pushed"
  shas=$(awk '/^LANDED /{print $3}' "$out" | awk '!seen[$0]++')
  [ -n "$shas" ] || return 2
  token=$(awk '/^LANDED /{print $2}' "$out" | sort -u | tr -d ' \n')
  if [ "$token" != "$PUSH_TOKEN" ]; then PUSH_WHY="token-mismatch"; echo "$PUSH_WHY"; return 1; fi
  if ! push_lock_ours "$PUSH_TOKEN"; then PUSH_WHY="lock-taken"; echo "$PUSH_WHY"; return 1; fi
  for sha in $shas; do
    if fetch_verified "$LANDER" "$sha"; then
      last=$(push_verified "$sha") && ok="$ok $sha" || last=${last:-push-refused}
    else last=fetch-failed; fi
  done
  # The READY verdicts of what this host pushed become PUSHED; the rest stay READY and re-gate (see record_verdicts).
  if [ -n "$ok" ]; then
    pattern=$(printf '%s\n' $ok | paste -sd'|' -)
    sed -E "/ ($pattern) gate/s/ READY / PUSHED /" "$out" >"$out.pushed"
  fi
  [ -z "$last" ] && return 0
  PUSH_WHY=$last; echo "$PUSH_WHY"
  return 1
}

# land <mode> <seq:branch>...: one batch on the lander, under its budget. The budget grows from the selected one to the
# full one when the lander says it runs the whole unit project; past it, the consumer ends the land-git process group it
# started (by the pid the lander's lock names, never by a pattern) and the batch is host-failed.
land_batch() {
  local mode=$1; shift
  local out=$Q/.out.$$ start budget sp branches why vr sshrc
  start=$(date +%s); budget=$(budget_of "mode=$mode"); OVER=""; PUSH_WHY=""; VERIFY_FAIL=0
  branches=$(for sb in "$@"; do printf '%s ' "${sb#*:}"; done)
  push_lock_begin "${1%%:*}" "$branches" "$budget"
  # Every run names the lander's own config: land-git reads every path from it, never from a home directory.
  # A line gated alone as full shards every unit file it selects over the fleet (shard-unit.sh), however small the
  # lander thinks the work is.
  local shard=""; [ "$mode" = full ] && shard="LAND_SHARD_ABOVE=0 "
  local run="LANDQ_TOKEN=$PUSH_TOKEN LANDER_CONFIG=$(config_of "$LANDER") $shard$(cmd_of "$LANDER") $branches"
  # Job control gives a local lander its own process group: the budget kill below ends that group, and without it the
  # group is this consumer's, which then died between the READY verdicts and the push (2026-12-09, twice).
  if local_host "$LANDER"; then set -m; bash -c "$run" >"$out" 2>&1 </dev/null & set +m
  else ssh -o ServerAliveInterval=30 "$(ssh_of "$LANDER")" "$run" >"$out" 2>&1 & fi
  sp=$!
  while kill -0 "$sp" 2>/dev/null; do
    sleep "$POLL"
    # A batch the lander turns into a full run keeps the batch budget: only a line gated alone gets the hour.
    if [ "$mode" = selected ] && rssh "$LANDER" "grep -q FULL '$(henv "$LANDER" LANDER_GATES)/select.note'" >/dev/null 2>&1; then
      mode=full; if [ $# -gt 1 ]; then budget=$MAX_BATCH_FULL; else budget=$MAX_FULL; fi
    fi
    if [ $(($(date +%s) - start)) -gt "$budget" ] && kill -0 "$sp" 2>/dev/null; then
      OVER="gate over its ${budget} s budget ($mode)"
      rssh "$LANDER" "p=\$(cat '$LANDER_LOCK/pid' 2>/dev/null) && [ -n \"\$p\" ] && kill -- -\$(ps -o pgid= -p \"\$p\" | tr -d ' ') 2>/dev/null; true" >/dev/null 2>&1
      kill "$sp" 2>/dev/null
      break
    fi
  done
  wait "$sp" 2>/dev/null; sshrc=$?
  # A lander that answered nothing (ssh died, the host slept, the connection dropped) failed as a host, not as the line:
  # forget its probe and requeue the batch so the next candidate runs it. A partial answer without a verdict is the same.
  if ! grep -q '^VERDICT ' "$out" && { [ "$sshrc" != 0 ] || [ ! -s "$out" ]; }; then
    why=${OVER:-"lander $LANDER answered nothing (ssh $sshrc)"}
    # Our own budget kill is not a dead host: only an answer that never came forgets the probe and skips the host.
    if [ -z "$OVER" ]; then
      probe_forget "$LANDER"; mkdir -p "$DOWN_DIR" && printf '%s\n' "$(date +%s) ssh $sshrc" >"$DOWN_DIR/$LANDER"
    fi
    for sb in "$@"; do host_failed "${sb%%:*}" "${sb#*:}" "$why"; done
    push_lock_end; rm -f "$out"; OVER=""; return 0
  fi
  why=$(verify_landing "$out"); vr=$?
  [ -n "${OVER:-}" ] && probe_forget "$LANDER"
  case $vr in
    0)
      append_gate_records "$LANDER" "$out" pushed
      # Delete branch on merge, from this host now that it is the one that pushes (owner, 2026-12-07).
      if [ -f "$DELETE_LANDED" ]; then
        ( cd "$REPO" 2>/dev/null && { printf '%s ' "$(date '+%F %T')"; timeout 60 bash "$DELETE_LANDED" origin $branches; } ) >>"$FLEET/delete-landed.log" 2>&1 || true
      fi
      record_verdicts "$@" <"$out.pushed" ;;
    2) append_gate_records "$LANDER" "$out"; record_verdicts "$@" <"$out" ;;
    *) append_gate_records "$LANDER" "$out"; PUSH_WHY=$why; VERIFY_FAIL=1
       case $why in fetch-failed|token-mismatch) probe_forget "$LANDER";; esac
       printf '%s\n' "$out" >>"$FLEET/land-queue.log"
       record_verdicts "$@" <"$out.pushed" ;;
  esac
  push_lock_end; rm -f "$out" "$out.pushed"; OVER=""
}

run() {
  take_lock || { echo "landq: consumer already running ($(cat "$LOCK/owner" 2>/dev/null))"; return 0; }
  rm -rf "$DOWN_DIR"
  local verify_fails=0
  while :; do
    # A consumer whose lock was taken over leaves the queue to the new owner, which requeued what this one ran.
    lock_ours || { echo "landq: lock taken over by $(cat "$LOCK/owner" 2>/dev/null || echo nobody); stopping"; break; }
    import_legacy
    local picked=() sb mode="" heavy=""
    while read -r sb; do [ -z "$mode" ] && { mode=${sb%% *}; [ "$sb" != "$mode" ] && heavy=" (heavy: ${sb#* })"; continue; }; [ -n "$sb" ] && picked+=("$sb"); done < <(next_batch)
    [ ${#picked[@]} = 0 ] && break
    if ! choose_lander "${picked[0]%%:*}" "${picked[0]#*:}"; then
      for sb in "${picked[@]}"; do event "${sb%%:*}" "${sb#*:}" queued "no lander can land it ($LANDERS: $(cat "$Q/lander.skipped" 2>/dev/null))"; done
      break
    fi
    for sb in "${picked[@]}"; do event "${sb%%:*}" "${sb#*:}" running "batch of ${#picked[@]} on $LANDER mode=$mode$heavy"; done
    sync_state_to "$LANDER"
    land_batch "$mode" "${picked[@]}"
    # A verified commit this host could not push (main moved, lock taken over) re-gates; twice in a row refuses the batch
    # rather than spin on a lander whose output never matches the batch this consumer started.
    if [ "${VERIFY_FAIL:-0}" = 1 ]; then
      verify_fails=$((verify_fails + 1))
      [ "$verify_fails" -ge 2 ] && { for sb in "${picked[@]}"; do event "${sb%%:*}" "${sb#*:}" refused "verified commit not pushed twice ($PUSH_WHY)"; done; verify_fails=0; }
    else verify_fails=0; fi
  done
}

# consumer_state <pending>: one sentence saying whether anything drains the queue, and the exact command when nothing
# does. `consumer: none` read the same for an empty queue (nothing to do) and for lines waiting behind a consumer that
# died (2026-12-12: lines sat for hours while status said "none"), so the line now names the state, how old the
# consumer's lease is, and the recovery command with the count it would drain.
consumer_state() {
  local pending=$1 pid host started beat age=0 idle_stale="" dead_stale=""
  if [ -f "$LOCK/owner" ]; then
    read -r pid host started _ <"$LOCK/owner"
    if owner_alive; then
      beat=$(cat "$LOCK/heartbeat" 2>/dev/null || echo "$started")
      case $beat in ''|*[!0-9]*) beat=$started ;; esac
      case $beat in ''|*[!0-9]*) beat=$(date +%s) ;; esac
      age=$(( $(date +%s) - beat )); [ "$age" -lt 0 ] && age=0
      echo "alive (pid $pid on $host, lease ${age}s old, $pending lines pending)"
      return
    fi
    idle_stale="; a stale lock is left by pid ${pid:-?} on ${host:-?} — bash landq.sh unlock clears it"
    dead_stale=" (stale lock from pid ${pid:-?} on ${host:-?})"
  fi
  if [ "$pending" -eq 0 ]; then
    echo "idle (no pending lines${idle_stale})"
    return
  fi
  echo "DEAD — $pending lines pending${dead_stale}, run: nohup bash landq.sh run >> landq/consumer.log 2>&1 &"
}

status() {
  local json=0 all=0
  for a in "$@"; do case $a in --json) json=1 ;; --all) all=1 ;; esac; done
  local pending consumer lander="none" skipped=""
  pending=$(pending_count)
  consumer=$(consumer_state "$pending")
  [ -f "$Q/lander" ] && lander=$(cat "$Q/lander")
  [ -s "$Q/lander.skipped" ] && skipped=$(cat "$Q/lander.skipped")
  if [ $json = 1 ]; then
    # A refusal's gate record is the one place its `repro{sha,run}` and kept `tail` live; splice the record's own JSON
    # fragment in, so the two fields are never re-escaped here (2026-12-08, land-parity #2).
    latest | awk -F'\t' -v consumer="$consumer" -v pending="$pending" -v all=$all -v lander="$lander" -v landers="$LANDERS" -v skipped="$skipped" -v gates="$Q/gates.jsonl" '
      BEGIN{while ((getline rec < gates) > 0) {
          frag = ""
          if (match(rec, /,"repro":/)) { frag = substr(rec, RSTART); sub(/}$/, "", frag) }
          if (frag != "" && match(rec, /"lines":\[[^]]*\]/)) {
            inner = substr(rec, RSTART + 9, RLENGTH - 10); n = split(inner, parts, /","/)
            for (i = 1; i <= n; i++) { b = parts[i]; gsub(/^"|"$/, "", b); if (b != "") F[b] = frag }
          }
        }
        close(gates)
        printf "{\"consumer\":\"%s\",\"pending\":%s,\"lander\":\"%s\",\"landers\":\"%s\",\"skipped\":\"%s\",\"entries\":[", consumer, pending, lander, landers, skipped; n = 0}
      {gsub(/"/,"\\\"",$5); body = sprintf("{\"seq\":%s,\"time\":\"%s\",\"branch\":\"%s\",\"state\":\"%s\",\"detail\":\"%s\"",$1,$2,$3,$4,$5); rows[NR] = body (($4 == "refused" && ($3 in F)) ? F[$3] : "") "}"; st[NR] = $4}
      END{for(i=1;i<=NR;i++) if(all==1 || st[i]=="queued" || st[i]=="running" || i>NR-10){printf "%s%s", (n++?",":""), rows[i]} print "]}"}'
    return
  fi
  echo "consumer: $consumer"
  echo "lander: $lander (candidates: $LANDERS${skipped:+; skipped: $skipped})"
  latest | awk -F'\t' -v all=$all '{st[NR]=$4; row[NR]=sprintf("%5s  %-11s %-28s %s  %s",$1,$2,$3,$4,substr($5,1,110))}
    END{for(i=1;i<=NR;i++) if(all==1 || st[i]=="queued" || st[i]=="running" || i>NR-10) print row[i]}'
}

cancel() {
  local key=${1:?seq or branch} s b st
  read -r s b st < <(latest | awk -F'\t' -v k="$key" '($1==k || $3==k) && ($4=="queued" || $4=="running"){print $1, $3, $4; exit}')
  [ -z "${s:-}" ] && { echo "landq: nothing queued for $key"; return 1; }
  [ "$st" = running ] && { echo "landq: $s $b is running its gate; it lands or is refused, then cancel what is left"; return 1; }
  event "$s" "$b" cancelled "by $(whoami)"; echo "CANCELLED $s $b"
}

# landers: the probe, printed — an operator about to swap or fail over sees which candidate answers and why one does not.
landers() {
  local h why
  for h in $LANDERS; do
    case " $LANDERS_NEVER " in
      *" $h "*) echo "never-lands $h" ;;
      *) why=$(probe_lander "$h" 1) && echo "can-land $h" || echo "skipped $h: $why" ;;
    esac
  done
}

# stats: what `tooling/land-queue/gates-main.ts stats` makes of the gate records, through landq.conf's `stats_cmd` (run on
# this host with the arguments appended; e.g. an ssh to a host with a checkout that has its dependencies installed).
stats() {
  [ -n "$STATS_CMD" ] || { echo "landq: no stats_cmd in $CONF (setup-lander.sh --queue --stats-cmd <command>); the mirror is $Q/gates.jsonl"; return 1; }
  bash -c "$STATS_CMD $*" || echo "landq: stats_cmd failed ($STATS_CMD); the mirror is $Q/gates.jsonl"
}

wait_for() {
  local s=${1:?seq} timeout=${3:-14400} start; start=$(date +%s)
  while :; do
    case $(state_of "$s") in pushed | refused | cancelled) latest | awk -F'\t' -v s="$s" '$1==s'; return 0 ;; "") echo "landq: no entry $s"; return 1 ;; esac
    [ $(($(date +%s) - start)) -gt "$timeout" ] && { echo "landq: $s still $(state_of "$s") after ${timeout}s"; return 2; }
    sleep 15
  done
}

cmd=${1:-status}; shift || true
case $cmd in
  enqueue)
    by=$(whoami); bs=()
    while [ $# -gt 0 ]; do case $1 in --by) by=${2:?}; shift 2 ;; *) bs+=("$1"); shift ;; esac; done
    [ ${#bs[@]} = 0 ] && { echo "usage: landq.sh enqueue <branch>... [--by <who>]" >&2; exit 64; }
    for b in "${bs[@]}"; do with_seq_lock enqueue_one "$b" "$by"; done
    # The consumer starts itself; a second start exits at once when one already holds the lock.
    # Its own process group (job control), so a signal to the caller's group (a tool call that ends) does not reach it.
    [ "${LANDQ_NO_START:-0}" = 1 ] || (set -m; nohup "$0" run >>"$Q/consumer.log" 2>&1 </dev/null &)
    ;;
  status) status "$@" ;;
  cancel) cancel "$@" ;;
  wait) wait_for "$@" ;;
  stats) stats "$@" ;;
  landers) landers ;;
  run) run ;;
  unlock) if owner_alive; then echo "landq: consumer $(cat "$LOCK/owner") is alive"; exit 1; fi; rm -rf "$LOCK"; echo "landq: unlocked" ;;
  *) sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 64 ;;
esac
