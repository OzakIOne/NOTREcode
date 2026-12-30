#!/usr/bin/env bash
# main-check-stub.sh <main-check entry> [part]: main-check takes every location from landq.conf and says, in the log, why
# nothing ran (2026-12-13: its git dir was a deleted thread folder and every run exited with git's own error), and its
# --static-only run writes main's static record. A fake ssh/scp stand in for the lander; nothing leaves this folder.
# main-check.system.test.ts drives it against the TypeScript tool through a small `node main-check.ts` entry, one test per
# part; with no part named, all run in turn. The files gates left out have deferred-system-stub.sh.
set -u
MC=${1:?pass the main-check entry}
PARTS="config base-status"
PART=${2:-}
if [ -z "$PART" ]; then rc=0; for p in $PARTS; do echo "# $p"; bash "$0" "$MC" "$p" || rc=1; done; exit $rc; fi
case " $PARTS " in *" $PART "*) ;; *) echo "no part $PART; the parts: $PARTS" >&2; exit 64 ;; esac
SETUPDIR=$(cd "$(dirname "$0")/.." && pwd)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
pass=0 fail=0
check() { if eval "$2"; then echo "ok   $1"; pass=$((pass + 1)); else echo "FAIL $1"; fail=$((fail + 1)); if [ "${STUB_DEBUG:-0}" != 1 ] && [ -s "$T/out3" ]; then printf '%s\n' "--- out3 (tail)"; tail -n 12 "$T/out3"; fi; fi; }
finish() {
  [ "${STUB_DEBUG:-0}" = 1 ] && { echo "--- out"; cat "$T/out"; echo "--- calls"; cat "$T/remote-calls" 2>/dev/null; }
  echo "pass=$pass fail=$fail"
  [ "$fail" = 0 ] && [ "$pass" -gt 0 ]; exit
}
# A lander exports where its own store is: the default place here is under $T, or a check would write into the real one.
unset NOTRECODE_CACHE_DIR LANDER_CACHE_ENV
# A part starts the same few programs dozens of times: compiled once, they cost it a third less processor time.
export NODE_COMPILE_CACHE=$T/compile-cache
export HOME=$T GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
git init -q --bare "$T/origin.git"
git init -q -b main "$T/src"
# The tree the lander worktree checks out: its own static-steps stands in for the real one, so a run reaches the record
# paths without running a check.
mkdir -p "$T/src/tooling/land-queue"
cat >"$T/src/tooling/land-queue/static-steps.ts" <<'JS'
import fs from 'node:fs'
const args = process.argv.slice(2)
const flag = (name) => {
  const at = args.indexOf(`--${name}`)
  return at === -1 ? undefined : args[at + 1]
}
const out = flag('out') ?? ''
const diagnostics = flag('diagnostics')
if (process.env.STUB_STATIC_INTERRUPT === '1') {
  console.error('static-steps: interrupted (fmt 137: timed out, killed or never started)')
  process.exit(75)
}
// STUB_STATIC_HOLD=<path>: the steps say they started, then run (60 s at most) until something ends them.
const hold = process.env.STUB_STATIC_HOLD
if (hold) {
  fs.writeFileSync(`${hold}.tmp`, String(process.pid))
  fs.renameSync(`${hold}.tmp`, `${hold}.pid`)
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000)
}
fs.mkdirSync(out, { recursive: true })
fs.writeFileSync(diagnostics ?? `${out}/static-diagnostics`, 'lint\t<ws>/tooling/static-check.ts\tno-unused-vars\tVariable x is declared but never used.\n')
console.log('static: typecheck 0 0s lint 1 0s fmt 0 0s regen 0 0s map 0 0s features 0 0s 1 finding(s)')
JS
cp "$SETUPDIR/land-git.sh" "$SETUPDIR/give-way.sh" "$T/src/tooling/land-queue/"
git -C "$T/src" add -A && git -C "$T/src" commit -q -m one && git -C "$T/src" push -q "$T/origin.git" main
MAIN=$(git -C "$T/src" rev-parse HEAD)
git init -q --bare "$T/push.git" && git -C "$T/push.git" remote add origin "$T/origin.git"
mkdir -p "$T/fleet" "$T/bin"
for c in ssh scp; do printf '#!/usr/bin/env bash\necho "%s $*" >>"%s/remote-calls"\nexit 1\n' "$c" "$T" >"$T/bin/$c"; chmod +x "$T/bin/$c"; done
conf() { node "$SETUPDIR/setup-lander.ts" --queue --config "$T/landq.conf" --fleet "$T/fleet" --state "$T/state" --repo "$1" \
  --checkout "$T/fleet" --main-check "$MC" --host "lander1,ssh=lander-alias,config=/l/lander.conf" "${@:2}" >/dev/null; }
run() { (cd "$T/fleet" && PATH="$T/bin:$PATH" LANDQ_CONFIG=${1-$T/landq.conf} bash "$MC" ${2---static-only} >"$T/out" 2>&1; echo $? >"$T/rc"); }

if [ "$PART" = config ]; then
run ""
check "no landq.conf: exit 78 naming setup-lander" '[ "$(cat "$T/rc")" = 78 ] && grep -q "setup-lander.ts --queue" "$T/out"'
conf "$T/gone-thread-folder" --main-check-wt /l/wt --main-check-out /l/out
run
check "a repo that is not a git dir says so and that nothing was checked" '[ "$(cat "$T/rc")" = 78 ] && grep -q "is not a git dir" "$T/out" && grep -q "nothing was checked on main" "$T/out"'
conf "$T/push.git"
run
check "no main_check_wt/out names the flags that write them" '[ "$(cat "$T/rc")" = 78 ] && grep -q -- "--main-check-wt" "$T/out"'
conf "$T/push.git" --main-check-wt /l/wt --main-check-out /l/out
rm -f "$T/remote-calls"
for flags in "" "--deferred-system --static-only"; do
  run "$T/landq.conf" "$flags"
  check "a start with '$flags' names the two runs, asks no lander and exits 78" '[ "$(cat "$T/rc")" = 78 ] && grep -q -- "--deferred-system .*--static-only" "$T/out" && [ ! -e "$T/remote-calls" ]'
done
run
check "a complete landq.conf uses the lander, worktree, out folder and lander.conf it names" 'grep -q "base-status $MAIN" "$T/out" && grep -q "^ssh .*lander-alias" "$T/remote-calls" && grep -q "W=/l/wt-static" "$T/remote-calls" && grep -q "O=/l/out-static" "$T/remote-calls" && grep -q "/l/lander.conf" "$T/remote-calls"'
finish
fi

# --- A lander that runs what main-check sends, for real: a local clone, its own lander.conf, one worktree, and the fake
# ssh executes the script with this machine's shell.
L=$T/lander
mkdir -p "$L/bin"
git clone -q "$T/origin.git" "$L/clone"
cat >"$L/lander.conf" <<EOF
LANDER_CLONE=$L/clone
LANDER_TEST_MAP=$L/test-map
LANDER_KNOWN_REDS=$L/known-reds.txt
LANDER_PATH=$L/bin
LANDER_WT=$L/never
LANDER_MAIN_WT=$L/never-main
LANDER_GATES=$L/gates
LANDER_GATE_LOGS=$L/gate-logs
LANDER_FLAKES=$L/flakes.txt
LANDER_GATES_FILE=$L/gates.jsonl
LANDER_SHARD_HOSTS=$L/hosts.tsv
SHARD_LAND_LOCK=$L/lock
EOF
cat >"$L/bin/ssh" <<EOF
#!/usr/bin/env bash
echo "ssh \$*" >>"$T/calls3"
for last; do :; done
exec bash -c "\$last"
EOF
cat >"$L/bin/scp" <<EOF
#!/usr/bin/env bash
echo "scp \$*" >>"$T/calls3"
args=()
for a in "\$@"; do case "\$a" in -q|-r|-p) ;; *) args+=("\$a") ;; esac; done
n=\${#args[@]}; dest=\${args[\$((n - 1))]}
for ((i = 0; i < n - 1; i++)); do
  src=\${args[\$i]}
  case "\$src" in lander-alias:*) src=\${src#lander-alias:} ;; esac
  cp -- "\$src" "\$dest"
done
EOF
printf '#!/usr/bin/env bash\nexit 0\n' >"$L/bin/pnpm"
REAL_NODE=$(command -v node)
cat >"$L/bin/node" <<EOF
#!/usr/bin/env bash
case "\$1" in
  -e | tooling/land-queue/static-steps.ts) exec $REAL_NODE "\$@" ;;
  tooling/land-queue/static-diff-main.ts)
    step=""; prev=""
    for a in "\$@"; do [ "\$prev" = --step ] && step=\$a; prev=\$a; done
    printf '%s\t<ws>/tooling/static-check.ts\tlint(no-unused-vars)\tVariable 'x' is declared but never used.\n' "\$step"
    exit 0 ;;
  --run) case "\$2" in lint) printf 'lint: 1 of 1 steps red: oxlint.\n'; exit 1 ;; *) exit 0 ;; esac ;;
esac
exit 0
EOF
chmod +x "$L/bin/"*
landerconf() { node "$SETUPDIR/setup-lander.ts" --queue --config "$T/$1" --fleet "$T/fleet3" --state "$T/state" --repo "$T/push.git" \
  --checkout "$T/fleet3" --main-check "$MC" --main-check-wt "$2" --main-check-out "$L/out" --host "lander1,ssh=${3:-lander-alias},config=$L/lander.conf" >/dev/null; }
landerconf landq3.conf "$L/mcwt"
advance() { git -C "$T/src" commit -q --allow-empty -m "next $1" && git -C "$T/src" push -q "$T/origin.git" main && NEW=$(git -C "$T/src" rev-parse HEAD); }
NEW=$MAIN
mkdir -p "$T/fleet3"
MCD=$T/fleet3/main-check
static3() { (cd "$T/fleet3" && PATH="$L/bin:$PATH" LANDQ_CONFIG="$T/${1:-landq3.conf}" bash "$MC" --static-only >"$T/out3" 2>&1; echo $? >"$T/rc3"); }
bash -c 'exit 0' & dead=$!; wait "$dead"
if [ "$PART" = base-status ]; then
# --- base-status (owner, 2026-12-22): `landq.sh base-status` (main-check --static-only) runs the static steps alone on
# main's tip and is the record's only writer; two starts take turns on main-check/.static-lock.
rm -f "$T/calls3"; static3
check "the static-only run stores main's static diagnostics beside the lander's known reds, step-annotated" '[ -s "$L/base-status/$MAIN.json" ] && grep -qF "lint\t<ws>/tooling/static-check.ts\t" "$L/base-status/$MAIN.json"'
check "a red static step is its own answer: the record holds its finding" '[ "$(cat "$T/rc3")" = 0 ] && grep -q "static: .*lint 1 " "$L/out-static/static.log" && [ -s "$MCD/static-$MAIN.diagnostics" ]'
check "a queue host without a main checkout says the hold misses the sha's static diagnostics" 'grep -q "WARNING no checkout= in .* names a main checkout" "$T/out3"'
advance outside; rm -f "$T/calls3"; static3
check "a tip with no record: the static-only run writes its record in its own worktree" '[ "$(cat "$T/rc3")" = 0 ] && grep -q "base-status $NEW (static steps only" "$T/out3" && [ -s "$MCD/base-status-$NEW.json" ] && [ -s "$L/base-status/$NEW.json" ] && grep -q "W=$L/mcwt-static" "$T/calls3"'
check "the static-only run drops its lock" '[ ! -e "$MCD/.static-lock" ]'
rm -f "$T/calls3"; static3
check "a second start for the same tip runs nothing" 'grep -q "record is already written" "$T/out3" && [ ! -s "$T/calls3" ]'
advance locked; mkdir -p "$MCD/.static-lock"; echo $$ >"$MCD/.static-lock/pid"
rm -f "$T/calls3"; static3
check "a second static-only start while one runs (live lock): no second run" 'grep -q "another static-only run holds" "$T/out3" && [ ! -s "$T/calls3" ] && [ ! -e "$MCD/base-status-$NEW.json" ] && [ "$(cat "$MCD/.static-lock/pid")" = $$ ]'
echo "$dead" >"$MCD/.static-lock/pid"
static3
check "a lock whose holder is gone is cleared and the sha gets its record" '[ -s "$MCD/base-status-$NEW.json" ] && [ ! -e "$MCD/.static-lock" ]'
advance killed; export STUB_STATIC_INTERRUPT=1; static3; unset STUB_STATIC_INTERRUPT
check "an interrupted static run writes no record anywhere and drops its lock" 'grep -q "no base-status record" "$T/out3" && [ ! -e "$MCD/base-status-$NEW.json" ] && [ ! -e "$L/base-status/$NEW.json" ] && [ ! -e "$MCD/.static-lock" ]'
# The steps were load beside every gate after each push (2026-12-23): a gate goes first, before and during the run.
mkdir -p "$L/lock"; sleep 120 & gate=$!; echo "$gate" >"$L/lock/pid"
advance gated; rm -f "$T/calls3"; static3
check "a gate on the lander: the static-only run starts nothing, says so and asks for the next look soon" '[ "$(cat "$T/rc3")" = 0 ] && grep -q "base-status ${NEW:0:12}: a landing gate runs on lander" "$T/out3" && ! grep -q static-steps "$T/calls3" && [ -e "$MCD/.static-waiting" ] && [ ! -e "$MCD/base-status-$NEW.json" ] && [ ! -e "$MCD/.static-lock" ]'
kill "$gate"; wait "$gate" 2>/dev/null
(export STUB_STATIC_HOLD="$T/steps"; static3) & held=$!
for _ in $(seq 300); do [ -e "$T/steps.pid" ] && break; sleep 0.1; done
check "no gate any more: the steps run and nothing waits" '[ -e "$T/steps.pid" ] && [ ! -e "$MCD/.static-waiting" ]'
sleep 120 & gate=$!; echo "$gate" >"$L/lock/pid"
wait "$held"
check "a gate that starts ends the running steps, with no record and the gate untouched" '[ "$(cat "$T/rc3")" = 0 ] && grep -q "ended for a landing gate that started" "$T/out3" && ! kill -0 "$(cat "$T/steps.pid")" 2>/dev/null && kill -0 "$gate" && [ -e "$MCD/.static-waiting" ] && [ ! -e "$MCD/base-status-$NEW.json" ] && [ ! -e "$L/base-status/$NEW.json" ] && [ ! -e "$MCD/.static-lock" ]'
kill "$gate"; wait "$gate" 2>/dev/null
SKIPPED=$NEW; advance ungated; static3
check "once the gate is gone the next start records main's newest tip only" '[ -s "$MCD/base-status-$NEW.json" ] && [ ! -e "$MCD/base-status-$SKIPPED.json" ] && [ ! -e "$MCD/.static-waiting" ]'
# The queue host lands itself (`ssh=local`): its script runs in its own shell and its files are plain paths.
landerconf landq5.conf "$L/mcwt" local; rm -f "$T/calls3"; advance local; static3 landq5.conf
check "a lander with ssh=local is checked without ssh and its record is written" '[ "$(cat "$T/rc3")" = 0 ] && [ -s "$MCD/base-status-$NEW.json" ] && grep -q "^scp " "$T/calls3" && ! grep -qE "^ssh |local:" "$T/calls3"'
# 2026-12-14: the clone pruned the worktree's registration but its folder stayed: every git command there answered
# `fatal: gitfile does not point to a valid repository`, and the output of the run before came back as a fresh record.
W=$L/mcwt-static
rm -rf "$L/clone/.git/worktrees/mcwt-static"
check "the fixture is the real failure: a checkout whose gitfile names a removed worktree" '! git -C "$W" rev-parse --is-inside-work-tree >/dev/null 2>&1'
advance dangle; rm -f "$T/calls3"; static3
check "a worktree the clone no longer has is removed and added again, not trusted" '[ "$(cat "$T/rc3")" = 0 ] && grep -q "not a usable git checkout" "$T/out3" && [ -s "$MCD/base-status-$NEW.json" ] && [ "$(git -C "$W" rev-parse HEAD)" = "$NEW" ]'
check "the checkout takes the lander's clean step, which drops a package main deleted" 'grep -q "lander-main.ts clean-checkout" "$T/calls3"'
printf '#!/usr/bin/env bash\nexit 1\n' >"$L/bin/pnpm"; advance stall; static3
check "a run whose install fails brings back nothing of the run before and writes no record" 'grep -q "no base-status record" "$T/out3" && [ ! -e "$MCD/base-status-$NEW.json" ] && [ ! -e "$L/base-status/$NEW.json" ]'
printf '#!/usr/bin/env bash\nexit 0\n' >"$L/bin/pnpm"
# main-check owns its worktrees; the lander's own are never removed, even when the config names one.
mkdir -p "$L/never-static"; : >"$L/never-static/keep"
sed "s|^LANDER_WT=.*|LANDER_WT=$L/never-static|" "$L/lander.conf" >"$L/lander.tmp"; mv "$L/lander.tmp" "$L/lander.conf"
advance refuse; landerconf landq4.conf "$L/never"; static3 landq4.conf
check "a main_check_wt that names the lander's own worktree is refused, and nothing is removed" '[ -f "$L/never-static/keep" ] && [ "$(cat "$L/out-static/remote.rc")" = "rc=128 reason=main_check_wt names the lander worktree, which main-check never touches" ] && [ ! -e "$MCD/base-status-$NEW.json" ]'
fi
finish
