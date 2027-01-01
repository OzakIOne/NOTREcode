#!/usr/bin/env bash
# deferred-system-stub.sh <main-check entry>: the system files landing gates left out run on main after the push, once, on
# a lander with no gate, and give way to a gate that starts (main-check.ts --deferred-system, deferred-system.sh). Two
# fake landers behind a fake ssh that runs each script here for real: real git, real clones, a fake pnpm that answers for
# vitest. deferred-system.system.test.ts drives it.
set -u
MC=${1:?pass the main-check entry}
Q=$(cd "$(dirname "$0")/.." && pwd); ROOT=$(cd "$Q/../.." && pwd)
T=$(cd "$(mktemp -d)" && pwd -P); GATE=""
trap '[ -n "$GATE" ] && kill $GATE 2>/dev/null; rm -rf "$T"' EXIT
pass=0 fail=0
check() { if eval "$2"; then echo "ok   $1"; pass=$((pass + 1)); else echo "FAIL $1"; fail=$((fail + 1)); tail -n 25 "$T/out" | sed 's/^/     | /'; fi; }
export HOME=$T GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
REAL_NODE=$(command -v node)
git init -q --bare "$T/origin.git"; git init -q -b main "$T/src"
mkdir -p "$T/src/tooling/land-queue" "$T/src/tooling/cache" "$T/src/tooling/quarantine" "$T/src/verification/acceptance/test" "$T/src/s" "$T/src/x" "$T/bin" "$T/behave" "$T/fleet/main-system"
cp "$Q/land-git.sh" "$Q/deferred-system.sh" "$Q/give-way.sh" "$Q/orphan-sweep.ts" "$T/src/tooling/land-queue/"
: >"$T/src/tooling/cache/main.ts"; echo node_modules >"$T/src/.gitignore"
mkdir -p "$T/fleet/tooling/test-select"; : >"$T/fleet/tooling/test-select/merge-record.ts"
for f in green red flaky slow other later old shaky nowhere quoting yield; do : >"$T/src/s/$f.system.test.ts"; done
for f in near cached other; do : >"$T/src/x/$f.test.ts"; done
for f in proof long; do : >"$T/src/verification/acceptance/test/$f.system.test.ts"; done
echo '{ "entries": [{ "file": "s/shaky.system.test.ts" }] }' >"$T/src/tooling/quarantine/quarantine.json"
commit() { git -C "$T/src" add -A; git -C "$T/src" commit -q --allow-empty -m "$1"; git -C "$T/src" rev-parse HEAD; }
push() { git -C "$T/src" push -q "$T/origin.git" main; }
ONE=$(commit one); TWO=$(commit two); push
git init -q --bare "$T/push.git" && git -C "$T/push.git" remote add origin "$T/origin.git"

cat >"$T/bin/ssh" <<EOS
#!/usr/bin/env bash
for last; do :; done
case " \$* " in *" down "*) [ -e "$T/down-answers" ] || exit 255 ;; esac
printf '%s\n' "\$*" >>"$T/ssh-calls"
# The hosts stored the void, and the run that sent it dies before it reads their answer.
case "\$last" in *task-cache*) [ -e "$T/kill-run" ] && { bash -c "\$last" >/dev/null; kill -9 \$PPID; exit 1; } ;; esac
exec bash -c "\$last"
EOS
# rsync between this folder and a lander's: the host's name goes, the copy is real.
cat >"$T/bin/rsync" <<EOS
#!/usr/bin/env bash
args=()
for a in "\$@"; do case "\$a" in one:* | two:*) args+=("\${a#*:}") ;; *) args+=("\$a") ;; esac; done
exec "$(command -v rsync)" "\${args[@]}"
EOS
# What vitest and the read tracer leave of a unit file: a row that loaded src/<name>.ts and read data/<name>.json.
MAPDIR=$(sed -n 's/^MAPDIR=//p' "$Q/land-git.sh")
# vitest: each file does what behave/<name> says (green when unset). `hold` waits in a child until it is killed. `nap <s>`
# sleeps that long first, `nap-red <s>` sleeps, then fails as a red: the seconds a file really took are the subject of the
# daily limit, so those two take real time. A file its --project does not collect gets vitest's real answer, colours included.
cat >"$T/bin/pnpm" <<EOS
#!/usr/bin/env bash
[ "\$1" = install ] && { [ ! -e "$T/no-install" ]; exit; }
for f; do :; done
name=\${f##*/}; name=\${name%%.*}
echo "\${NOTRECODE_HEAVY_QUEUE:-on}" >>"$T/queue"
echo "\$(basename "\$(dirname "\$PWD")") \$name" >>"$T/runs"
does=\$(cat "$T/behave/\$name" 2>/dev/null)
project=unit; case \$f in *.system.test.ts) project=system ;; esac; case \$f in verification/acceptance/*) project=acceptance ;; esac
case "\$name \$*" in shaky*|nowhere*) project=none ;; esac
case " \$* " in *" --project \$project "*) ;; *)
  printf '\n RUN  v5\n\n\033[31mNo test files found, exiting with code 1\n\033[39m\nfilter: %s\n' "\$f"; exit 1 ;;
esac
case "\$does" in
  nap-red*) sleep "\${does#nap-red}"; does=red ;;
  nap*) sleep "\${does#nap}" ;;
esac
[ "\$does" = flaky ] && { does=red; echo green >"$T/behave/\$name"; }
if [ "\$project" = unit ]; then
  mkdir -p "$MAPDIR" node_modules/.vitest/reads
  printf '{"projects":{"unit":{"modules":["src/%s.ts"],"files":{"%s":{"at":%s000,"deps":[0]}}}}}' "\$name" "\$f" "\$(date +%s)" >"$MAPDIR/dependencies.json"
  printf '{"projects":{"unit":{"files":{"%s":{"duration":4000}}}}}' "\$f" >"$MAPDIR/results.json"
  printf '{"file":"%s","read":["data/%s.json"],"listed":[],"probed":[]}' "\$f" "\$name" >"node_modules/.vitest/reads/\${f//\//__}.json"
fi
case \$does in
  red) printf ' ❯ |system| %s (1 test | 1 failed) 3ms\n   ❯ group (1)\n     × breaks 1ms\n\n⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯\n\n FAIL  |system| %s > group > breaks\n\n Test Files  1 failed (1)\n' "\$f" "\$f"; exit 1 ;;
  quotes) printf '\n RUN  v5\n\nNo test files found, exiting with code 1\n FAIL  |system| %s > group > breaks\n\n Test Files  1 failed (1)\n' "\$f"; exit 1 ;;
  hold) sleep 300 & echo \$! >"$T/held.pid"; mv "$T/held.pid" "$T/held"; wait ;;
esac
for arg; do case \$arg in --outputFile.json=*) printf '{"testResults":[{"name":"%s/%s","startTime":1000,"endTime":3500}]}' "\$PWD" "\$f" >"\${arg#*=}" ;; esac; done
echo " ✓ |system| \$f (1 test) 3ms"
EOS
cat >"$T/bin/node" <<EOS
#!/usr/bin/env bash
case "\$1" in
  *lander-main.ts) case "\$2" in failing-ids | kr-main-run) ;; *) exit 0 ;; esac; shift; exec "$REAL_NODE" "$ROOT/plugins/integration-queue/src/lander-main.ts" "\$@" ;;
  *system-plan-main.ts) shift; exec "$REAL_NODE" "$Q/system-plan-main.ts" "\$@" ;;
  *merge-record.ts) shift; exec "$REAL_NODE" "$ROOT/tooling/test-select/merge-record.ts" "\$@" ;;
  *orphan-sweep.ts) shift; exec "$REAL_NODE" "$Q/orphan-sweep.ts" "\$@" ;;
  tooling/cache/main.ts)
    shift
    echo "\$*" >>"$T/cache-calls"
    files=(); plan=0
    for a in "\$@"; do case "\$a" in --plan) plan=1 ;; *.test.ts) files+=("\$a") ;; esac; done
    if [ "\$plan" = 1 ]; then
      # A shape the store itself never gives: the file says what it answers instead.
      [ -f "$T/plan-shape" ] && { cat "$T/plan-shape"; exit 0; }
      out='{"task":"vitest","files":'"\${#files[@]}"',"hits":0,"missFiles":['; first=1
      for f in "\${files[@]}"; do
        if grep -qxF "\$f" "$T/cached" 2>/dev/null; then continue; fi
        [ "\$first" = 1 ] || out="\$out,"
        out="\$out\"\$f\""; first=0
      done
      echo ' Test Files  1 total'
      echo "\$out]}"
      exit 0
    fi
    exec pnpm exec vitest run --project unit --maxWorkers=1 "\${files[0]}" ;;
esac
exec "$REAL_NODE" "\$@"
EOS
printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$@" >>"%s/mail"\n' "$T" >"$T/bin/notre"
chmod +x "$T/bin/"*
hosts=()
for h in one two; do
  L=$T/$h; mkdir -p "$L/state" "$L/lock"; git clone -q "$T/origin.git" "$L/clone"
  node "$Q/setup-lander.ts" --config "$L/lander.conf" --clone "$L/clone" --wt "$L/wt" --main-wt "$L/main-wt" --gates "$L/gates" \
    --gate-logs "$L/logs" --test-map "$L/map" --known-reds "$L/state/known-reds.txt" --flakes "$L/state/flakes.txt" \
    --gates-file "$L/state/gates.jsonl" --shard-hosts "$L/hosts.tsv" --path "$T/bin" >/dev/null
  echo "SHARD_LAND_LOCK=$L/lock" >>"$L/lander.conf"
  mkdir -p "$L/map"; echo '{"projects":{"unit":{"files":{"x/near.test.ts":{"duration":4000},"x/cached.test.ts":{"duration":4000},"x/other.test.ts":{"duration":5000}}}}}' >"$L/map/results.json"
  hosts+=(--host "$h,ssh=$h,config=$L/lander.conf")
done
node "$Q/setup-lander.ts" --queue --config "$T/landq.conf" --fleet "$T/fleet" --state "$T/state" --repo "$T/push.git" --checkout "$T/fleet" \
  --main-check "$MC" --main-check-wt "$T/mc-wt" --main-check-out "$T/mc-out" --main-check-leads thread:lead --main-check-notify "$T/notify" \
  --never rest "${hosts[@]}" --host "rest-box,ssh=rest,config=$T/one/lander.conf" --host "down,ssh=down,config=$T/down.conf" >/dev/null
# The host that does not answer keeps its passes in a store of its own, where its cache env says.
printf 'NOTRECODE_CACHE_DIR=%s\n' "$T/down-store" >"$T/down.env"
{ cat "$T/two/lander.conf"; echo "LANDER_CACHE_ENV=$T/down.env"; } >"$T/down.conf"
D=$T/fleet/main-check/system-deferred
: >"$T/cached"
echo 'main_check_deferred_seconds=1000000' >>"$T/landq.conf"
defer() { # defer <host> <sha> <branch> <kind=name>...: the list land-git.sh leaves on its lander
  local f=$T/$1/state/system-deferred/$2 e p; mkdir -p "${f%/*}"; printf 'branch\t%s\n' "$3" >"$f"
  for e in "${@:4}"; do p=${e#*=}; case "$p" in */*) ;; *) p="s/$p.system.test.ts" ;; esac; printf '%s\t%s\n' "${e%=*}" "$p" >>"$f"; done
}
go() { local conf=${1:-$T/landq.conf}; : >"$T/runs"; (cd "$T/fleet" && PATH="$T/bin:$PATH" LANDQ_CONFIG="$conf" bash "$MC" --deferred-system >"$T/out" 2>&1); }
gate() { sleep 300 & GATE="$GATE $!"; echo $! >"$T/$1/lock/pid"; }
ungate() { rm -f "$T/one/lock/pid" "$T/two/lock/pid"; }
ran() { [ "$(sort "$T/runs" | tr '\n' ' ')" = "$1" ]; }
until_file() { local i; for i in $(seq 300); do [ -e "$1" ] && return 0; sleep 0.1; done; return 1; }

# 1. Two landings left files out; a third commit never reached main (its gate lost the push).
LOST=$(commit lost)
echo red >"$T/behave/red"; echo flaky >"$T/behave/flaky"
defer one "$ONE" line/a reached=green own=red; defer two "$TWO" line-b own=green cut=flaky; defer one "$LOST" line-c own=later
go
check "each green run leaves its time in that lander's book, by the file's own name" 'grep -q "^s/green.system.test.ts	2500$" "$T/fleet/system-durations.tsv" && grep -q "^s/flaky.system.test.ts	2500$" "$T/fleet/system-durations.tsv"'
check "each file runs once, own files first, a failed one twice, all on one lander" 'ran "one flaky one flaky one green one red one red " && [ "$(head -1 "$T/runs")" != "one flaky" ]'
check "the lists left both landers, and nothing waits here" '[ -z "$(ls "$T/one/state/system-deferred" "$T/two/state/system-deferred" | grep -E "^[0-9a-f]{40}$")" ] && [ ! -e "$D/$ONE" ] && [ ! -e "$D/$TWO" ]'
check "no run waits in the host's queue for heavy runs: one that found no slot ended with 75 and was told as red" '[ "$(sort -u "$T/queue")" = off ]'
check "a red is told to the lead, with the landing that left the file out and no other" 'grep -q "^thread:lead$" "$T/mail" && grep -q "s/red.system.test.ts > group > breaks" "$T/mail" && grep -q "${ONE:0:12} line/a: s/red.system.test.ts" "$T/mail" && ! grep -q "line-b" "$T/mail"'
check "the notify log gets its line, a flaky file does not" 'grep -q "MAIN-RED (deferred) s/red.system.test.ts" "$T/notify" && ! grep -q flaky "$T/notify"'
check "a list whose commit is not on main waits and does not run" '[ -s "$D/unlanded/$LOST" ] && ! grep -q later "$T/runs"'
check "a lander that does not answer is named, a resting one is never asked" 'grep -q "WARNING down did not answer" "$T/out" && ! grep -q "rest-box" "$T/out"'
rm -f "$T/mail"; go
check "a second start runs nothing again" 'ran ""'
defer one "$TWO" line-d own=red; go
check "a red already told is not told again" 'ran "one red one red " && [ ! -e "$T/mail" ]'
push; echo green >"$T/behave/red"; defer one "$TWO" line-d own=red; go
check "once the commit reaches main its list runs, and a file that passes is no longer red" 'grep -q "one later" "$T/runs" && [ ! -s "$D/reds.txt" ]'

# 2. A landing always goes first.
gate one; gate two; defer one "$ONE" line-a own=slow reached=other; go
check "every lander gates: nothing runs and the waiting files are named" 'ran "" && grep -q "2 file(s) wait for a lander with no gate: s/slow.system.test.ts, s/other.system.test.ts" "$T/out" && [ -s "$D/$ONE" ]'
ungate; echo hold >"$T/behave/slow"; rm -f "$T/held"
go & run=$!
until_file "$T/held"; HELD=$(cat "$T/held")
(cd "$T/fleet" && PATH="$T/bin:$PATH" LANDQ_CONFIG="$T/landq.conf" bash "$MC" --deferred-system >"$T/out-second" 2>&1)
others=$T/.cache/notrecode/test-remote/detached/other-workers
check "a left-over run counts as one worker of its host while it runs" '[ "$(cat "$others/"* 2>/dev/null)" = 1 ]'
check "a second start beside a live run leaves its turn to that one" 'grep -q "another run holds" "$T/out-second"'
t0=$SECONDS; gate one; rm -f "$T/held"; echo green >"$T/behave/slow"; wait "$run"
check "a gate that starts stops the running file within seconds, its children too" '[ $((SECONDS - t0)) -lt 25 ] && ! kill -0 "$HELD" 2>/dev/null'
check "the rest then runs on the free lander, the interrupted file last" '[ "$(tr "\n" " " <"$T/runs")" = "one slow two other two slow " ] && [ ! -e "$D/$ONE" ]'
check "and no longer once it has ended" '[ -d "$others" ] && [ -z "$(ls "$others")" ]'
ungate

# 3. Failures keep the list.
mkdir -p "$D/.lock"; echo 99999999 >"$D/.lock/pid"; : >"$T/no-install"; defer two "$TWO" line-e own=other; go
check "a lock whose holder is gone is cleared; an install that fails keeps the list and says why" 'ran "" && grep -q "WARNING the run on one did not finish (pnpm install failed" "$T/out" && [ -s "$D/$TWO" ] && [ ! -e "$D/.lock" ]'
rm -f "$T/no-install"; go
check "it then pauses instead of failing every minute" 'ran "" && grep -q "paused after a run that failed on its host" "$T/out"'
MAIN_CHECK_IGNORE_PAUSE=1 go
check "the next try runs what waited" 'ran "one other " && [ ! -e "$D/$TWO" ]'
git -C "$T/src" rm -q s/other.system.test.ts; commit removed >/dev/null; push; defer one "$ONE" line-f own=other; go
check "a file main no longer has is dropped by name" 'ran "" && grep -q "no longer on main, dropped: s/other.system.test.ts" "$T/out" && [ ! -e "$D/$ONE" ]'

# 4. A file the system project does not collect is never a red (2026-12-23, 5d27939c: two were told as new reds).
file() { echo "s/$1.system.test.ts"; }
A=verification/acceptance/test
rm -f "$T/mail"; : >"$T/notify"; printf '%s\n' "$(file shaky)" "$(file nowhere)" "$(file red) > group > breaks" >"$D/reds.txt"
defer two "$TWO" line-g own=shaky own=nowhere; printf 'own\t%s/proof.system.test.ts\n' "$A" >>"$T/two/state/system-deferred/$TWO"; go
check "a quarantined file never starts, an acceptance file runs with its own project, one no project has starts once" 'ran "one nowhere one proof "'
check "each is named as not run in one line, with its file, and the green one is not" 'grep -q "not run, no red: s/shaky.system.test.ts (quarantined), s/nowhere.system.test.ts (the system project has no such file)$" "$T/out" && grep -q "1 ran, 0 red (0 new), 0 flaky, 2 not run, 0 waiting" "$T/out"'
check "none is told, their false reds go and another file's red stays" '[ ! -e "$T/mail" ] && [ ! -s "$T/notify" ] && [ "$(cat "$D/reds.txt")" = "s/red.system.test.ts > group > breaks" ]'
check "their list is done" '[ ! -e "$D/$TWO" ]'
echo quotes >"$T/behave/quoting"; defer two "$TWO" line-g own=quoting; go
check "a red test that prints vitest's words is still a red" 'ran "one quoting one quoting " && grep -q "^s/quoting.system.test.ts" "$T/mail"'
echo hold >"$T/behave/long"
(cd "$T/src" && PATH="$T/bin:$PATH" LANDER_CONFIG="$T/two/lander.conf" bash tooling/land-queue/deferred-system.sh --out "$T/direct" --owner $$ --lock "$T/two/lock" --seconds 2 "$A/long.system.test.ts" >"$T/out" 2>&1)
check "an acceptance file over the run's time is named as not run" 'grep -q "not-run.*$A/long.system.test.ts.*an acceptance file over 2s" "$T/out" && ! grep -q "DEFERRED.red" "$T/out"'

# 5. A landing's list runs near unit files before older reached system files; a cached file is not repeated.
printf 's/old.system.test.ts\t5000\n' >>"$T/fleet/system-durations.tsv"
echo x/cached.test.ts >>"$T/cached"
defer one "$TWO" line-near reached=s/old.system.test.ts near=x/near.test.ts near=x/cached.test.ts
go
check "a landing's list runs near unit files before older reached system files" '[ "$(cut -d" " -f2 "$T/runs" | paste -sd" " -)" = "near old" ]'
check "a file already passed on the same content is served, not run, and leaves the list" '! grep -q " x/cached$" "$T/runs" && grep -q -- "--plan" "$T/cache-calls" && grep -q "cached from a stored pass" "$T/out" && [ ! -e "$D/$TWO" ]'

# 6. A gate that starts in the middle of a part loses no file and marks none passed.
defer two "$TWO" line-y own=yield
rm -f "$T/mail" "$T/held"; echo hold >"$T/behave/yield"
go & run=$!
until_file "$T/held"; HELD=$(cat "$T/held")
gate one; gate two; wait "$run"
check "a gate starting mid-part yields without losing the file or counting it passed" 'grep -q "stopped.*gate.*yield" "$T/out" && grep -q "yield.system.test.ts" "$D/$TWO" && ! grep -q "done.*yield" "$T/out" && [ ! -e "$T/mail" ] && ! grep -q "^s/yield" "$T/fleet/system-durations.tsv"'
ungate; rm -f "$T/held"; echo green >"$T/behave/yield"; go
check "after the gate the unfinished file runs and leaves the list" 'grep -q "yield" "$T/runs" && [ ! -e "$D/$TWO" ]'

# 7. Over the daily limit a file stays named as not run and keeps its list. The limit counts the seconds the files really
# ran: the near file (price 4) takes about nothing, so the day has its 4 s back, and the files priced 5 never fit. One
# start ends with a second pass, which finds nothing that fits and books the rest of the day, so the next start names the
# leftovers once and asks no lander.
rm -f "$D/recorded-seconds" "$D/named-day"; sed 's/^main_check_deferred_seconds=.*/main_check_deferred_seconds=4/' "$T/landq.conf" >"$T/landq-low.conf"
defer one "$TWO" line-limit near=x/near.test.ts near=x/other.test.ts reached=s/old.system.test.ts
go "$T/landq-low.conf"
check "over the daily limit a file stays named as not run and keeps its list" 'ran "one near " && grep -q "2 file(s) over today.s limit" "$T/out" && grep -q "not run: x/other.test.ts, s/old.system.test.ts" "$T/out" && grep -q "x/other.test.ts" "$D/$TWO" && grep -q "s/old.system.test.ts" "$D/$TWO"'
check "a pass that fits nothing books the rest of the day as used up" '[ "$(awk "{print \$2}" "$D/recorded-seconds")" = 4 ]'
go "$T/landq-low.conf"
check "the limit reached: what waits is named once, as not run, and is marked to go first tomorrow" 'ran "" && grep -q "limit 4s for .* used up; 2 file(s) left, nobody runs them today, they go first tomorrow: x/other.test.ts, s/old.system.test.ts" "$T/out" && [ "$(awk "NF > 3 { print \$4 }" "$D/$TWO" | sort -u)" = "$(date +%F)" ]'
: >"$T/ssh-calls"
go "$T/landq-low.conf"
check "a later start that day asks no lander and names no file a second time" '[ ! -s "$T/ssh-calls" ] && grep -q "named earlier today" "$T/out" && ! grep -q "go first tomorrow" "$T/out"'
printf '2026-12-26 999999\n' >"$D/recorded-seconds"
defer two "$TWO" line-next own=green
go
check "the next day its files run again" 'ran "one green " && [ ! -e "$D/$TWO" ]'

# 8. The store's command, CACHE, comes from land-git.sh: give-way.sh sources it in give_way_from, before this script reads
# it. The check pins that dependency: the caller exports no CACHE, the part still runs each unit file and reaches its end.
(cd "$T/src" && env -u CACHE PATH="$T/bin:$PATH" LANDER_CONFIG="$T/two/lander.conf" bash tooling/land-queue/deferred-system.sh \
  --out "$T/no-cache" --owner $$ --lock "$T/two/lock" --seconds 60 x/near.test.ts >"$T/out" 2>&1)
check "a unit file runs where no CACHE is exported, and the part reaches its end line" 'grep -qF "$(printf "DEFERRED\tdone\tx/near.test.ts")" "$T/out" && [ "$(tail -1 "$T/out")" = "$(printf "DEFERRED\tend")" ]'

# 9. An answer of the store that does not say which files it missed, or that looked at fewer files than it was asked
# about, caches nothing: a file it never looked at would otherwise count as already passed and leave the list.
defer two "$TWO" line-shape near=x/near.test.ts near=x/cached.test.ts
printf '{"task":"vitest","hits":2}\n' >"$T/plan-shape"; go
check "an answer without a misses list caches nothing and both unit files run" 'ran "one cached one near " && [ ! -e "$D/$TWO" ]'
defer two "$TWO" line-shape near=x/near.test.ts near=x/cached.test.ts
printf '{"task":"vitest","files":1,"missFiles":[]}\n' >"$T/plan-shape"; go
check "an answer about fewer files than it was asked caches nothing either" 'ran "one cached one near " && [ ! -e "$D/$TWO" ]'
rm -f "$T/plan-shape"

# 10. A lander is left out of the run after the push by name, and where gates run does not change.
sed 's/^main_check_deferred_seconds=.*/main_check_deferred_seconds=1000000/' "$T/landq.conf" >"$T/landq-never.conf"
printf 'main_check_deferred_never=one\n' >>"$T/landq-never.conf"
defer two "$TWO" line-never own=green
go "$T/landq-never.conf"
check "the named lander is free and gets nothing, and the other free one gets the files" 'ran "two green " && [ ! -e "$D/$TWO" ]'
defer two "$TWO" line-never own=green; gate two
go "$T/landq-never.conf"
check "with only the named lander free the files wait, and are named" 'ran "" && grep -q "1 file(s) wait for a lander with no gate: s/green.system.test.ts" "$T/out" && [ -s "$D/$TWO" ]'
ungate; go "$T/landq-never.conf"
check "and run once a lander that is not named is free" 'ran "two green " && [ ! -e "$D/$TWO" ]'

# 11. A file a day's limit left over goes first the next day, before a newer file of any kind; a list file without the
# mark still reads.
: >"$T/src/s/leftover.system.test.ts"; : >"$T/src/s/fresh.system.test.ts"; : >"$T/src/s/plain.system.test.ts"
commit marked >/dev/null; push
printf 'reached\ts/leftover.system.test.ts\t0\t2026-12-27\nown\ts/fresh.system.test.ts\t0\n' >"$T/two/state/system-deferred/$ONE"
go
check "a file a day's limit left over runs before a newer own file" '[ "$(head -1 "$T/runs")" = "one leftover" ] && [ "$(sort "$T/runs" | cut -d" " -f2 | paste -sd" " -)" = "fresh leftover" ]'
printf 'own\ts/plain.system.test.ts\t0\n' >"$T/two/state/system-deferred/$TWO"
go
check "a list file without the mark still reads, and its file runs" 'ran "one plain " && [ ! -e "$D/$TWO" ]'

# 12. Every configured lander excluded by a setting: the files wait for a machine nobody allows, not for a free gate,
# and the run names each lander with the setting that excludes it, once a day.
sed 's/^never=.*/never=one rest/' "$T/landq.conf" >"$T/landq-none.conf"
printf 'main_check_deferred_never=two down\n' >>"$T/landq-none.conf"
rm -f "$D/named-day" "$D/recorded-seconds"; printf 'branch\tline-none\nown\ts/green.system.test.ts\t0\n' >"$D/$TWO"; : >"$T/ssh-calls"
go "$T/landq-none.conf"
check "when every configured lander is excluded, the run names each one and its setting, the files, and what to change" 'ran "" && [ ! -s "$T/ssh-calls" ] && grep -q "no machine may run the after-push files: one (never=), two (main_check_deferred_never=), rest-box (never=), down (main_check_deferred_never=); 1 file(s) wait: s/green.system.test.ts. Change one of those settings (never=, main_check_deferred_never=, spare=) in the queue config to let a lander run them" "$T/out" && [ -s "$D/$TWO" ]'
go "$T/landq-none.conf"
check "the same day it is named briefly instead of in full" 'ran "" && grep -q "no machine may run the after-push files; 1 file(s) still wait, named earlier today" "$T/out" && ! grep -q "Change one of those settings" "$T/out" && [ -s "$D/$TWO" ]'
rm -f "$D/$TWO"; go "$T/landq-none.conf"
check "with no waiting file it says nothing about machines" 'ran "" && ! grep -q "no machine may run" "$T/out"'

# 13. A landing that capped its list leaves skipped rows: main-check writes their names to a file per sha, says how many
# were not run and where they are, never runs them, and a list with only skipped rows left is finished.
: >"$T/src/s/green2.system.test.ts"; : >"$T/src/x/cut1.test.ts"; : >"$T/src/x/cut2.test.ts"
CUT=$(commit cut-list); push
defer one "$CUT" line-cut own=s/green2.system.test.ts
printf 'skipped\tx/cut1.test.ts\nskipped\tx/cut2.test.ts\n' >>"$T/one/state/system-deferred/$CUT"
: >"$T/runs"; go
check "the cut names are written to a file per sha and the log line says how many and where" 'ran "one green2 " && grep -q "${CUT:0:12}: 2 file(s) were not run" "$T/out" && grep -q "$D/not-run/$CUT.txt" "$T/out" && [ "$(cat "$D/not-run/$CUT.txt")" = "$(printf "x/cut1.test.ts\nx/cut2.test.ts")" ] && [ ! -e "$D/$CUT" ]'
CUT2=$(commit only-cut); push
defer one "$CUT2" line-cut2
printf 'skipped\tx/cut1.test.ts\n' >>"$T/one/state/system-deferred/$CUT2"
: >"$T/runs"; go
check "a skipped file never runs and a list with only skipped rows counts as finished" 'ran "" && grep -q "${CUT2:0:12}: 1 file(s) were not run" "$T/out" && [ ! -e "$D/$CUT2" ] && [ "$(cat "$D/not-run/$CUT2.txt")" = x/cut1.test.ts ]'

# 14. What the run saw goes to the gates: the modules and reads of its unit files into the test map, and which files
# passed or are red into main's known reds; the queue's mirror first, then the first lander.
map() { "$REAL_NODE" -e '
  const [dir, file] = process.argv.slice(1)
  const json = name => JSON.parse(require("node:fs").readFileSync(`${dir}/${name}.json`, "utf8"))
  const unit = json("dependencies").projects.unit
  const row = unit.files[file]
  console.log(row === undefined ? "none" : [...row.deps.map(at => unit.modules[at]), ...(json("reads").files[file]?.read ?? [])].sort().join(" "))' "$1" "$2"; }
MIRROR=$T/state/test-map KR=$T/state/known-reds.txt
rm -rf "$T/state/test-map" "$KR" "$T/fleet/known-reds.txt" "$D/recorded-seconds"
echo '{"projects":{"unit":{"modules":["src/old.ts"],"files":{"x/near.test.ts":{"at":1,"deps":[0]},"x/other.test.ts":{"at":1,"deps":[0]}}}}}' >"$T/one/map/dependencies.json"
echo '{"version":1,"files":{}}' >"$T/one/map/reads.json"
printf 'main %s 2026-12-01 00:00:00\nred x/near.test.ts > now > green\nred x/other.test.ts > still > red\n' "$ONE" >"$T/one/state/known-reds.txt"
TIP=$(git -C "$T/src" rev-parse HEAD)
defer two "$TWO" line-map near=x/near.test.ts near=x/cut1.test.ts; go
check "a file the map knows keeps what it needed and gains what it needs now" 'ran "one cut1 one near " && [ "$(map "$MIRROR" x/near.test.ts)" = "data/near.json src/near.ts src/old.ts" ]'
check "a file the map lacked gets its row, and one that did not run keeps its own" '[ "$(map "$MIRROR" x/cut1.test.ts)" = "data/cut1.json src/cut1.ts" ] && [ "$(map "$MIRROR" x/other.test.ts)" = src/old.ts ]'
check "the first lander has the same map, and nothing waits any more" 'diff -r "$MIRROR" "$T/one/map" && [ -z "$(ls -A "$D/records")" ]'
check "the known reds are of the commit that ran: a file that passed is checked and loses its red, one that did not run keeps it" '[ "$(cut -d" " -f1,2 "$KR" | head -1)" = "main $TIP" ] && grep -qx "checked x/near.test.ts" "$KR" && ! grep -q "now > green" "$KR" && grep -qx "red x/other.test.ts > still > red" "$KR"'
check "the lander and the consumer read the same known reds" 'cmp -s "$KR" "$T/one/state/known-reds.txt" && cmp -s "$KR" "$T/fleet/known-reds.txt"'
rm "$T/fleet/known-reds.txt"; mkdir "$T/fleet/known-reds.txt"; defer two "$TWO" line-map near=x/near.test.ts; go
check "a fold that cannot finish is named and costs the run nothing: its file is done and its record waits" 'ran "one near " && grep -q "WARNING the run records did not enter the test map" "$T/out" && grep -q "1 ran" "$T/out" && [ "$(ls "$D/records" | wc -l | tr -d " ")" = 1 ]'
rmdir "$T/fleet/known-reds.txt"; go
check "the next start folds it" '[ -z "$(ls -A "$D/records")" ] && cmp -s "$KR" "$T/fleet/known-reds.txt"'

# 15. A gate that ends copies its lander's map over the mirror, so a record waits for the gates. A landing that wrote the
# known reds meanwhile keeps its commit.
gate two; echo red >"$T/behave/cut1"; echo red >"$T/behave/red"; rm -f "$T/mail"
defer one "$TWO" line-wait near=x/cut1.test.ts near=x/other.test.ts own=red; cp "$KR" "$T/kr-before"; go
check "while a gate runs elsewhere the files run and their record waits, by name of the lander" 'ran "one cut1 one cut1 one other one red one red " && grep -q "1 run record(s) wait to enter the test map: a landing gate runs on two" "$T/out" && cmp -s "$KR" "$T/kr-before" && [ "$(map "$MIRROR" x/other.test.ts)" = src/old.ts ]'
LATER=$(commit later-landing); push; git -C "$T/push.git" fetch -q origin refs/heads/main
sed "s/^main .*/main $LATER 2026-12-31 00:00:00/" "$T/kr-before" >"$KR"; mkdir -p "$D/records/.half"
ungate; go
check "the next start folds it, with nothing to run" 'ran "" && [ "$(map "$MIRROR" x/other.test.ts)" = "data/other.json src/old.ts src/other.ts" ] && diff -r "$MIRROR" "$T/one/map"'
check "a half copy of a run that was stopped is thrown away" '[ -z "$(ls -A "$D/records")" ]'
check "a later landing's known reds keep their commit and only lose the reds that passed" '[ "$(head -1 "$KR")" = "main $LATER 2026-12-31 00:00:00" ] && ! grep -q "still > red" "$KR" && ! grep -q "cut1.test.ts > group" "$KR"'

# 16. A unit red ends the stored pass of its file on every host line (pass-voids.ts). `down` does not answer until
# $T/down-answers exists: what it does not read back stays owed.
OWED=$T/fleet/main-check/voids.pending STORE=$T/.cache/notrecode/task-cache
void_of() { grep -rl "\"task\":\"vitest-void $2\"" "$1" 2>/dev/null | wc -l | tr -d ' '; }
told() { echo "$(grep -c "VOID-PENDING down" "$T/notify") $(grep -c "VOID-DONE down" "$T/notify")"; }
check "a unit red voids its file on a host that answers, in the store its gates read; a red system file and a green one do not" '[ "$(void_of "$STORE" x/cut1.test.ts)" = 1 ] && [ "$(void_of "$STORE" s/red.system.test.ts)" = 0 ] && [ "$(void_of "$STORE" x/other.test.ts)" = 0 ]'
check "the host that did not answer owes it, once in the notify log" '[ "$(cut -f2,3 "$OWED")" = "$(printf "down\tx/cut1.test.ts")" ] && [ "$(told)" = "1 0" ]'
echo red >"$T/behave/near"; echo flaky >"$T/behave/other"
defer one "$TWO" line-void near=x/near.test.ts near=x/other.test.ts; go
check "a second red adds to what is owed, not to the notify log; a flaky file voids nothing" 'grep -q "WARNING main-check: void NOT written on down.*x/cut1.test.ts x/near.test.ts" "$T/out" && [ "$(grep -c . "$OWED")" = 2 ] && [ "$(told)" = "1 0" ] && [ "$(void_of "$STORE" x/other.test.ts)" = 0 ]'
: >"$T/down-answers"; go
check "a later start with nothing to run pays what is owed and says the host is done" 'ran "" && [ "$(void_of "$T/down-store" x/cut1.test.ts)" = 1 ] && [ "$(void_of "$T/down-store" x/near.test.ts)" = 1 ] && [ ! -s "$OWED" ] && [ "$(told)" = "1 1" ]'
rm -rf "$T/down-store"; : >"$T/down-store"; defer one "$TWO" line-void near=x/near.test.ts; go
check "a host that answers but cannot store the void owes it too" '[ "$(cut -f2,3 "$OWED")" = "$(printf "down\tx/near.test.ts")" ] && [ "$(told)" = "2 1" ]'
rm -f "$T/down-store"
"$REAL_NODE" -e 'console.log([Date.now() - (72 * 60 + 6) * 60_000, "down", "x/near.test.ts"].join("\t"))' >"$T/old"; cp "$T/old" "$OWED"; go
check "an owed void older than any pass still served is dropped unwritten, and said so" 'grep -q "void no longer needed on down.*x/near.test.ts" "$T/out" && [ "$(void_of "$T/down-store" x/near.test.ts)" = 0 ] && [ ! -s "$OWED" ] && [ "$(told)" = "2 2" ]'
rm -rf "$STORE"; : >"$T/kill-run"; defer one "$TWO" line-void near=x/near.test.ts; go
check "a run killed before it reads the answer leaves the whole list owed" '[ "$(cut -f2 "$OWED" | sort | paste -sd" " -)" = "down one rest-box two" ] && [ -d "$D/.lock" ]'
rm -f "$T/kill-run"; go
check "the next start clears its lock and pays" '[ ! -s "$OWED" ] && [ ! -e "$D/.lock" ] && [ "$(void_of "$STORE" x/near.test.ts)" = 1 ] && [ "$(void_of "$T/down-store" x/near.test.ts)" = 1 ]'

# 17. The day's limit charges the seconds a file really ran, not its recorded price: the price only decides whether a file
# may start. behave/<name> says `nap <s>` or `nap-red <s>` where the fake vitest must take real time, so a file can run
# longer or shorter than its price. These cases call deferred-system.sh itself, with the prices they wrote into the book.
: >"$T/src/s/charge-a.system.test.ts"; : >"$T/src/s/charge-b.system.test.ts"
: >"$T/src/s/charge-long.system.test.ts"; : >"$T/src/s/charge-next.system.test.ts"
: >"$T/src/s/charge-red.system.test.ts"; : >"$T/src/s/holder.system.test.ts"
commit charge-files >/dev/null; push
rm -f "$T/behave/charge-a" "$T/behave/charge-b" "$T/behave/charge-long" "$T/behave/charge-next" "$T/behave/charge-red" "$T/behave/holder"
book() { printf '%s\t%s\n' "$1" "$2" >>"$T/fleet/system-durations.tsv"; } # book <file> <milliseconds>
direct() { # direct <out folder> <run seconds> <recorded seconds> <files>...: one run of deferred-system.sh in the test checkout
  local o=$1 secs=$2 rec=$3; shift 3
  (cd "$T/src" && PATH="$T/bin:$PATH" LANDER_CONFIG="$T/two/lander.conf" bash tooling/land-queue/deferred-system.sh \
    --out "$T/$o" --owner $$ --lock "$T/two/lock" --seconds "$secs" --recorded-seconds "$rec" "$@" >"$T/out" 2>&1)
}
spent_of() { awk -F'\t' -v f="$1" '$2 == "spent" && $3 == f { print $4 }' "$T/out"; }
spent_lines() { awk -F'\t' -v f="$1" '$2 == "spent" && $3 == f' "$T/out" | wc -l | tr -d ' '; }
price_seen() { awk -F'\t' -v f="$1" '$1 == f { print $2; exit }' "$T/$2/prices.tsv"; }
over_names() { awk -F'\t' '$2 == "over-limit" { print $3 }' "$T/out" | paste -sd, -; }

# a) Each price fits alone, the two together do not (4 + 5 over 8). The first really takes about nothing, so the second
# still fits what the day has left.
book s/charge-a.system.test.ts 4000; book s/charge-b.system.test.ts 5000
: >"$T/runs"
direct d-short 60 8 s/charge-a.system.test.ts s/charge-b.system.test.ts
check "both files start where the first really took less than its 4s price" '[ "$(price_seen s/charge-a.system.test.ts d-short)" = 4 ] && [ "$(price_seen s/charge-b.system.test.ts d-short)" = 5 ] && [ "$(cut -d" " -f2 "$T/runs" | paste -sd" " -)" = "charge-a charge-b" ]'
check "the first is charged the seconds it ran, below its 4s price" '[ "$(spent_of s/charge-a.system.test.ts)" -lt 4 ]'

# b) A file priced 1 s that really takes 2, with 1 s left: the rest is clamped at 0, so the next file's price never fits
# and the day does not become unlimited.
book s/charge-long.system.test.ts 1000; book s/charge-next.system.test.ts 1000
echo "nap 2" >"$T/behave/charge-long"; : >"$T/runs"
direct d-long 60 1 s/charge-long.system.test.ts s/charge-next.system.test.ts
check "a file that runs longer than its price is charged what it took" '[ "$(price_seen s/charge-long.system.test.ts d-long)" = 1 ] && [ "$(spent_of s/charge-long.system.test.ts)" -ge 2 ]'
check "the day never becomes unlimited: the next file is over the limit and does not run" '[ "$(over_names)" = "s/charge-next.system.test.ts" ] && ! grep -q charge-next "$T/runs"'

# c) A red file runs twice: its second try is charged too, and one spent line covers both runs.
book s/charge-red.system.test.ts 1000
echo "nap-red 2" >"$T/behave/charge-red"; : >"$T/runs"
direct d-red 60 60 s/charge-red.system.test.ts
check "a red file's second try is charged, in one spent line of at least the two runs it took" '[ "$(spent_lines s/charge-red.system.test.ts)" = 1 ] && [ "$(grep -c charge-red "$T/runs")" = 2 ] && [ "$(spent_of s/charge-red.system.test.ts)" -ge 4 ]'

# e) A file served from a stored pass costs nothing: no spent line, and its price is not charged.
direct d-cached 60 4 x/cached.test.ts
check "a file served from a stored pass prints no spent line" 'grep -qF "$(printf "DEFERRED\tcached\tx/cached.test.ts")" "$T/out" && [ "$(spent_lines x/cached.test.ts)" = 0 ]'

# d) A landing stops the file: the spent line comes before the stopped one, and it is the seconds the file ran, not the
# 5000 s it is priced at.
book s/holder.system.test.ts 5000000
echo hold >"$T/behave/holder"; rm -f "$T/held"
direct d-held 60 100000 s/holder.system.test.ts & rund=$!
until_file "$T/held"; sleep 2; gate two; wait "$rund"
check "a file a landing stopped is charged the seconds it ran, before the stopped line" '[ "$(price_seen s/holder.system.test.ts d-held)" = 5000 ] && grep -qF "$(printf "DEFERRED\tstopped\tgate\ts/holder.system.test.ts")" "$T/out" && [ "$(spent_of s/holder.system.test.ts)" -ge 1 ] && [ "$(spent_of s/holder.system.test.ts)" -lt 500 ] && [ "$(grep -n "DEFERRED.spent.s/holder.system.test.ts" "$T/out" | cut -d: -f1)" -lt "$(grep -n "DEFERRED.stopped" "$T/out" | cut -d: -f1)" ]'
ungate; rm -f "$T/held"; [ -n "$GATE" ] && kill $GATE 2>/dev/null; GATE=""
# The same end to end: the day holds the seconds the stopped run really took, and nothing of its price.
defer one "$TWO" line-charge own=holder
rm -f "$D/recorded-seconds" "$D/named-day" "$T/held"
go & run=$!
until_file "$T/held"; sleep 2; gate one; gate two; wait "$run"
check "end to end the day is charged the seconds the stopped file ran, not its price" '[ "$(cut -d" " -f2 "$D/recorded-seconds")" -ge 1 ] && [ "$(cut -d" " -f2 "$D/recorded-seconds")" -lt 500 ]'
ungate; rm -f "$T/held" "$D/recorded-seconds" "$D/named-day" "$D/$TWO"; echo green >"$T/behave/holder"
[ -n "$GATE" ] && kill $GATE 2>/dev/null; GATE=""

echo "pass=$pass fail=$fail"
[ "$fail" = 0 ]
