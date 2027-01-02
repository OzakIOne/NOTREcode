#!/usr/bin/env bash
# budget-stub.sh [<land-git.sh>]: the gate asks the selector for a budgeted run (2026-12-08, owner: "a landing (a batch of
# 4) must take 3-6 minutes at most"). A tree whose selector takes `--budget` gets `--budget 900 --max-file 90 --durations
# <gates>/host-times.json` (this host's own times over the shared record), the verdict names what was deferred and the files over the per-file cap; an
# older tree, or LAND_TEST_BUDGET=off, gets the plain call. Runs the real `unit_tests` against a fake checkout, a fake
# selector and a fake cache. Pass a path to check an older lander: against the pre-budget script the first cases fail.
# One process answers the gate's lander calls, as in the stubs beside this one (warm-lander.sh), and it drops what a gate
# exports for its own run first: this stub judges its fake gate, not the host.
set -u
LG=${1:-$(cd "$(dirname "$0")/.." && pwd)/land-git.sh}
SETUPDIR=$(cd "$(dirname "$0")/.." && pwd)
export REAL_NODE; REAL_NODE=$(command -v node)
. "$SETUPDIR/test/warm-lander.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
pass=0 fail=0
check() { if eval "$2"; then echo "ok   $1"; pass=$((pass + 1)); else echo "FAIL $1"; fail=$((fail + 1)); fi; }
export HOME=$T GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
export W=$T/work G=$T/gates
git init -q --bare "$T/origin.git"
git init -q -b main "$W" && cd "$W" || exit 1
mkdir -p tooling/test-select tooling/cache
printf "if (arg === '--budget') {}\n" >tooling/test-select/main.ts
mkdir -p docs/test && echo slow >docs/test/catalog-projection.test.ts && echo a >a.test.ts
git add -A && git commit -qm base && git remote add origin "$T/origin.git" && git push -q origin main
warm_lander_start "$T/lander" || exit 1
(warm_lander "$SETUPDIR/setup-lander.ts" --config "$T/conf/lander.conf" --clone "$W" --wt "$T/x/wt" --main-wt "$T/x/main" \
  --gates "$G" --gate-logs "$T/x/logs" --test-map "$T/x/map" --known-reds "$T/x/known-reds.txt" --flakes "$T/x/flakes.txt" \
  --gates-file "$T/x/gates.jsonl" --shard-hosts "$T/x/hosts.tsv") >/dev/null
export LANDER_CONFIG=$T/conf/lander.conf
mkdir -p "$G" "$T/x/map" "$T/bin" && : >"$T/x/known-reds.txt"
printf '{"projects":{"unit":{"files":{"docs/test/catalog-projection.test.ts":{"duration":296000},"a.test.ts":{"duration":2000}}}}}\n' >"$T/x/map/results.json"
# This host's own runs of the slow file: only three of them, for the file as it is, can leave it out (^t6wq4hzn).
SLOW=docs/test/catalog-projection.test.ts; KEPT=$T/x/host-times
slow_runs() { # slow_runs <count> <blob>
  local i; rm -rf "$KEPT"; mkdir -p "$KEPT"
  for ((i = 1; i <= $1; i++)); do printf '%s\t296000\t%s\n' "$SLOW" "$2" >"$KEPT/2026122$i-101500-l-one-ready"; done
}
BLOB=$(git rev-parse ":$SLOW")
slow_runs 3 "$BLOB"
cat >"$T/bin/node" <<EOF
#!/usr/bin/env bash
# The selector answers a budgeted selection and writes down the flags it was given; the cache writes down the files it was handed and passes them.
gc=""; [ "\$1" = --expose-gc ] && { gc="\$1 "; shift; }
case "\$1" in
  tooling/test-select/main.ts)
    shift; printf '%s\n' "\$gc\$*" >"$T/select-args"
    [ "\${SELECT_FULL:-0}" = 1 ] && { printf '%s\n' '{"_tag":"Full","reason":"toolchain","paths":["packages/host/src/index.ts"]}'; exit 0; }
    printf '%s\n' '{"_tag":"Selected","files":["a.test.ts","tooling/x/test/guard.test.ts"],"recorded":2,"unrecorded":[],"added":["tree-guards"],"deferred":{"files":["far.test.ts","docs/test/catalog-projection.test.ts"],"seconds":302,"slow":["docs/test/catalog-projection.test.ts"],"budgetSeconds":900},"unrelated":{"files":["boots.test.ts"],"seconds":7}}'
    exit 0 ;;
  tooling/cache/main.ts) [ "\$2" = vitest ] && printf '%s\n' "\$*" >>"$T/unit-args"; printf '%s\n' '{"hits":0,"failed":[]}'; exit 0 ;;
esac
exec "$REAL_NODE" "\$@"
EOF
cat >"$T/bin/pnpm" <<EOF
#!/usr/bin/env bash
# A plain unit run: write down the files it was handed, next to the cache's.
case "\$1 \$2" in "exec vitest") printf '%s\n' "\$*" >>"$T/unit-args" ;; esac
exit 0
EOF
chmod +x "$T/bin/node" "$T/bin/pnpm"
run_gate() { # run_gate → GATERV, GATENOTE, SELECTARGS
  rm -rf "$G"/* "$T/select-args" "$T/unit-args"
  PATH="$T/bin:$PATH" LAND_SOURCE_ONLY=1 LAND_W=$W LAND_G=$G bash -c '
    . "$1"; . "$2"; lander_quick
    MEMBERS=(one); TESTS=""; REGEN=0; BUDGETS=0; BTOUCH=0; NO_SHARD=1; MAX_WORKERS=2
    planned() { if [ $# -gt 0 ]; then printf "%s\n" "$@"; else printf "%s\n" a.test.ts docs/test/catalog-projection.test.ts; fi; }  # no cache: every file needs a run
    unit_tests; echo "RC=$?" >"'"$T"'/rc"
    cat "$G/select.note" >"'"$T"'/note"' _ "$LG" "$WARM_LANDER_TEST/warm-lander.sh" >"$T/out" 2>&1 9>&-
  GATERV=$(sed -n 's/^RC=//p' "$T/rc" | tail -1); GATENOTE=$(cat "$T/note" 2>/dev/null); SELECTARGS=$(cat "$T/select-args" 2>/dev/null)
}
run_gate
check "a tree with --budget is asked for a budgeted selection" 'echo "$SELECTARGS" | grep -q -- "--budget 900 --max-file 90 --durations $G/host-times.json"'
check "the gate passes on the files it ran" '[ "$GATERV" = 0 ]'
check "the note names what was deferred" 'echo "$GATENOTE" | grep -q "deferred 2 (302s recorded) over the 900s budget"'
check "the note names the file over the per-file cap" 'echo "$GATENOTE" | grep -q "slow over 90s, not run: docs/test/catalog-projection.test.ts"'
check "the note counts only the files the gate runs" 'echo "$GATENOTE" | grep -q "^selected 2 "'
SELECT_FULL=1 run_gate
check "a full gate does not run a file over the per-file cap" 'grep -q a.test.ts "$T/unit-args" && ! grep -q catalog-projection "$T/unit-args"'
check "a full gate names the file it left out" 'echo "$GATENOTE" | grep -q "slow over 90s, not run: docs/test/catalog-projection.test.ts"'
check "the gate's folder names the file its own host proved too slow" '[ "$(cat "$G/host-slow.files")" = "$SLOW 296 3" ]'
runs_slow() { grep -q catalog-projection "$T/unit-args"; }
slow_runs 2 "$BLOB"; SELECT_FULL=1 run_gate
check "two slow runs on this host do not leave a file out" 'runs_slow && [ ! -s "$G/host-slow.files" ]'
slow_runs 0; SELECT_FULL=1 run_gate
check "another host's 296 s does not leave a file out" runs_slow
slow_runs 3 0123456789abcdef0123456789abcdef01234567; SELECT_FULL=1 run_gate
check "a changed test file comes back: the runs of its old content do not count" runs_slow
slow_runs 3 "$BLOB"; touch -t 202612010000 "$KEPT"/*; SELECT_FULL=1 run_gate
check "after seven days the file comes back, and the old runs are gone" 'runs_slow && [ -z "$(ls "$KEPT")" ]'
slow_runs 3 "$BLOB"; mv "$T/x/map/results.json" "$T/results.off"; run_gate
check "without the shared record the host's own times still count" 'grep -q "\"duration\":296000" "$G/host-times.json"'
mv "$T/results.off" "$T/x/map/results.json"
LANDER_TEST_BUDGET=490 run_gate
check "LANDER_TEST_BUDGET sizes the budget for one host" 'echo "$SELECTARGS" | grep -q -- "--budget 490 "'
LANDER_TEST_BUDGET=490 LAND_TEST_BUDGET=700 run_gate
check "LAND_TEST_BUDGET still wins for one run" 'echo "$SELECTARGS" | grep -q -- "--budget 700 "'
SELECT_FULL=1 run_gate
check "a tree whose selector lacks both flags is asked for neither" '! echo "$SELECTARGS" | grep -qE -- "--related|--red-before"'
printf "if (arg === '--budget') {}\nif (arg === '--related') {}\n" >"$W/tooling/test-select/main.ts"
run_gate
check "a tree that has the flag is asked for related files by default" 'echo "$SELECTARGS" | grep -q -- "--related"'
check "the filter runs with a collector, so the parser's memory goes back" 'echo "$SELECTARGS" | grep -q -- "^--expose-gc "'
check "the note counts the unrelated files apart from the deferred ones" 'echo "$GATENOTE" | grep -q "deferred 2 .*; not related 1 (7s recorded)"'
LAND_RELATED=off run_gate
check "LAND_RELATED=off asks for the budgeted selection without the filter" 'echo "$SELECTARGS" | grep -q -- --budget && ! echo "$SELECTARGS" | grep -qE -- "--related|--expose-gc"'
printf "if (arg === '--budget') {}\n" >"$W/tooling/test-select/main.ts"
run_gate
check "a tree whose selector lacks --related gets the call without it" 'echo "$SELECTARGS" | grep -q -- --budget && ! echo "$SELECTARGS" | grep -q -- --related'
printf "if (arg === '--budget') {}\nif (arg === '--red-before') {}\n" >"$W/tooling/test-select/main.ts"
mkdir -p "$T/x/logs/20261222-101500-l-one" && printf 'b.test.ts > suite > holds\na.test.ts > suite > holds\n' >"$T/x/logs/20261222-101500-l-one/tests.new"
LAND_RED_BEFORE=off run_gate
check "LAND_RED_BEFORE=off keeps the usual order" '! echo "$SELECTARGS" | grep -q -- --red-before'
run_gate
check "the selector gets the reds of the kept gates by default" 'echo "$SELECTARGS" | grep -q -- "--red-before $G/red-before.files" && [ "$(cat "$G/red-before.files")" = "$(printf "a.test.ts\nb.test.ts")" ]'
# b.test.ts runs green in that gate and a.test.ts is red in it; the gate's folder goes, its note of the green one stays.
printf ' \342\234\223 |unit| b.test.ts (1 test) 3ms\n \342\235\257 |unit| a.test.ts (1 test | 1 failed) 3ms\n   \303\227 holds 3ms\n' >"$G/tests.log"
keep_logs() { (LAND_SOURCE_ONLY=1; . "$LG"; MEMBERS=(l-two); rm -rf "$(keep_gate_logs "$1")"); }
keep_logs host
LAND_RED_BEFORE_GREEN=1 run_gate
check "a gate its host broke lets no file leave the reds of the kept gates" '[ "$(cat "$G/red-before.files")" = "$(printf "a.test.ts\nb.test.ts")" ]'
printf ' \342\234\223 |unit| b.test.ts (1 test) 3ms\n \342\235\257 |unit| a.test.ts (1 test | 1 failed) 3ms\n   \303\227 holds 3ms\n' >"$G/tests.log"
keep_logs ready
run_gate
check "one green gate is not enough by default" '[ "$(cat "$G/red-before.files")" = "$(printf "a.test.ts\nb.test.ts")" ]'
LAND_RED_BEFORE_GREEN=1 run_gate
check "a file that ran green in enough later gates leaves them, a red one stays" '[ "$(cat "$G/red-before.files")" = a.test.ts ]'
printf "if (arg === '--budget') {}\n" >"$W/tooling/test-select/main.ts"
run_gate
check "a tree whose selector lacks --red-before gets the call without it" 'echo "$SELECTARGS" | grep -q -- --budget && ! echo "$SELECTARGS" | grep -q -- --red-before'
check "a tree whose selector lacks --no-refill gets the call without it" '! echo "$SELECTARGS" | grep -q -- --no-refill'
printf "if (arg === '--budget') {}\nif (arg === '--no-refill') {}\n" >"$W/tooling/test-select/main.ts"
run_gate
check "the budget is not filled with files nothing connects to the change" 'echo "$SELECTARGS" | grep -q -- --budget && echo "$SELECTARGS" | grep -q -- --no-refill'
LAND_REFILL=on run_gate
check "LAND_REFILL=on fills the budget again" 'echo "$SELECTARGS" | grep -q -- --budget && ! echo "$SELECTARGS" | grep -q -- --no-refill'
LAND_TEST_BUDGET=off run_gate
check "LAND_TEST_BUDGET=off asks for the whole selection" '[ -n "$SELECTARGS" ] && ! echo "$SELECTARGS" | grep -q -- --budget'
printf 'no budget here\n' >"$W/tooling/test-select/main.ts"
run_gate
check "a tree whose selector has no --budget gets the plain call" '[ -n "$SELECTARGS" ] && ! echo "$SELECTARGS" | grep -q -- --budget'
[ "${STUB_DEBUG:-0}" = 1 ] && { echo "--- out"; cat "$T/out"; echo "--- note"; echo "$GATENOTE"; echo "--- args"; echo "$SELECTARGS"; }
echo "pass=$pass fail=$fail"
[ "$fail" = 0 ]
