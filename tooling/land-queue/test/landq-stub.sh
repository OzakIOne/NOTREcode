#!/usr/bin/env bash
# landq-stub.sh: landq.sh against a fake fleet (no network): queue states, requeue caps, cancel, stale lock, import,
# lander failover (a dead host, a host that cannot push, wsl-box which never lands), and the queue-host push of a verified
# commit (token, stale holder refused, main moved under the batch).
set -u
LQ=$(cd "$(dirname "$0")/.." && pwd)/landq.sh
export T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
export NOTRECODE_FLEET_DIR=$T LANDQ_DIR=$T/q LANDQ_NO_START=1 LANDQ_LANDER=fake LANDQ_POLL=1 PATH=$T/bin:$PATH
# The hosts listed by variable share one lander config and command; landq.conf host lines name their own (see the end).
export LANDQ_CONFIG=$T/none.conf LANDQ_LANDER_CONFIG=/srv/lander.conf LANDQ_LAND_CMD="bash /srv/bin/land-git.sh"
printf 'fleet=%s\nnever=wsl-box\n' "$T" >"$T/none.conf"
mkdir -p "$T/bin" "$T/slow" "$T/always-slow" "$T/verdicts"; : >"$T/main-check.sh"
# The fake lander answers per branch from $T/verdicts/<branch> (a verdict kind), and logs each batch it got.
cat >"$T/bin/ssh" <<EOF
#!/usr/bin/env bash
host=""; for a in "\$@"; do case \$a in -*|*=*) ;; *) host=\$a; break ;; esac; done
cmd="\${*: -1}"
dead() { [ -f "$T/deadhosts" ] && grep -qx "\$host" "$T/deadhosts"; }
case "\$cmd" in
  true) dead && exit 255; exit 0 ;;
  *"timeout "*) exit 127 ;;
  *"push --dry-run"*) dead && exit 255; [ -f "$T/cannot-push-\$host" ] && exit 1; exit 0 ;;
  *"git show origin/main:"*) echo "\$host" >>"$T/probe-count"; dead && exit 255
    [ -f "$T/no-config-\$host" ] && { echo missing-config; exit 1; }
    [ -f "$T/no-scripts-\$host" ] && { echo "missing-scripts: tooling/land-shard/shard-unit.sh"; exit 1; }; [ -f "$T/cannot-fetch-\$host" ] && exit 1
    echo "\$cmd" | grep -o "c=[^;]*" | head -1 >>"$T/probe-configs-\$host"
    for k in CLONE WT GATES GATE_LOGS TEST_MAP KNOWN_REDS FLAKES GATES_FILE SHARD_HOSTS; do echo "@env LANDER_\$k=/srv/\$host/\$k"; done; exit 0 ;;
  *"fetch --dry-run"*) dead && exit 255; [ -f "$T/cannot-fetch-\$host" ] && exit 1; exit 0 ;;
  "kill -0 "*) [ "\$host" = gonehost ] && exit 255; exit 0 ;;
  *select.note*) [ -e "$T/note_full" ] ;;
  *land-git.lock/pid*) echo kill >>"$T/kills"; exit 0 ;;
  *"mkdir -p"*) exit 0 ;;
  *"cat >> "*GATES_FILE*) echo "\$host \$cmd" >>"$T/gates-target"; cat >>"$T/gates-appended"; exit 0 ;;
  # Per asked branch: how many files its diff changes (\$T/changed-<b>, default 1) and whether one trips the toolchain rule.
  *"git diff"*) for b in \$(echo "\$cmd" | sed -n 's/.*for b in \([^;]*\); do.*/\1/p'); do
      t=0; grep -qx "\$b" "$T/full" 2>/dev/null && t=1; echo "\$b \$(cat "$T/changed-\$b" 2>/dev/null || echo 1) \$t"; done; exit 0 ;;
  *land-git.sh*)
    [ -f "$T/silent-\$host" ] && exit 255
    tok=\$(echo "\$cmd" | sed -n 's/^LANDQ_TOKEN=\([^ ]*\) .*/\1/p')
    echo "\$host \$(echo "\$cmd" | sed -n 's/^LANDQ_TOKEN=[^ ]* \(LANDER_CONFIG=[^ ]*\) .*/\1/p')" >>"$T/run-configs"
    line=\$(echo "\$cmd" | sed "s|^\([A-Z_]*=[^ ]* \)*[^ ]* [^ ]*land-git.sh ||; s| *\\\$||")
    echo "\$line" >>"$T/batches"; echo "\$host \$line" >>"$T/batch-hosts"; echo "\$cmd" >>"$T/run-cmds"
    for b in \$line; do
      [ -f "$T/lease-\$b" ] && cp "$T/q/push.lock" "$T/lease-copy"
      if [ -f "$T/slow/\$b" ]; then n=\$(cat "$T/slow/\$b"); rm -f "$T/slow/\$b"; sleep "\$n"; fi
      [ -f "$T/always-slow/\$b" ] && sleep "\$(cat "$T/always-slow/\$b")"
      # A gate (or a bisect's several gates) that outlives the push lock's lease: its end time is in the past.
      [ -f "$T/age-lease-\$b" ] && awk 'BEGIN { FS = OFS = "\t" } { \$5 = 1; print }' "$T/q/push.lock" >"$T/q/push.lock.aged" && mv "$T/q/push.lock.aged" "$T/q/push.lock"
      if [ -f "$T/ready-\$b" ] || [ -f "$T/wrong-token-\$b" ]; then
        t=\$tok; [ -f "$T/wrong-token-\$b" ] && t=stale-token
        echo "LANDED \$t deadbeefcafe"; echo 'GATE_RECORD {"verdict":"READY"}'
        k=\$(cat "$T/verdicts/\$b" 2>/dev/null || echo PUSHED)
        if [ "\$k" = PUSHED ]; then echo "VERDICT agent-imp-\$b READY (git batch of 1) deadbeefcafe gate 1m00s (install 0 tests 1s)"
        else echo "VERDICT agent-imp-\$b \$k detail-\$b"; fi
      else
        k=\$(cat "$T/verdicts/\$b" 2>/dev/null || echo PUSHED); echo "VERDICT agent-imp-\$b \$k detail-\$b"
      fi
    done ;;
esac
EOF
printf '#!/bin/sh\necho "$*" >>"$T/scp-log"\nexit 0\n' >"$T/bin/scp"
printf '#!/bin/sh\nexit 0\n' >"$T/bin/rsync"
# The queue host's own push repo: a stub git answers init/fetch/merge-base/push/rev-parse without a network.
cat >"$T/bin/git" <<EOF
#!/usr/bin/env bash
case "\$*" in
  *init*) d=""; for a in "\$@"; do case \$a in -*) ;; *) d=\$a ;; esac; done; [ -n "\$d" ] && { mkdir -p "\$d"; : >"\$d/HEAD"; }; exit 0 ;;
  *"get-url origin"*) echo fake@example/notrecode.git; exit 0 ;;
  *"remote add origin"*) exit 0 ;;
  *"fetch"*) exit 0 ;;
  *"merge-base --is-ancestor"*) [ -f "$T/main-moved" ] && exit 1; exit 0 ;;
  *"push -q origin"*) [ -f "$T/push-fails" ] && exit 1; exit 0 ;;
  *"rev-parse"*) echo deadbeefcafe; exit 0 ;;
esac
exit 0
EOF
chmod +x "$T/bin/"*; mkdir -p "$T/verdicts"
pass=0; fail=0; ok() { if eval "$2"; then pass=$((pass+1)); echo "ok   $1"; else fail=$((fail+1)); echo "FAIL $1"; fi; }
st() { bash "$LQ" status --all | awk -v b="$1" '{for(i=1;i<=NF;i++) if($i==b) print $(i+1)}' | tail -1; }

out=$(bash "$LQ" enqueue a b c); again=$(bash "$LQ" enqueue a)
ok "enqueue names a seq per line" '[ "$(echo "$out" | grep -c "^QUEUED [0-9]")" = 3 ]'
ok "enqueue of a queued line keeps its seq" 'echo "$again" | grep -q "^QUEUED 1 a (already queued)"'
echo "l" >"$T/land-remote.txt"; bash "$LQ" cancel c >/dev/null
echo "NOT_PUSHED gate=tests first=x.test.ts > t" >"$T/verdicts/b"; echo HOST_FAILED >"$T/verdicts/l"
bash "$LQ" run >/dev/null 2>&1
ok "pushed, refused with the reason, cancelled" '[ "$(st a)" = pushed ] && [ "$(st b)" = refused ] && [ "$(st c)" = cancelled ] && bash "$LQ" status --all | grep -q "NOT_PUSHED gate=tests"'
ok "land-remote.txt lines are imported" '! [ -s "$T/land-remote.txt" ] && grep -q "	l	" "$LANDQ_DIR/ledger.tsv"'
ok "host failure requeued twice, then refused" '[ "$(st l)" = refused ] && [ "$(grep -c "	l	host-failed" "$LANDQ_DIR/ledger.tsv")" = 2 ] && bash "$LQ" status --all | grep -q "host failed three times"'
ok "one batch of the FIFO prefix, in seq order" '[ "$(head -1 "$T/batches")" = "a b l" ]'
ok "the consumer verdicts reach land-queue.log" 'grep -q "VERDICT agent-imp-a PUSHED" "$T/land-queue.log"'

# A consumer that died mid-landing: its lock is taken over and what it left running goes back to the queue.
bash "$LQ" enqueue d >/dev/null; printf '%s\t%s\td\trunning\tx\n' 5 "$(date '+%F %T')" >>"$LANDQ_DIR/ledger.tsv"
mkdir "$LANDQ_DIR/consumer.lock"; echo "999999 $(hostname -s) $(date +%s) landq run" >"$LANDQ_DIR/consumer.lock/owner"
ok "status says the dead owner is stale" 'bash "$LQ" status | grep -q "stale lock"'
bash "$LQ" run >/dev/null 2>&1
ok "a stale lock is taken over and its running entry lands" '[ "$(st d)" = pushed ] && grep -q "requeued: consumer 999999" "$LANDQ_DIR/ledger.tsv" && ! [ -d "$LANDQ_DIR/consumer.lock" ]'
# A consumer that exited mid-batch released its lock on the way out: the next one takes it with a plain mkdir, and what
# the last one left running still goes back to the queue (2026-12-09: two READY entries sat `running` for half an hour).
bash "$LQ" enqueue o1 >/dev/null; printf '%s\t%s\to1\trunning\tx\n' "$(awk -F'\t' '$3=="o1"{print $1}' "$LANDQ_DIR/ledger.tsv" | tail -1)" "$(date '+%F %T')" >>"$LANDQ_DIR/ledger.tsv"
[ -d "$LANDQ_DIR/consumer.lock" ] && echo "FAIL setup: a lock is held"
bash "$LQ" run >/dev/null 2>&1
ok "an entry left running with no lock is requeued, with the reason, and lands" '[ "$(st o1)" = pushed ] && grep -q "	o1	queued	requeued: left running by a consumer that exited" "$LANDQ_DIR/ledger.tsv"'
# A live consumer: enqueue returns at once, run exits at once.
mkdir "$LANDQ_DIR/consumer.lock"; echo "$$ $(hostname -s) $(date +%s) landq run" >"$LANDQ_DIR/consumer.lock/owner"
t0=$(date +%s); bash "$LQ" enqueue e >/dev/null; r=$(bash "$LQ" run)
ok "enqueue and a second consumer never wait on a live one" '[ $(($(date +%s) - t0)) -lt 3 ] && echo "$r" | grep -q "already running" && [ "$(st e)" = queued ]'
ok "cancel refuses nothing queued" '! bash "$LQ" cancel zz >/dev/null'
ok "status --json is JSON" 'bash "$LQ" status --json --all | node -e "JSON.parse(require(\"fs\").readFileSync(0,\"utf8\"))"'
rm -rf "$LANDQ_DIR/consumer.lock"
# Lanes: up to four lines a batch; a line tripping the toolchain rule is gated alone and ends the batch before it.
: >"$T/batches"; echo "f4" >"$T/full"; bash "$LQ" enqueue n1 n2 n3 f4 n5 n6 n7 n8 n9 >/dev/null; bash "$LQ" run >/dev/null 2>&1
ok "full-lane line alone, batches of at most four around it" '[ "$(tr "\n" "|" <"$T/batches")" = "e n1 n2 n3|f4|n5 n6 n7 n8|n9|" ]'
# Heartbeat: a live pid whose heartbeat is older than the stale limit is taken over; an unreachable host at once.
mkdir "$LANDQ_DIR/consumer.lock"; echo "$$ $(hostname -s) $(date +%s) landq run" >"$LANDQ_DIR/consumer.lock/owner"; echo $(($(date +%s) - 1000)) >"$LANDQ_DIR/consumer.lock/heartbeat"
ok "a live pid without a heartbeat for 5 min is stale" 'bash "$LQ" status | grep -q "stale lock"'
date +%s >"$LANDQ_DIR/consumer.lock/heartbeat"
ok "a live pid with a fresh heartbeat is not" '! bash "$LQ" status | grep -q "stale lock"'
echo "123 gonehost $(date +%s) landq run" >"$LANDQ_DIR/consumer.lock/owner"
ok "an owner on a host that does not answer is stale at once" 'bash "$LQ" status | grep -q "stale lock"'
rm -rf "${LANDQ_DIR:?}/consumer.lock"
# Budgets: a selection past its budget is ended and requeued; a batch the lander says runs FULL gets the full budget.
echo 4 >"$T/slow/w1"; : >"$T/kills"; LANDQ_MAX_SELECTED=1 bash "$LQ" enqueue w1 >/dev/null; LANDQ_MAX_SELECTED=1 bash "$LQ" run >/dev/null 2>&1
ok "over budget: our land-git group ended, host-failed, then landed on the requeue" 'grep -q "	w1	host-failed	gate over its 1 s budget (selected)" "$LANDQ_DIR/ledger.tsv" && [ "$(st w1)" = pushed ] && [ -s "$T/kills" ]'
echo 3 >"$T/slow/w2"; touch "$T/note_full"; LANDQ_MAX_SELECTED=1 LANDQ_MAX_FULL=30 bash "$LQ" enqueue w2 >/dev/null; LANDQ_MAX_SELECTED=1 LANDQ_MAX_FULL=30 bash "$LQ" run >/dev/null 2>&1; rm -f "$T/note_full"
ok "a FULL run on the lander gets the full budget" '[ "$(st w2)" = pushed ] && ! grep -q "	w2	host-failed" "$LANDQ_DIR/ledger.tsv"'
ok "the running entry names its mode" 'grep -q "	w2	running	batch of 1 on fake mode=selected" "$LANDQ_DIR/ledger.tsv" && grep -q "	f4	running	batch of 1 on fake mode=full" "$LANDQ_DIR/ledger.tsv"'

# Failover: the first candidate is dead, the second lands; the skip is named in the ledger and in `status`.
echo mac-1 >"$T/deadhosts"; : >"$T/batch-hosts"
LANDQ_LANDERS="mac-1 build-box" bash "$LQ" enqueue p1 >/dev/null; LANDQ_LANDERS="mac-1 build-box" bash "$LQ" run >/dev/null 2>&1
ok "landers prints the probe verdict per candidate" 'LANDQ_LANDERS="fake wsl-box" bash "$LQ" landers | grep -qx "can-land fake" && LANDQ_LANDERS="fake wsl-box" bash "$LQ" landers | grep -qx "never-lands wsl-box"'
ok "the probe needs no coreutils timeout (macOS hosts have none)" '! grep -qE "timeout [0-9]+ git (push|fetch)" "$LQ"'
ok "a dead lander is skipped and the next one lands the batch" '[ "$(st p1)" = pushed ] && grep -q "^build-box p1" "$T/batch-hosts"'
ok "the skip is written down in the ledger" 'grep -q "	p1	queued	lander mac-1 skipped: unreachable" "$LANDQ_DIR/ledger.tsv"'
ok "status names the lander it picked and the skipped one" 'LANDQ_LANDERS="mac-1 build-box" bash "$LQ" status | grep -q "lander: build-box (candidates: mac-1 build-box; skipped: mac-1 (unreachable))"'
: >"$T/deadhosts"
# A host that cannot fetch origin/main is skipped: it never runs a gate it cannot land.
touch "$T/cannot-fetch-badfetch"
LANDQ_LANDERS="badfetch build-box" bash "$LQ" enqueue p2 >/dev/null; LANDQ_LANDERS="badfetch build-box" bash "$LQ" run >/dev/null 2>&1
ok "a host that cannot fetch origin/main is skipped and named" '[ "$(st p2)" = pushed ] && grep -q "	p2	queued	lander badfetch skipped: cannot-fetch" "$LANDQ_DIR/ledger.tsv"'
# With the lander-pushes proof on (LANDQ_REQUIRE_PUSH=1), a read-only deploy key is skipped instead.
touch "$T/cannot-push-badpush"
LANDQ_REQUIRE_PUSH=1 LANDQ_LANDERS="badpush build-box" bash "$LQ" enqueue p2b >/dev/null
LANDQ_REQUIRE_PUSH=1 LANDQ_LANDERS="badpush build-box" bash "$LQ" run >/dev/null 2>&1
ok "LANDQ_REQUIRE_PUSH=1 skips a host whose push dry-run fails" '[ "$(st p2b)" = pushed ] && grep -q "	p2b	queued	lander badpush skipped: cannot-push" "$LANDQ_DIR/ledger.tsv"'
# wsl-box never lands main: it stays a test shard even when it heads the candidate list.
LANDQ_LANDERS="wsl-box build-box" bash "$LQ" enqueue p3 >/dev/null; LANDQ_LANDERS="wsl-box build-box" bash "$LQ" run >/dev/null 2>&1
ok "wsl-box is never picked, even first in the list" '[ "$(st p3)" = pushed ] && grep -q "	p3	queued	lander wsl-box skipped: never-lands" "$LANDQ_DIR/ledger.tsv" && ! grep -q "^wsl-box " "$T/batch-hosts"'

# Probe results are cached for LANDQ_PROBE_TTL: a second batch on the same host does not probe again.
: >"$T/probe-count"
LANDQ_LANDERS="cachehost" bash "$LQ" enqueue c1 >/dev/null; LANDQ_LANDERS="cachehost" bash "$LQ" run >/dev/null 2>&1
LANDQ_LANDERS="cachehost" bash "$LQ" enqueue c2 >/dev/null; LANDQ_LANDERS="cachehost" bash "$LQ" run >/dev/null 2>&1
ok "a probe result is cached: the second batch does not probe again" '[ "$(grep -c cachehost "$T/probe-count")" = 1 ]'
LANDQ_PROBE_TTL=0 LANDQ_LANDERS="cachehost" bash "$LQ" enqueue c3 >/dev/null; LANDQ_PROBE_TTL=0 LANDQ_LANDERS="cachehost" bash "$LQ" run >/dev/null 2>&1
ok "an expired probe is re-probed" '[ "$(grep -c cachehost "$T/probe-count")" = 2 ]'
# Self-healing state: the mirror's gate records reach a failover host before its batch.
mkdir -p "$LANDQ_DIR/state"; echo '{"v":1}' >"$LANDQ_DIR/state/gates.jsonl"
: >"$T/scp-log"; echo dead2 >"$T/deadhosts"
LANDQ_LANDERS="dead2 healhost" bash "$LQ" enqueue h1 >/dev/null; LANDQ_LANDERS="dead2 healhost" bash "$LQ" run >/dev/null 2>&1
ok "a failover host gets the mirror's gate records at the path its config names" 'grep -q "gates.jsonl healhost:/srv/healhost/GATES_FILE" "$T/scp-log" && [ "$(st h1)" = pushed ]'
: >"$T/deadhosts"

# A host that dies mid-batch (answers nothing): the batch is requeued on the next candidate, never refused for it.
mkdir -p "$T"; : >"$T/silent-flaky"
LANDQ_LANDERS="flaky build-box" bash "$LQ" enqueue f1 >/dev/null; LANDQ_LANDERS="flaky build-box" bash "$LQ" run >/dev/null 2>&1
ok "a silent lander is a host failure and the next candidate lands" '[ "$(st f1)" = pushed ] && grep -q "	f1	host-failed	lander flaky answered nothing" "$LANDQ_DIR/ledger.tsv"'
ok "the silent host is skipped for the rest of the run" 'grep -q "	f1	queued	lander flaky skipped: down after a failed batch" "$LANDQ_DIR/ledger.tsv"'
rm -f "$T/silent-flaky"

# A host whose main lacks the gate's own helper scripts is skipped at probe time, never halfway through a gate.
touch "$T/no-scripts-noscripts"
LANDQ_LANDERS="noscripts build-box" bash "$LQ" enqueue ns1 >/dev/null; LANDQ_LANDERS="noscripts build-box" bash "$LQ" run >/dev/null 2>&1
ok "a lander without the gate scripts is skipped at probe time" '[ "$(st ns1)" = pushed ] && grep -q "	ns1	queued	lander noscripts skipped: missing-scripts: tooling/land-shard/shard-unit.sh" "$LANDQ_DIR/ledger.tsv"'
rm -f "$T/no-scripts-noscripts"

# The queue host pushes the verified commit: the lander prints LANDED, the queue fetches that sha and pushes main.
touch "$T/ready-r1"
LANDQ_LANDERS="fake" bash "$LQ" enqueue r1 >/dev/null; LANDQ_LANDERS="fake" bash "$LQ" run >/dev/null 2>&1
ok "a verified commit lands on the queue host's push" '[ "$(st r1)" = pushed ] && grep -q "VERDICT agent-imp-r1 PUSHED" "$T/land-queue.log"'
# A stale holder (an older consumer's token) is refused at push time: the batch re-gates, then is refused after two tries.
touch "$T/wrong-token-r2"
LANDQ_LANDERS="fake" bash "$LQ" enqueue r2 >/dev/null; LANDQ_LANDERS="fake" bash "$LQ" run >/dev/null 2>&1
ok "a stale token is refused at push time and re-gates" 'grep -q "	r2	queued	verified commit not pushed: token-mismatch; re-gating" "$LANDQ_DIR/ledger.tsv" && [ "$(st r2)" = refused ] && grep -q "verified commit not pushed twice (token-mismatch)" "$LANDQ_DIR/ledger.tsv"'
# A green batch whose gates outlived the lease still lands while its consumer holds the lock (2026-12-08: 16:10 and
# 17:16 were refused "verified commit not pushed twice (lease-expired)").
touch "$T/ready-r4" "$T/age-lease-r4"
LANDQ_LANDERS="fake" bash "$LQ" enqueue r4 >/dev/null; LANDQ_LANDERS="fake" bash "$LQ" run >/dev/null 2>&1
ok "a verified commit whose lease aged is still pushed" '[ "$(st r4)" = pushed ] && ! grep -q "r4.queued.verified commit not pushed" "$LANDQ_DIR/ledger.tsv"'
rm -f "$T/age-lease-r4"
# Main moved under the batch: no force push, the batch re-gates on the new main.
touch "$T/ready-r3" "$T/main-moved"
LANDQ_LANDERS="fake" bash "$LQ" enqueue r3 >/dev/null; LANDQ_LANDERS="fake" bash "$LQ" run >/dev/null 2>&1
ok "main moved under the gate: no push, the batch re-gates" 'grep -q "	r3	queued	verified commit not pushed: main-moved; re-gating" "$LANDQ_DIR/ledger.tsv" && [ "$(st r3)" = refused ]'

# landq.conf drives it: host lines in failover order, each with its own ssh alias, lander.conf and command. A host line
# without a config, and a host whose config file is missing there, are skipped as missing-config; the configured host
# lands a full batch of four, and every run names its LANDER_CONFIG.
rm -f "$T/main-moved"; : >"$T/batches"; : >"$T/batch-hosts"; : >"$T/run-configs"; : >"$T/gates-appended"; : >"$T/gates-target"
touch "$T/no-config-gone-conf"
cat >"$T/landq.conf" <<CONF
fleet=$T
never='wsl-box wsl-box'
host noconf,cmd=bash /custom/bin/land-git.sh
host gone-conf,config=/custom/missing.conf,cmd=bash /custom/bin/land-git.sh
host cfghost,ssh=cfg-alias,config=/custom/lander.conf,cmd=bash /custom/bin/land-git.sh
CONF
for b in k1 k2 k3 k4; do touch "$T/ready-$b"; done
( unset LANDQ_LANDER LANDQ_LANDERS LANDQ_LANDER_CONFIG LANDQ_LAND_CMD; export LANDQ_CONFIG=$T/landq.conf
  bash "$LQ" enqueue k1 k2 k3 k4 >/dev/null; bash "$LQ" run >/dev/null 2>&1 )
ok "a host line without a config is skipped as missing-config" 'grep -q "	k1	queued	lander noconf skipped: missing-config" "$LANDQ_DIR/ledger.tsv"'
ok "a host whose lander.conf is missing there is skipped as missing-config" 'grep -q "	k1	queued	lander gone-conf skipped: missing-config" "$LANDQ_DIR/ledger.tsv"'
ok "the configured host lands a full batch through its own ssh alias" '[ "$(cat "$T/batch-hosts")" = "cfg-alias k1 k2 k3 k4" ] && [ "$(st k1)$(st k4)" = pushedpushed ]'
ok "the probe and the run both name that host's lander.conf" 'grep -qx "c=/custom/lander.conf" "$T/probe-configs-cfg-alias" && grep -qx "cfg-alias LANDER_CONFIG=/custom/lander.conf" "$T/run-configs"'
ok "the gate record goes to the gates file its config names" 'grep -q "^cfg-alias cat >> .*/srv/cfg-alias/GATES_FILE" "$T/gates-target" && grep -q PUSHED "$T/gates-appended"'
ok "landq refuses to start without a fleet folder, naming setup-lander.sh" '( unset NOTRECODE_FLEET_DIR; LANDQ_CONFIG=$T/absent.conf bash "$LQ" status 2>&1 | grep -q setup-lander.sh )'

# The queue host as last resort (`host local,…,when=unreachable`): config-driven, no shards, same fetch path. It is
# picked only when every earlier lander is unreachable; an earlier one that answers but cannot land leaves the batch queued.
mkdir -p "$T/local/clone" "$T/local/gates"
bash "$(dirname "$LQ")/setup-lander.sh" --config "$T/local/lander.conf" --clone "$T/local/clone" --wt "$T/local/wt" \
  --main-wt "$T/local/main" --gates "$T/local/gates" --gate-logs "$T/local/logs" --test-map "$T/local/map" \
  --known-reds "$T/local/kr.txt" --flakes "$T/local/flakes.txt" --gates-file "$T/local/gates.jsonl" \
  --shard-hosts "$T/local/hosts.tsv" --no-shard 1 --max-workers 4 >/dev/null
cat >"$T/local/land-git.sh" <<'FAKE'
. "$LANDER_CONFIG"; echo "$LANDER_CONFIG no-shard=$LANDER_NO_SHARD workers=$LANDER_MAX_WORKERS $*" >>"$(dirname "$LANDER_CONFIG")/runs"
echo "LANDED $LANDQ_TOKEN deadbeefcafe"; echo 'GATE_RECORD {"verdict":"READY"}'; for b in "$@"; do echo "VERDICT agent-imp-$b READY (git batch of $#) deadbeefcafe gate 1m00s"; done
FAKE
cat >"$T/landq-local.conf" <<CONF
fleet=$T
host m1,ssh=m1-alias,config=/m1/lander.conf,cmd=bash /m1/land-git.sh
host cachy,config=/c/lander.conf,cmd=bash /c/land-git.sh
host local,config=$T/local/lander.conf,when=unreachable,cmd=bash $T/local/land-git.sh
CONF
lrun() { ( unset LANDQ_LANDER LANDQ_LANDERS LANDQ_LANDER_CONFIG LANDQ_LAND_CMD; export LANDQ_CONFIG=$T/landq-local.conf; bash "$LQ" "$@" ) >/dev/null 2>&1; }
rm -rf "$LANDQ_DIR/probe"; echo m1-alias >"$T/deadhosts"; touch "$T/cannot-fetch-cachy"
lrun enqueue m5; lrun run
ok "the last resort is not picked while an earlier lander answers" '[ "$(st m5)" = queued ] && grep -q "	m5	queued	lander local skipped: last resort, and cachy answered" "$LANDQ_DIR/ledger.tsv" && ! [ -e "$T/local/runs" ]'
printf 'm1-alias\ncachy\n' >"$T/deadhosts"; rm -f "$T/cannot-fetch-cachy"; rm -rf "$LANDQ_DIR/probe"
lrun run
ok "with every earlier lander unreachable, the queue host lands the batch" '[ "$(st m5)" = pushed ] && grep -q "	m5	running	batch of 1 on local" "$LANDQ_DIR/ledger.tsv"'
ok "its run reads its own lander.conf: no shards, four workers" 'grep -qx "$T/local/lander.conf no-shard=1 workers=4 m5" "$T/local/runs"'
ok "its gate record lands in the gates file its config names" 'grep -q "\"verdict\":\"PUSHED\"" "$T/local/gates.jsonl"'
# A local lander past its budget: the consumer ends the lander's process group, never its own. It shares one when the
# lander is started without job control, so it killed itself after READY and before the push (2026-12-09, twice).
cat >"$T/local/land-git.sh" <<'FAKE'
mkdir -p "$LANDQ_LANDER_LOCK"; echo $$ >"$LANDQ_LANDER_LOCK/pid"
echo "LANDED $LANDQ_TOKEN deadbeefcafe"; for b in "$@"; do echo "VERDICT agent-imp-$b READY (git batch of $#) deadbeefcafe gate 1m00s"; done
sleep 8
FAKE
lrun enqueue m6; ( set -m; LANDQ_LANDER_LOCK=$T/lgl LANDQ_MAX_SELECTED=1 lrun run & wait $! )
ok "a local lander over budget is ended alone: its READY verdict is pushed" '[ "$(st m6)" = pushed ] && ! [ -d "$LANDQ_DIR/consumer.lock" ]'
: >"$T/deadhosts"
# A consumer whose lock was taken over mid-batch (2026-12-10 00:15: consumer 2044443 ran without a lock): its exit
# leaves the new owner's lock in place, and it starts no new batch, so the queue keeps one consumer and one gate per line.
: >"$T/batches"; echo 3 >"$T/slow/tk1"; bash "$LQ" enqueue tk1 >/dev/null
bash "$LQ" run >/dev/null 2>&1 & a_pid=$!
for _ in $(seq 50); do grep -qx tk1 "$T/batches" 2>/dev/null && break; sleep 0.1; done
rm -rf "$LANDQ_DIR/consumer.lock"; mkdir "$LANDQ_DIR/consumer.lock"
echo "$$ $(hostname -s) $(date +%s) landq run" >"$LANDQ_DIR/consumer.lock/owner"; date +%s >"$LANDQ_DIR/consumer.lock/heartbeat"
bash "$LQ" enqueue tk2 >/dev/null; wait "$a_pid"
ok "a consumer whose lock was taken over leaves the new owner's lock on exit" '[ "$(cut -d" " -f1 "$LANDQ_DIR/consumer.lock/owner" 2>/dev/null)" = "$$" ]'
ok "a consumer that lost its lock starts no new batch" '[ "$(st tk2)" = queued ] && ! grep -q tk2 "$T/batches"'
rm -rf "${LANDQ_DIR:?}/consumer.lock"
# The consumer line names whether anything drains the queue (2026-12-12: `consumer: none` read the same for an empty queue
# and for lines left behind a consumer that had died, so the queue looked empty and the recovery command had to be
# remembered). The fixed sentences are the ones a person copies: idle, or DEAD with the count and the exact command.
saved=$(cat "$LANDQ_DIR/ledger.tsv"); : >"$LANDQ_DIR/ledger.tsv"
ok "status names an idle consumer" 'bash "$LQ" status | grep -qx "consumer: idle (no pending lines)"'
printf '9001\t%s\tzz-guard-1\tqueued\ttest\n9002\t%s\tzz-guard-2\tqueued\ttest\n' "$(date '+%F %T')" "$(date '+%F %T')" >"$LANDQ_DIR/ledger.tsv"
ok "status names a dead consumer, the pending count and the one recovery command" 'bash "$LQ" status | grep -qxF "consumer: DEAD — 2 lines pending, run: nohup bash landq.sh run >> landq/consumer.log 2>&1 &"'
ok "status --json carries the pending count" 'bash "$LQ" status --json | grep -q "\"pending\":2"'
mkdir "$LANDQ_DIR/consumer.lock"; echo "$$ $(hostname -s) $(date +%s) landq run" >"$LANDQ_DIR/consumer.lock/owner"; date +%s >"$LANDQ_DIR/consumer.lock/heartbeat"
ok "status names a live consumer and its lease age" 'bash "$LQ" status | grep -qE "^consumer: alive \(pid $$ on $(hostname -s), lease [0-9]+s old, 2 lines pending\)"'
rm -rf "${LANDQ_DIR:?}/consumer.lock"; printf '%s\n' "$saved" >"$LANDQ_DIR/ledger.tsv"
rm -rf "${LANDQ_DIR:?}/consumer.lock"

# Heavy lines (2026-12-13: l-research-fold and l-web-testing each ran past the 1 500 s gate alone, then again inside a
# batch, killing four small lines with them). A line whose diff changes more than LANDQ_HEAVY_CHANGED files, or whose
# earlier gate selected more than LANDQ_HEAVY_SELECTED files (or the whole project), is gated alone, with every unit
# file sharded (LAND_SHARD_ABOVE=0) and the full budget.
export LANDQ_LANDERS=fake; rm -f "$T/full"; : >"$T/batches"; : >"$T/run-cmds"; bash "$LQ" cancel tk2 >/dev/null
echo 400 >"$T/changed-hv2"
bash "$LQ" enqueue hv1 hv2 hv3 >/dev/null; bash "$LQ" run >/dev/null 2>&1
ok "a line changing more than LANDQ_HEAVY_CHANGED files is gated alone" '[ "$(tr "\n" "|" <"$T/batches")" = "hv1|hv2|hv3|" ]'
ok "its running entry names why it is alone" 'grep -q "	hv2	running	batch of 1 on fake mode=full (heavy: 400 changed files)" "$LANDQ_DIR/ledger.tsv"'
ok "its gate shards every selected unit file" 'grep " hv2 *\$" "$T/run-cmds" | grep -q "LAND_SHARD_ABOVE=0 " && ! grep " hv3 *\$" "$T/run-cmds" | grep -q LAND_SHARD_ABOVE'
printf '%s\n' '{"v":1,"lines":["gs1"],"verdict":"NOT_PUSHED","selectedFiles":1356,"mode":"selected"}' '{"v":1,"lines":["gs3"],"verdict":"NOT_PUSHED","selectedFiles":12,"mode":"selected"}' >"$LANDQ_DIR/gates.jsonl"
: >"$T/batches"; bash "$LQ" enqueue gs1 gs2 gs3 >/dev/null; bash "$LQ" run >/dev/null 2>&1
ok "a line whose earlier gate selected more than LANDQ_HEAVY_SELECTED files is gated alone" '[ "$(tr "\n" "|" <"$T/batches")" = "gs1|gs2 gs3|" ] && grep -q "	gs1	running	batch of 1 on fake mode=full (heavy: an earlier gate selected 1356 files)" "$LANDQ_DIR/ledger.tsv"'
rm -f "$LANDQ_DIR/gates.jsonl"
# The full budget is an hour unless LANDQ_MAX_FULL says otherwise: the push lock's lease is the budget plus 120 s.
touch "$T/lease-hv4"; echo 400 >"$T/changed-hv4"; bash "$LQ" enqueue hv4 >/dev/null; bash "$LQ" run >/dev/null 2>&1
ok "a line gated alone as full gets 3600 s by default" 'awk -F"\t" "{exit !(\$5 - \$4 == 3720)}" "$T/lease-copy"'

# A timed-out batch is never batched again: each line is requeued alone, and a second timeout refuses the line with the
# one next step, instead of a third gate past the budget.
: >"$T/batches"; echo 4 >"$T/slow/to1"
LANDQ_MAX_SELECTED=1 bash "$LQ" enqueue to1 to2 >/dev/null; LANDQ_MAX_SELECTED=1 bash "$LQ" run >/dev/null 2>&1
ok "a timed-out batch is requeued one line at a time" '[ "$(tr "\n" "|" <"$T/batches")" = "to1 to2|to1|to2|" ] && [ "$(st to1)$(st to2)" = pushedpushed ]'
ok "the requeue says why the line is alone" 'grep -q "	to2	queued	requeued alone after a timeout" "$LANDQ_DIR/ledger.tsv" && grep -q "	to2	running	batch of 1 on fake mode=full (heavy: timed out before)" "$LANDQ_DIR/ledger.tsv"'
: >"$T/batches"; echo 4 >"$T/always-slow/to3"
LANDQ_MAX_SELECTED=1 LANDQ_MAX_FULL=1 bash "$LQ" enqueue to3 >/dev/null; LANDQ_MAX_SELECTED=1 LANDQ_MAX_FULL=1 bash "$LQ" run >/dev/null 2>&1
ok "a second timeout refuses the line with the next step" '[ "$(st to3)" = refused ] && [ "$(grep -c "	to3	host-failed" "$LANDQ_DIR/ledger.tsv")" = 2 ] && bash "$LQ" status --all | grep -q "too big for the gate: split it or verify with test:remote and direct-push"'
ok "the refused line ran at most twice" '[ "$(grep -c "^to3\$" "$T/batches")" = 2 ]'
rm -f "$T/always-slow/to3"
# A batch the lander turns into a full run keeps the batch budget, never the hour a lone heavy line gets.
: >"$T/batches"; echo 3 >"$T/slow/bf1"; touch "$T/note_full"
LANDQ_MAX_SELECTED=1 LANDQ_MAX_BATCH_FULL=1 LANDQ_MAX_FULL=30 bash "$LQ" enqueue bf1 bf2 >/dev/null
LANDQ_MAX_SELECTED=1 LANDQ_MAX_BATCH_FULL=1 LANDQ_MAX_FULL=30 bash "$LQ" run >/dev/null 2>&1; rm -f "$T/note_full"
ok "a batch the lander runs FULL is bounded by LANDQ_MAX_BATCH_FULL" 'grep -q "	bf1	host-failed	gate over its 1 s budget (full)" "$LANDQ_DIR/ledger.tsv"'
echo "pass=$pass fail=$fail"; [ $fail = 0 ]
