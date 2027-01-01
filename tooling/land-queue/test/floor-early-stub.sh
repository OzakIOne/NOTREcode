#!/usr/bin/env bash
# floor-early-stub.sh [<land-git.sh>] [<part>...]: the floor (the tree guards and the line's own test files) starts beside the selection
# and the other hosts' shards start beside the floor (2026-12-23: the floor waited 69 and 74 s for the selection and the
# cache plan, and the shards waited for the floor). Runs the real unit_tests against a fake selector, cache, shard and
# vitest that wait for each other through files, never for a time: against a lander that runs them one after the other,
# each wait ends at its bound and its case fails. The parts share nothing, so floor-early.test.ts runs them side by side;
# without one all run. One process answers a stub's lander calls (warm-lander.sh).
set -u
PARTS=" ${*:2} "; want() { [ "$PARTS" = "  " ] || case "$PARTS" in *" $1 "*) ;; *) return 1 ;; esac; }
LG=${1:--}; [ "$LG" = - ] && LG=$(cd "$(dirname "$0")/.." && pwd)/land-git.sh
SETUPDIR=$(cd "$(dirname "$0")/.." && pwd)
export REAL_NODE; REAL_NODE=$(command -v node)
. "$SETUPDIR/test/warm-lander.sh"
. "$SETUPDIR/test/fake-guards.sh"
T=$(mktemp -d) || exit 1
trap 'rm -rf "$T"' EXIT
pass=0 fail=0
check() { if eval "$2"; then echo "ok   $1"; pass=$((pass + 1)); else echo "FAIL $1"; fail=$((fail + 1)); fi; }
export HOME=$T GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
export W=$T/work G=$T/gates
git init -q -b main "$W" && cd "$W" || exit 1
mkdir -p tooling/land-queue tooling/land-shard tooling/land-line tooling/cache
for f in tooling/land-queue/gates-main.ts tooling/land-shard/rerun-alone.ts tooling/land-line/set-budgets.ts tooling/land-queue/gates.ts; do echo '#' >"$f"; done
for f in guard old changed slow extra1 extra2; do echo "// $f" >"$f.test.ts"; done
echo '//' >own.system.test.ts
# A module with two names, the tests that read one of them, and the line's own test, which reads the other.
printf 'export const one = 1\nexport const two = 2\n' >lib.ts
for f in extra1 extra2; do printf "import { one } from './lib.ts'\nconsole.log(one)\n" >"$f.test.ts"; done
for f in changed two; do printf "import { two } from './lib.ts'\nconsole.log(two)\n" >"$f.test.ts"; done
# The shard: says it started, then passes. It names SHARD_LOCAL_AFTER, as a shard-unit.ts that can wait does.
cat >tooling/land-shard/shard-unit.ts <<EOF
import fs from 'node:fs'
const out = process.argv[3]
fs.mkdirSync(out, { recursive: true })
if (process.argv.includes('--prepare')) {
  // It copies for as long as the step lets it: only the step's end stops it.
  fs.writeFileSync("$T/prepare-pid", String(process.pid))
  setInterval(() => {}, 1000)
  await new Promise(() => {})
}
fs.writeFileSync("$T/shard-prepared", process.env.SHARD_PREPARED ?? '')
fs.writeFileSync("$T/shard-started", process.env.SHARD_LOCAL_AFTER ?? '')
const files = fs.readFileSync(process.env.SHARD_FILES, 'utf8').trim().split('\n')
fs.writeFileSync("$T/shard-files", files.join(' ') + '\n')
fs.writeFileSync("$T/shard-first", (process.env.LAND_RED_FIRST ?? '').trim())
if (process.env.SHARD_AWAY_FILES && !fs.existsSync("$T/old-shard")) {
  const away = fs.readFileSync(process.env.SHARD_AWAY_FILES, 'utf8').trim()
  fs.writeFileSync("$T/shard-away", away)
  if (away) fs.writeFileSync(out + '/away.note', 'stub ran ' + away)
  if (fs.existsSync("$T/skip-shard")) fs.appendFileSync(out + '/away.note', '; skipped tests: ' + away + ' 2/2 on stub')
}
const reds = fs.existsSync("$T/red") ? fs.readFileSync("$T/red", 'utf8').split('\n') : []
const red = files.filter(file => reds.includes(file))
fs.writeFileSync(out + '/tests.log', files.map(file => (red.includes(file) ? ' FAIL  ' + file + ' > it > holds' : ' ✓ ' + file + ' (1 test) 3ms')).join('\n') + '\n')
fs.writeFileSync(out + '/shards.note', 'stub\n')
process.exit(red.length > 0 || fs.existsSync("$T/red-shard") ? 1 : 0)
EOF
fake_guards guard.test.ts removed.test.ts
git add -A && git commit -qm base
# The fake origin is a copy of the scratch repository, so nothing here pushes a branch.
git clone -q --bare "$W" "$T/origin.git" && git remote add origin "$T/origin.git" && git fetch -q origin || exit 1
warm_lander_start "$T/lander" || exit 1
(warm_lander "$SETUPDIR/setup-lander.ts" --config "$T/conf/lander.conf" --clone "$W" --wt "$T/x/wt" --main-wt "$T/x/main" \
  --gates "$G" --gate-logs "$T/x/logs" --test-map "$T/x/map" --known-reds "$T/x/known-reds.txt" --flakes "$T/x/flakes.txt" \
  --gates-file "$T/x/gates.jsonl" --shard-hosts "$T/x/hosts.tsv") >/dev/null || exit 1
export LANDER_CONFIG=$T/conf/lander.conf
mkdir -p "$G" "$T/x/map" "$T/bin" && : >"$T/x/known-reds.txt"
# What an old host still holds: nothing reads it.
echo old.test.ts >"$T/x/map/tree-guards.txt"
# One file nobody ran here costs at most 90 s, 46 over the two workers: over the limit set here. slow.test.ts is over the per-file cap.
export LAND_SHARD_ABOVE=40
printf '%s' '{"projects":{"unit":{"files":{"extra1.test.ts":{"duration":5000000},"extra2.test.ts":{"duration":5000000},"slow.test.ts":{"duration":200000}}}}}' >"$T/x/map/results.json"
# The bound is for a lander that never gives the signal, not a time to beat.
fake_timeout "$T/bin" "$LG" || exit 1
fake_command "$T" until <<'EOF'
for _ in {1..600}; do [ -e "$1" ] && exit 0; sleep 0.05; done; exit 1
EOF
fake_command "$T/bin" node <<EOF
if [ "\$1" = --expose-gc ] && [ -e "$T/case.json" ]; then
  shift 2; "$T/until" "$T/floor-started"; exec "$REAL_NODE" --expose-gc "$SETUPDIR/test/select-stub.ts" "$W" "$T/case.json" "\$@"
fi
case "\$1" in
  tooling/test-select/main.ts) [ ! -e "$T/hold-selection" ] || { "$T/until" "$T/prepare-pid" && : >"$T/prepare-was-first"; }
    "$T/until" "$T/floor-started" && : >"$T/floor-was-first"
    [ -e "$T/floor-writes" ] && "$T/until" "$T/floor-wrote"
    cat "\${LAND_TEST_RECORD:-node_modules/.vitest}"/vitest/*/dependencies.json "\${LAND_TEST_RECORD:-node_modules/.vitest}/reads.json" >"$T/selection-read" 2>/dev/null
    cat "$T/selection"; exit 0 ;;
  tooling/cache/main.ts)
    case " \$* " in *" --plan "*) cat "\${LAND_TEST_RECORD:-node_modules/.vitest}"/vitest/*/dependencies.json >"$T/plan-read" 2>/dev/null ;; esac
    exit 1 ;;
esac
exec "$REAL_NODE" "\$@"
EOF
fake_command "$T/bin" pnpm <<EOF
printf '%s\n' "\$*" >>"$T/runs"
case " \$* " in *" guard.test.ts "*)
  if [ -e "$T/floor-writes" ]; then
    for f in node_modules/.vitest/vitest/*/dependencies.json node_modules/.vitest/reads.json; do echo floor-only >"\$f"; done; : >"$T/floor-wrote"
  fi
  : >"$T/floor-started"
  [ -e "$T/hold-floor" ] && "$T/until" "$T/shard-started" && : >"$T/shard-was-beside" ;;
esac
case " \$* " in *" slow.test.ts "*) "$T/until" "$T/shard-started" && : >"$T/shard-was-beside-late"; [ -e "$G/floor.done" ] && : >"$T/shard-too-soon" ;; esac
rc=0
for a in "\$@"; do case "\$a" in *.test.ts)
  if grep -qx "\$a" "$T/red" 2>/dev/null; then echo " FAIL  \$a > it > holds"; rc=1; else echo " ✓ \$a (1 test) 3ms"; fi ;; esac; done
exit \$rc
EOF
run() { # run <selected file>... → RC, from the real unit_tests
  rm -rf "$G"/* "$T/runs" "$T/rc" "$T"/floor-started "$T"/floor-was-first "$T"/floor-wrote "$T"/*-read "$T"/shard-* "$T"/prepare-*
  "$REAL_NODE" -e 'console.log(JSON.stringify({_tag:"Selected",files:process.argv.slice(1),added:[]}))' -- "$@" >"$T/selection"
  PATH="$T/bin:$PATH" LAND_SOURCE_ONLY=1 LAND_W=$W LAND_G=$G bash -c '
    . "$1"; . "$WARM_LANDER_TEST/warm-lander.sh"; lander_quick; MEMBERS=(one); TESTS=" changed.test.ts own.system.test.ts $2"; NO_SHARD=${3:-0}; MAX_WORKERS=2
    ${STEP:-unit_tests}; echo $? >"$4"' _ "$LG" "${OWN:-}" "${SINGLE:-0}" "$T/rc" >"$T/out" 2>&1 9>&-
  RC=$(cat "$T/rc" 2>/dev/null)
  [ "${STUB_DEBUG:-0}" = 1 ] && { cat "$T/out" "$T/runs" "$G/phases.tsv" "$G/tests.log"; echo "rc $RC"; }
  return 0
}
ran() { grep -c "[ ]$1\( \|\$\)" "$T/runs" 2>/dev/null; }
# A red needs an answer: a step that died without one must not pass for a refusal.
red() { [ -n "$RC" ] && [ "$RC" != 0 ]; }

if want order; then
touch "$T/hold-floor"; run guard.test.ts changed.test.ts extra1.test.ts extra2.test.ts; rm "$T/hold-floor"
check "the floor starts before the selection answers" '[ -e "$T/floor-was-first" ]'
check "the shards start while the floor runs, and this host's own waits for the floor's answer" '[ -e "$T/shard-was-beside" ] && [ "$(cat "$T/shard-started")" = "$G/floor.done" ]'
check "green floor, green shards: the step passes" '[ "$RC" = 0 ]'
check "the floor held the guard and the line's test file once, no system file, no removed file" '[ "$(ran guard.test.ts)" = 1 ] && [ "$(ran changed.test.ts)" = 1 ] && ! grep -q "system.test\|removed" "$T/runs"'
check "the step's log holds the floor's files and the shards'" 'grep -q "guard.test.ts" "$G/tests.log" && grep -q "extra2.test.ts" "$G/tests.log"'
check "four files counted, and the deadline may end the rest" '[ "$(cat "$G/tests.ran")" = 4 ] && [ -f "$G/tests.extra.start" ] && [ "$(cat "$G/tests.floor.rc")" = 0 ]'
check "with no likely-red file the rest is the shards' alone, each file once" '[ "$(cat "$T/shard-files")" = "extra1.test.ts extra2.test.ts" ] && ! grep -q "extra" "$T/runs"'
check "the phases are written down" 'grep -q "	floor\$" "$G/phases.tsv" && grep -q "	shards\$" "$G/phases.tsv"'

fi

if want likely; then
# The files earlier gates saw red (lander red-first) lead the floor, which no deadline cuts: this host runs them itself,
# right after the early floor, and the rest goes to the shards.
mkdir -p "$T/x/logs/20261222-101500-one"; echo src/a.ts >"$T/x/logs/20261222-101500-one/changed.files"
printf '%s\n' "extra2.test.ts > it > holds" "guard.test.ts > it > holds" >"$T/x/logs/20261222-101500-one/tests.failing"
run guard.test.ts changed.test.ts extra1.test.ts extra2.test.ts
check "a likely-red file runs here in the floor, once, and the shards get only the rest" '[ "$RC" = 0 ] && [ "$(ran extra2.test.ts)" = 1 ] && [ "$(cat "$T/shard-files")" = "extra1.test.ts" ] && [ "$(cat "$G/tests.ran")" = 4 ]'
check "it is the floor file the early floor does not hold, so it runs right after it" 'grep -qx extra2.test.ts "$G/floor.files" && [ "$(grep -c . "$T/runs")" = 2 ] && grep -q "floor-late" "$G/phases.tsv"'

echo extra2.test.ts >"$T/red"; run guard.test.ts changed.test.ts extra1.test.ts extra2.test.ts
check "a red in a likely-red file is red, and it is the floor's red now" 'red && [ "$(cat "$G/tests.floor.rc")" = 1 ] && grep -q "FAIL  extra2.test.ts" "$G/tests.log"'
: >"$T/red"; OWN=slow.test.ts run guard.test.ts changed.test.ts slow.test.ts extra1.test.ts extra2.test.ts
check "the line's own file over the per-file cap and the likely-red one both run here, ahead of the rest" '[ "$RC" = 0 ] && [ "$(ran slow.test.ts)" = 1 ] && [ "$(ran extra2.test.ts)" = 1 ] && [ "$(cat "$T/shard-files")" = "extra1.test.ts" ] && [ "$(cat "$G/tests.ran")" = 5 ]'
SINGLE=1 run guard.test.ts changed.test.ts extra1.test.ts extra2.test.ts
check "without shards every selected file still runs exactly once, here" '[ "$RC" = 0 ] && [ -z "$(grep -o "[a-z0-9]*\.test\.ts" "$T/runs" | sort | uniq -d)" ] && [ "$(cat "$G/tests.ran")" = 4 ]'
rm -rf "$T/x/logs"/*; : >"$T/red"
fi

if want red; then
echo guard.test.ts >"$T/red"
run guard.test.ts changed.test.ts extra1.test.ts extra2.test.ts
check "a red floor beside green shards is red, and the deadline may not excuse it" 'red && [ ! -f "$G/tests.extra.start" ] && grep -q "FAIL  guard.test.ts" "$G/tests.log"'
run
check "a red floor under an empty selection is red" 'red && grep -q "FAIL  guard.test.ts" "$G/tests.log"'
fi

if want red-rest; then
echo guard.test.ts >"$T/red"
SINGLE=1 run guard.test.ts extra1.test.ts
check "a red floor on an unsharded gate is red, and the rest still ran" 'red && [ "$(ran extra1.test.ts)" = 1 ]'
echo extra1.test.ts >"$T/red"; SINGLE=1 run guard.test.ts extra1.test.ts
check "a red in the rest of an unsharded gate is red under a green floor" 'red && grep -q "FAIL  extra1.test.ts" "$G/tests.log"'
echo slow.test.ts >"$T/red"
OWN=slow.test.ts run guard.test.ts changed.test.ts slow.test.ts extra1.test.ts
check "the line's own file over the per-file cap runs after the early floor, uncut, and its red counts" 'red && [ "$(ran slow.test.ts)" -ge 1 ] && [ ! -f "$G/tests.extra.start" ]'
check "a floor file only the selection knows runs beside the shards too, before this host's own shard may start" '[ -e "$T/shard-was-beside-late" ] && [ ! -e "$T/shard-too-soon" ] && [ -e "$G/floor.done" ]'
: >"$T/red"
touch "$T/red-shard"; run guard.test.ts changed.test.ts extra1.test.ts
check "a red shard beside a green floor is red" 'red'; rm "$T/red-shard"

fi

if want record; then
# The floor ends and writes its own record while the selection has not read one yet: both readers still see the whole one.
echo whole-record >"$T/x/map/dependencies.json"; echo whole-reads >"$T/x/map/reads.json"; echo '// missFiles' >tooling/cache/cache.ts
touch "$T/floor-writes"; run guard.test.ts changed.test.ts extra1.test.ts; rm "$T/floor-writes"
check "the selection reads the whole record after the floor wrote its own" '[ -e "$T/floor-wrote" ] && [ "$(cat "$T/selection-read")" = "$(printf "whole-record\nwhole-reads")" ]'
check "so does the cache plan" '[ "$(cat "$T/plan-read")" = whole-record ]'
check "the floor's own record stays where Vitest keeps it" 'grep -qx floor-only node_modules/.vitest/vitest/*/dependencies.json'
fi

if want guards; then
# A host's tree-guards.txt outlived the list it copied (2026-12-06 to 12-23) and kept dropped files in every floor.
run changed.test.ts extra1.test.ts
check "the floor is the tree's own guards and the line's own files, not a guard only the host's old copy names" '[ "$RC" = 0 ] && [ "$(tr "\n" " " <"$G/floor.early")" = "changed.test.ts guard.test.ts " ] && ! grep -q "old.test.ts" "$T/runs"'
run old.test.ts changed.test.ts extra1.test.ts
check "a file dropped from the list still runs once when the selection picks it, after the floor" '[ "$RC" = 0 ] && ! grep -q "old.test.ts" "$G/floor.early" && [ "$(cat "$T/shard-files" "$T/runs" | grep -c "old.test.ts")" = 1 ]'
echo "throw new Error('broken list')" >plugins/project-checks/src/tree-guards.ts; run changed.test.ts extra1.test.ts
check "a list that does not load refuses the line and says so, and nothing ran without its guards" 'red && grep -q "tree-guards.ts does not load" "$G/tests.log" && grep -q "broken list" "$G/tests.log" && [ ! -e "$T/runs" ]'
rm plugins/project-checks/src/tree-guards.ts; run changed.test.ts extra1.test.ts
check "a line that deletes the list is refused the same way" 'red && grep -q "tree-guards.ts does not load" "$G/tests.log" && [ ! -e "$T/runs" ]'
fake_guards guard.test.ts removed.test.ts
fi

if want away; then
# The line's own file whose tests may skip on this host runs on another one too, in a sharded gate and in an unsharded one.
echo "it.skipIf(mac)('runs there', () => {})" >>changed.test.ts
run guard.test.ts changed.test.ts extra1.test.ts
check "a sharded gate hands its shards the line's own host-bound file beside the rest, and the note says so" '[ "$RC" = 0 ] && [ "$(cat "$T/shard-away")" = changed.test.ts ] && [ "$(cat "$T/shard-files")" = extra1.test.ts ] && grep -q "stub ran changed.test.ts" "$G/select.note"'
touch "$T/hold-floor"; OWN=old.test.ts run guard.test.ts changed.test.ts old.test.ts; rm "$T/hold-floor"
check "an unsharded gate sends that file alone, beside its floor" '[ "$RC" = 0 ] && [ -e "$T/shard-was-beside" ] && [ "$(cat "$T/shard-away")" = changed.test.ts ] && [ -z "$(tr -d "\n" <"$T/shard-files")" ] && [ "$(ran changed.test.ts)" = 1 ]'
check "its note says where the file ran, and a rerun may use the fleet folders only now" 'grep -q "stub ran changed.test.ts" "$G/select.note" && [ -f "$G/shards.none" ]'
# Skipped there, that file has only this host's run as its proof (2026-12-23): it runs here whatever the other host did.
touch "$T/skip-shard"
for rest in extra1.test.ts ""; do
  run guard.test.ts changed.test.ts $rest
  check "the line's own file wholly skipped on the other host ran here, and the note names the skip (${rest:-unsharded})" '[ "$RC" = 0 ] && [ "$(ran changed.test.ts)" = 1 ] && grep -q "skipped tests: changed.test.ts 2/2 on stub" "$G/select.note"'
done
rm "$T/skip-shard"
touch "$T/red-shard"; run guard.test.ts changed.test.ts
check "a red there refuses an unsharded gate whose own run is green, and triage reads it" 'red && grep -q "changed.test.ts (1 test)" "$G/tests.log" && [ "$(cat "$G/tests.floor.rc")" = 0 ]'
run
check "so does an empty selection" 'red && [ -e "$T/shard-started" ]'; rm "$T/red-shard"
SINGLE=1 run guard.test.ts changed.test.ts
check "a gate without shards stays here and names the file as not run" '[ "$RC" = 0 ] && [ ! -e "$T/shard-started" ] && grep -q "changed.test.ts not run on another host" "$G/select.note"'
touch "$T/old-shard"; run guard.test.ts changed.test.ts; rm "$T/old-shard"
check "a shard-unit.ts that knows no such file says the same" '[ "$RC" = 0 ] && grep -q "changed.test.ts not run on another host" "$G/select.note"'
echo '// plain' >changed.test.ts; run guard.test.ts changed.test.ts
check "a file with no such test asks no other host" '[ "$RC" = 0 ] && [ ! -e "$T/shard-started" ] && ! grep -q "another host" "$G/select.note"'
fi

if want prepare; then
# The other hosts get the tree while this one selects: the selector answers only once the copy started.
export STEP=tests_step; echo '# hosts' >"$T/x/hosts.tsv"; ended() { [ -s "$T/prepare-pid" ] && ! kill -0 "$(cat "$T/prepare-pid")" 2>/dev/null && "$T/until" "$G/prepare/done"; }
touch "$T/hold-selection"; echo '// SHARD_PREPARED' >>tooling/land-shard/shard-unit.ts
run guard.test.ts changed.test.ts extra1.test.ts
check "the copy to the other hosts starts before the selection answers, and the shards are told where its answer is" '[ "$RC" = 0 ] && [ -e "$T/prepare-was-first" ] && [ "$(cat "$T/shard-prepared")" = "$G/prepare" ]'
check "the step's end leaves no copy running, and a shard that waits for it is released" ended
run guard.test.ts changed.test.ts
check "so does a step that needed no other host" '[ "$RC" = 0 ] && [ ! -e "$T/shard-started" ] && ended'
rm "$T/hold-selection"; echo guard.test.ts >"$T/red"; run guard.test.ts changed.test.ts; : >"$T/red"
check "a red step stays red" 'red && ! kill -0 "$(cat "$T/prepare-pid" 2>/dev/null || echo 999999)" 2>/dev/null'
SINGLE=1 run guard.test.ts changed.test.ts extra1.test.ts
check "a gate without shards copies nothing" '[ "$RC" = 0 ] && [ ! -e "$T/prepare-pid" ]'
rm "$T/x/hosts.tsv"; run guard.test.ts changed.test.ts extra1.test.ts
check "nor one that knows no other host" '[ "$RC" = 0 ] && [ ! -e "$T/prepare-pid" ] && [ -z "$(cat "$T/shard-prepared")" ]'
unset STEP
fi

if want settings; then
# LAND_RELATED and LAND_RED_BEFORE change what the selection answers, never what the early floor holds: with the real
# budget and filter, every selected file still runs exactly once, here or on a shard. two.test.ts reads only the name that
# did not move, and was red before; changed.test.ts reads the same name, but the line touched it.
mkdir -p tooling/test-select "$T/x/logs/20261222-101500-one"
printf "'--budget' '--related' '--red-before'\n" >tooling/test-select/main.ts
printf 'export const one = 10\nexport const two = 2\n' >lib.ts
echo lib.ts >"$T/x/logs/20261222-101500-one/changed.files"
printf '%s > it > holds\n' extra2.test.ts guard.test.ts two.test.ts | tee "$T/x/logs/20261222-101500-one/tests.new" >"$T/x/logs/20261222-101500-one/tests.failing"
cat >"$T/case.json" <<'EOF'
{"changed":["lib.ts","changed.test.ts"],
 "why":{"guard.test.ts":["tree guard"],"changed.test.ts":["changed","imports lib.ts"],"extra1.test.ts":["imports lib.ts"],
  "extra2.test.ts":["imports lib.ts"],"two.test.ts":["imports lib.ts"],"slow.test.ts":["imports lib.ts"]},
 "loaded":{"changed.test.ts":["lib.ts"],"extra1.test.ts":["lib.ts"],"extra2.test.ts":["lib.ts"],"two.test.ts":["lib.ts"],"slow.test.ts":["lib.ts"]},
 "seconds":{"extra1.test.ts":80,"extra2.test.ts":80,"slow.test.ts":200}}
EOF
run
everywhere() { { grep -o '[a-z0-9]*\.test\.ts' "$T/runs"; tr ' ' '\n' <"$T/shard-files"; } | sort; }
check "by default the selection gets both settings and the reds of the kept gate" '[ "$(cat "$G/red-before.files")" = "$(printf "extra2.test.ts\nguard.test.ts\ntwo.test.ts")" ] && grep -q "\"unrelated\":{\"files\":\[\"two.test.ts\"\]" "$G/select.json" && grep -q "\"slow\":\[\"slow.test.ts\"\]" "$G/select.json"'
check "early floor, floor and shards together run every selected file once, and nothing else" '[ "$RC" = 0 ] && [ "$(everywhere)" = "$(printf "%s.test.ts\n" changed extra1 extra2 guard)" ] && [ "$(cat "$G/tests.ran")" = 4 ]'
check "a file that was red before runs here in the floor and once, and the shards get the rest" '[ "$(ran extra2.test.ts)" = 1 ] && [ "$(cat "$T/shard-files")" = "extra1.test.ts" ]'
SINGLE=1 run
check "so does an unsharded gate" '[ "$RC" = 0 ] && [ "$(grep -o "[a-z0-9]*\.test\.ts" "$T/runs" | sort)" = "$(printf "%s.test.ts\n" changed extra1 extra2 guard)" ]'
rm "$T/case.json"
fi

echo "pass=$pass fail=$fail"
[ "$fail" = 0 ]
