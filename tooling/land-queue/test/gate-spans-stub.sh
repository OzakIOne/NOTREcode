#!/usr/bin/env bash
# gate-spans-stub.sh - <part>: a gate leaves a start and an end row on its host whatever ends it (2026-12-24: many gates of a
# day had no record, so no queue rule could be replayed against them). The real land() and traps run; stage and gates are stubbed.
set -u
PART=${2:-all}; want() { [ "$PART" = all ] || [ "$PART" = "$1" ]; }
LG=$(cd "$(dirname "$0")/.." && pwd)/land-git.sh
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
pass=0 fail=0
check() { if eval "$2"; then echo "ok   $1"; pass=$((pass + 1)); else echo "FAIL $1"; fail=$((fail + 1)); fi; }
mkdir -p "$T/logs" "$T/g" "$T/state"
node "$(dirname "$LG")/setup-lander.ts" --config "$T/conf/lander.conf" --clone "$T/clone" --wt "$T/x/wt" --main-wt "$T/x/main" \
  --gates "$T/g" --gate-logs "$T/logs" --test-map "$T/x/map" --known-reds "$T/state/known-reds.txt" --flakes "$T/x/flakes.txt" \
  --gates-file "$T/x/gates.jsonl" --shard-hosts "$T/x/hosts.tsv" >/dev/null
export LANDER_CONFIG=$T/conf/lander.conf
S=$T/state/gate-spans.tsv
# run_land <what gates() does, in bash> <line>...: the real land() under the real traps; PID is its shell.
run_land() {
  local does=$1; shift
  rm -rf "$T/lock" "$T/ready"
  LAND_SOURCE_ONLY=1 DOES=$does T=$T bash -c '
    . "$1"; shift
    echo "main abc" >"$KR"; mkdir "$T/lock"; gate_traps "$T/lock"
    stage() { MEMBERS=("$@"); [ "$DOES" != none ] || MEMBERS=(); }; lines_in_tip() { :; }
    gates() { FAILGATE="" FAILLINE=x REDS="" GATETIME="tests 1" TESTNOTE="" FRAMESNOTE=""; mkdir -p "$G"; eval "$DOES"; }
    git() { [ "$1" = hash-object ] && command git "$@" || echo 0123456789abcdef; }
    kr_drop_passed() { :; }; kr_reds() { :; }; gate_record() { :; }; regate_on() { return 1; }; log_tail() { :; }
    repro_command() { :; }; deferred_system_files() { :; }; keep_deferred() { :; }; record_split() { :; }
    land "$@"' _ "$LG" "$@" >"$T/out" 2>&1 &
  PID=$!
}
ended() { run_land "$@"; wait "$PID"; [ "${STUB_DEBUG:-0}" = 1 ] && cat "$T/out"; return 0; }
field() { awk -F'\t' -v k="$1" -v n="$2" '$1 == k { v = $n } END { print v }' "$S"; } # field <start|end> <n>: of the last such row
outcomes() { awk -F'\t' '$1 == "end" { printf "%s%s", s, $6; s = " " }' "$S"; }
rows() { cut -f1 "$S" | tr '\n' ' '; }

if want green; then
  rm -f "$S"
  ended 'printf "%s\tshards\n%s\tshards-end\n" "$(date +%s)" "$(($(date +%s) + 9))" >"$G/phases.tsv"; mkdir -p "$G/shards"; echo "sharded 0m09s: here 4w; other 3w" >"$G/shards/shards.note"' one two
  check "one start and one end row" '[ "$(rows)" = "start end " ]'
  check "they share the shell's pid and the start second" '[ "$(field start 2) $(field start 3)" = "$PID $(field end 3)" ] && [ "$(field end 2)" = "$PID" ]'
  check "the start names the host, this script's version, its load, the kind and the lines" \
    '[ "$(field start 4)" = "$(uname -n)" ] && [ "$(field start 5)" = "$(git hash-object "$LG" | cut -c1-12)" ] && [ "$(field start 6 | wc -w | tr -d " ")" = 3 ] && [ "$(field start 7) $(field start 8) $(field start 9)" = "land - one two" ]'
  check "the end names its time, a green outcome and its load" '[ "$(field end 5)" -ge "$(field end 3)" ] && [ "$(field end 6)" = ready ] && [ "$(field end 7 | wc -w | tr -d " ")" = 3 ]'
  check "it names the helper hosts, from and to" '[ "$(($(field end 9) - $(field end 8)))" = 9 ] && [ "$(field end 10)" = "sharded 0m09s: here 4w; other 3w" ]'
fi
if want outcomes; then
  rm -f "$S"
  ended 'FAILGATE=tests; return 1' one
  ended 'FAILGATE=handback; return 1' one
  ended 'FAILGATE=host; return 1' one
  ended none one
  ended 'exit 3' one
  check "a refusal, a hand-back, a host failure, no line left and a shell that just ends each say so" '[ "$(outcomes)" = "refused handback host empty exited" ]'
  check "each start has its one end" '[ "$(rows)" = "start end start end start end start end start end " ]'
  rm -f "$S"
  ended 'FAILGATE=tests; [ "${MEMBERS[0]}" = two ]' one two
  check "a red batch and its halves are three gates" '[ "$(outcomes)" = "batch refused ready" ] && [ "$(rows)" = "start end start end start end " ]'
  check "no two of them share a start" '[ "$(awk -F"\t" "\$1 == \"start\" { print \$3 }" "$S" | sort -u | wc -l | tr -d " ")" = 3 ]'
fi
if want killed; then
  rm -f "$S"
  run_land 'echo >"$T/ready"; sleep 30 & wait $!' one
  for _ in $(seq 100); do [ -f "$T/ready" ] && break; sleep 0.1; done
  kill -TERM "$PID"; wait "$PID"; RC=$?
  check "a stopped gate says killed, once, and still frees the lock" '[ "$RC" = 143 ] && [ "$(rows)$(outcomes)" = "start end killed" ] && [ ! -e "$T/lock" ]'
  rm -f "$S"
  run_land 'echo >"$T/ready"; sleep 30 & wait $!' one
  for _ in $(seq 100); do [ -f "$T/ready" ] && break; sleep 0.1; done
  kill -KILL "$PID"; wait "$PID" 2>/dev/null
  check "one killed outright leaves its start" '[ "$(rows)" = "start " ]'
fi
if want bounded; then
  rm -f "$S"; for i in 1 2 3 4 5 6 7; do echo "old$i"; done >"$S"
  LAND_SPAN_ROWS=6 ended : one
  check "a long file keeps its newest half" '[ "$(rows)" = "old5 old6 old7 start end " ]'
  rm -rf "$T/state"; mkdir "$T/state"; mkdir "$S"
  ended : one
  check "a file that cannot be written stops nothing" 'grep -q "^VERDICT agent-imp-one READY" "$T/out"'
  rmdir "$S"
fi
echo "pass=$pass fail=$fail"
[ "$fail" = 0 ]
