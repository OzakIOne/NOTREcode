#!/usr/bin/env bash
# static-nice-stub.sh [<land-git.sh>]: the gate's static steps (typecheck, lint, fmt, regen, map, features) run at
# LAND_STATIC_NICE (10) below the test steps, so they give the unit shard its cores (tooling/land-queue/README.md
# #3: p90 typecheck 194 s, lint 202 s, regen 207 s against p50 67-76 s, all load from the test step beside them). Takes the
# gate's own step launchers (g, gm, gs) out of land-git.sh and asks each launched step for its nice value. Against the
# script before this change the static cases fail.
set -u
LG=${1:-$(cd "$(dirname "$0")/.." && pwd)/land-git.sh}
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
pass=0 fail=0
check() { if eval "$2"; then echo "ok   $1"; pass=$((pass + 1)); else echo "FAIL $1"; fail=$((fail + 1)); fi; }
sed -n '/^  g() {/p; /^  gm() {/p; /^  gs() {/p' "$LG" >"$T/launchers.sh"
G=$T/g; mkdir -p "$G"
# shellcheck disable=SC1091
. "$T/launchers.sh"
niceness() { ps -o nice= -p "$(sh -c 'echo $PPID')" | tr -d ' '; }
step() { niceness; }
declare -F gs >/dev/null && gs typecheck step
gm tests step
LAND_STATIC_NICE=0
declare -F gs >/dev/null && gs lint step
wait
base=$(niceness)
check "a static step runs 10 below the gate" '[ "$(cat "$G/typecheck.log" 2>/dev/null)" = $((base + 10)) ]'
check "a static step still writes its rc and seconds" '[ "$(cat "$G/typecheck.rc" 2>/dev/null)" = 0 ] && [ -s "$G/typecheck.secs" ]'
check "the tests step keeps the gate's priority" '[ "$(cat "$G/tests.log")" = "$base" ]'
check "LAND_STATIC_NICE=0 keeps a static step level" '[ "$(cat "$G/lint.log" 2>/dev/null)" = "$base" ]'
echo "pass=$pass fail=$fail"
[ "$fail" = 0 ]
