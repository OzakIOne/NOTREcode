#!/usr/bin/env bash
# budget-full-stub.sh [<land-git.sh>]: a whole-project (FULL) gate gets the same recorded-seconds budget as a selection
# (2026-12-08, tooling/land-queue/README.md). The selector refused, so the gate runs its own file list,
# but it no longer runs all 2 067 files: the line's test files and the tree guards always run, the shortest of the rest
# fill LAND_TEST_BUDGET (900 s by default), and the others are `deferred` to main-check, named in the verdict. Runs the
# real `unit_tests` against a fake checkout, a fake selector and a fake cache. Pass a path to check an older lander:
# against the pre-budget script the first cases fail.
set -u
. "$(cd "$(dirname "$0")" && pwd)/fake-guards.sh"
LG=${1:-$(cd "$(dirname "$0")/.." && pwd)/land-git.sh}
SETUPDIR=$(cd "$(dirname "$0")/.." && pwd)
REAL_NODE=$(command -v node)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
pass=0 fail=0
check() { if eval "$2"; then echo "ok   $1"; pass=$((pass + 1)); else echo "FAIL $1"; fail=$((fail + 1)); fi; }
export HOME=$T GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
export W=$T/work G=$T/gates
git init -q --bare "$T/origin.git"
git init -q -b main "$W" && cd "$W" || exit 1
mkdir -p tooling/test-select tooling/cache
printf "if (arg === '--budget') {}\n" >tooling/test-select/main.ts
printf 'the tree guard\n' >tooling-guard.test.ts
mkdir -p docs/test && echo slow >docs/test/catalog-projection.test.ts
fake_guards tooling-guard.test.ts
git add -A && git commit -qm base && git remote add origin "$T/origin.git" && git push -q origin main
node "$SETUPDIR/setup-lander.ts" --config "$T/conf/lander.conf" --clone "$W" --wt "$T/x/wt" --main-wt "$T/x/main" \
  --gates "$G" --gate-logs "$T/x/logs" --test-map "$T/x/map" --known-reds "$T/x/known-reds.txt" --flakes "$T/x/flakes.txt" \
  --gates-file "$T/x/gates.jsonl" --shard-hosts "$T/x/hosts.tsv" >/dev/null
export LANDER_CONFIG=$T/conf/lander.conf
mkdir -p "$G" "$T/x/map" "$T/bin"
# The whole project on the record: twelve 80 s files (960 s after the changed test's 80 s), one file over the 90 s cap,
# and one test file the line changed (always run). The tree guard has no record and counts 3 s.
{
  printf '{"projects":{"unit":{"files":{'
  for i in $(seq -w 1 12); do printf '"f%s.test.ts":{"duration":80000},' "$i"; done
  printf '"changed.test.ts":{"duration":80000},"docs/test/catalog-projection.test.ts":{"duration":296000}'
  printf '}}}}\n'
} >"$T/x/map/results.json"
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
# The selector refuses (a toolchain input), so the gate asks the shard or vitest for the whole project; the cache plan
# names every file as a miss.
case "\$1" in
  tooling/test-select/main.ts) printf '%s\n' '{"_tag":"Full","reason":"toolchain","paths":["packages/host/src/index.ts"]}'; exit 0 ;;
  tooling/cache/main.ts) exit 1 ;;
esac
exec "$REAL_NODE" "\$@"
EOF
cat >"$T/bin/pnpm" <<EOF
#!/usr/bin/env bash
# The unsharded runs (the floor, then the rest): write down the files each was handed.
case "\$1 \$2" in "exec vitest") printf '%s\n' "\$*" >>"$T/vitest-args" ;; esac
exit 0
EOF
chmod +x "$T/bin/node" "$T/bin/pnpm"
ALL="changed.test.ts tooling-guard.test.ts"
for i in $(seq -w 1 12); do ALL="$ALL f$i.test.ts"; done
ALL="$ALL docs/test/catalog-projection.test.ts"
run_gate() { # run_gate → GATERV, GATENOTE, VITESTARGS (files handed to the run)
  rm -rf "$G"/* "$T/vitest-args"
  PATH="$T/bin:$PATH" LAND_SOURCE_ONLY=1 LAND_W=$W LAND_G=$G ALL_FILES="$ALL" bash -c '
    . "$1"
    MEMBERS=(one); TESTS="changed.test.ts"; REGEN=0; BUDGETS=0; BTOUCH=0; NO_SHARD=1; MAX_WORKERS=2
    planned() { printf "%s\n" $ALL_FILES; }  # the cache plan: every file needs a run
    unit_tests; echo "RC=$?" >"'"$T"'/rc"
    cat "$G/select.note" >"'"$T"'/note"' _ "$LG" >"$T/out" 2>&1
  GATERV=$(sed -n 's/^RC=//p' "$T/rc" | tail -1); GATENOTE=$(cat "$T/note" 2>/dev/null); VITESTARGS=$(cat "$T/vitest-args" 2>/dev/null)
}
run_gate
check "a bounded gate keeps the line's test file and the tree guards" 'grep -q "changed.test.ts" <<<"$VITESTARGS" && grep -q "tooling-guard.test.ts" <<<"$VITESTARGS"'
check "it never runs the whole project: the shortest fill stops at LAND_FULL_BUDGET (180 s)" '[ "$(grep -o "[^ ]*\.test\.ts" <<<"$VITESTARGS" | grep -c "^f")" = 2 ]'
check "the gate names the file it left out over the full budget" 'grep -qxF "f12.test.ts 80" "$G/deferred.full" && grep -qxF "f03.test.ts 80" "$G/deferred.full"'
check "the deferred list names the file over the per-file cap" 'grep -qxF "docs/test/catalog-projection.test.ts 296" "$G/deferred.full"'
check "the note says how much is untested, not 'deferred'" 'echo "$GATENOTE" | grep -q "untested 11 (1096s recorded) over the 180s full budget"'
check "the note names the file over the per-file cap" 'echo "$GATENOTE" | grep -q "slow over 90s, not run: docs/test/catalog-projection.test.ts"'
check "the gate passes on the files it ran" '[ "$GATERV" = 0 ]'
LAND_FILE_OVERHEAD=10 run_gate
check "each file costs LAND_FILE_OVERHEAD on top of its recorded time" '[ "$(grep -o "[^ ]*\.test\.ts" <<<"$VITESTARGS" | grep -c "^f")" = 2 ]'
LAND_FULL_MAX=1 run_gate
check "LAND_FULL_MAX caps the loose files, the guards still run" '[ "$(grep -o "[^ ]*\.test\.ts" <<<"$VITESTARGS" | grep -c "^f")" = 1 ] && grep -q "tooling-guard.test.ts" <<<"$VITESTARGS"'
LAND_FULL_BUDGET=off run_gate
check "LAND_FULL_BUDGET=off is the replay escape hatch: the whole project runs" '[ "$(grep -o "[^ ]*\.test\.ts" <<<"$VITESTARGS" | wc -l | tr -d " ")" = 15 ]'
check "LAND_FULL_BUDGET=off defers nothing" '[ ! -s "$G/deferred.full" ]'
LAND_TEST_BUDGET=1 run_gate
check "the selection budget no longer sizes a refused-selection gate" '[ "$(grep -o "[^ ]*\.test\.ts" <<<"$VITESTARGS" | grep -c "^f")" = 2 ]'
rm -f "$T/x/map/results.json"; slow_runs 0
run_gate
check "with no record at all the gate runs the line's file and the guards only" '[ "$(grep -o "[^ ]*\.test\.ts" <<<"$VITESTARGS" | sort -u | tr "\n" " ")" = "changed.test.ts tooling-guard.test.ts " ]'
check "with no record the note says so instead of claiming 900 recorded seconds" 'echo "$GATENOTE" | grep -q "no recorded seconds on this machine: only the line.s test files and the tree guards ran"'
check "with no record everything else is untested for main-check" 'echo "$GATENOTE" | grep -q "untested 13 ("'
[ "${STUB_DEBUG:-0}" = 1 ] && { echo "--- out"; cat "$T/out"; echo "--- note"; echo "$GATENOTE"; echo "--- args"; echo "$VITESTARGS"; echo "--- deferred"; cat "$G/deferred.full" 2>/dev/null; }
echo "pass=$pass fail=$fail"
[ "$fail" = 0 ]
