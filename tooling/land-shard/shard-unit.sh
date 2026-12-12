#!/usr/bin/env bash
# shard-unit.sh <tree> <out-dir> [--tag <name>] [--record]
# Runs the whole `unit` Vitest project of <tree> (a checkout with node_modules installed, on this host) split across the
# fleet hosts in parallel, weighted by each host's free capacity, and merges the answer into <out-dir>:
#   tests.log      every shard's output, one `=== shard <host>` header each (FAIL lines and summaries as vitest prints)
#   shards.note    one line: per host, workers, files, install and run seconds, retries, skipped hosts and why
#   rc             0 green, 1 a test failed (every shard complete), 75 a shard never completed (host failure)
# --record adds `--experimental.recordDependencies` and merges every shard's dependencies.json and results.json into
# <out-dir>/dependencies.json and <out-dir>/results.json (main-check keeps them as the selector's map). It also traces
# what each file reads, lists and probes (NOTRECODE_TRACE_READS=1, tooling/vitest/trace-reads.ts; SHARD_TRACE=0 turns
# that off) and merges the traces into <out-dir>/reads.json, which the selector reads beside the record.
# SHARD_FILES=<file>: only the unit files it lists, one per line (the lander's large selections), never the whole project.
#
# Hosts come from $SHARD_HOSTS_FILE (no default: the lander.conf names it), one per line:
#   <name> <ssh-target|local> <port> <cores> <max-workers> <speed>
# A host is probed first (load, free memory): workers = min(max, cores - load1, free GB / 1.5); under 2 it is skipped,
# and an unreachable host is skipped. Files go to hosts longest first, each to the host that would finish it earliest
# (duration from $SHARD_DURATIONS, Vitest's results.json of the last full run; an unknown file counts as 3 s), so one
# slow host or a 9-minute file does not hold the others. A shard that dies without vitest's summary (OOM, ssh drop,
# install failure) reruns once on another host. Remote hosts get the tree by rsync (no node_modules, no .git) into
# $SHARD_REMOTE_ROOT/shard-<tag> and install from the lockfile against their own pnpm store.
set -uo pipefail
TREE=${1:?usage: shard-unit.sh <tree> <out-dir> [--tag <name>] [--record]}; OUT=${2:?out-dir}; shift 2
TAG=lander; RECORD=0
while [ $# -gt 0 ]; do case $1 in --tag) TAG=${2:?}; shift 2 ;; --record) RECORD=1; shift ;; *) echo "shard-unit: unknown $1" >&2; exit 64 ;; esac; done
TRACE=0; [ "$RECORD" = 1 ] && TRACE=${SHARD_TRACE:-1}
READS=node_modules/.vitest/reads
# Locations come from the environment or the host's lander.conf (LANDER_CONFIG, written by setup-lander.sh); nothing is
# derived from a home directory. SHARD_HOSTS_FILE (LANDER_SHARD_HOSTS) and SHARD_DURATIONS (LANDER_TEST_MAP/results.json)
# are required; SHARD_REMOTE_ROOT (LANDER_SHARD_REMOTE_ROOT, the folder on a remote host that takes the tree, relative to
# its login directory or absolute) is required once a host is remote. SHARD_REMOTE_PATH is prepended to PATH there (else
# node and pnpm come from that host's own PATH) and SHARD_REMOTE_TMP is its TMPDIR (else its default).
CONFIG_WHY=""
if [ -n "${LANDER_CONFIG:-}" ]; then
  if [ -f "$LANDER_CONFIG" ]; then . "$LANDER_CONFIG"; else CONFIG_WHY="LANDER_CONFIG=$LANDER_CONFIG does not exist"; fi
fi
HOSTS_FILE=${SHARD_HOSTS_FILE:-${LANDER_SHARD_HOSTS:-}}
DUR=${SHARD_DURATIONS:-${LANDER_TEST_MAP:+$LANDER_TEST_MAP/results.json}}
REMOTE_ROOT=${SHARD_REMOTE_ROOT:-${LANDER_SHARD_REMOTE_ROOT:-}}
REMOTE_PATH=${SHARD_REMOTE_PATH:-${LANDER_SHARD_REMOTE_PATH:-}}
REMOTE_TMP=${SHARD_REMOTE_TMP:-${LANDER_SHARD_REMOTE_TMP:-}}
[ -n "$CONFIG_WHY" ] || [ -n "$HOSTS_FILE" ] || CONFIG_WHY="no SHARD_HOSTS_FILE (LANDER_SHARD_HOSTS)"
[ -n "$CONFIG_WHY" ] || [ -f "$HOSTS_FILE" ] || CONFIG_WHY="the shard hosts file $HOSTS_FILE does not exist"
[ -n "$CONFIG_WHY" ] || [ -n "$DUR" ] || CONFIG_WHY="no SHARD_DURATIONS (LANDER_TEST_MAP)"
[ -n "$CONFIG_WHY" ] || [ -n "$REMOTE_ROOT" ] || ! awk '$1 !~ /^#/ && NF && $2 != "local" {f=1} END{exit !f}' "$HOSTS_FILE" \
  || CONFIG_WHY="$HOSTS_FILE lists a remote host but there is no SHARD_REMOTE_ROOT (LANDER_SHARD_REMOTE_ROOT)"
[ -z "$CONFIG_WHY" ] || CONFIG_WHY="missing config: $CONFIG_WHY; write this host's lander.conf with tooling/land-queue/setup-lander.sh and pass LANDER_CONFIG=<path>"
TIMEOUT=${SHARD_TIMEOUT:-1500}
MIN_CAP=${SHARD_MIN_CAPACITY:-8}
# SHARD_ONLY=<regex>: only the unit files matching it (a probe or a test of this script, never a gate).
# SHARD_EXCLUDE=<regex>: host names to leave out.
# SHARD_RESERVE=<regex>: hosts used only when the others' capacity is under SHARD_MIN_CAPACITY (main-check keeps the
# lander for the landings, but a run with emi down and cachyos loaded must still complete on the lander: 2026-12-07,
# no main-check completed for hours at cachyos 2 workers).
# Expanded on the remote host: its PATH and TMPDIR come from the config, or stay that host's own.
RPATH="${REMOTE_PATH:+export PATH=\"$REMOTE_PATH\":\$PATH; }${REMOTE_TMP:+mkdir -p \"$REMOTE_TMP\" && export TMPDIR=\$(cd \"$REMOTE_TMP\" && pwd); }true"
CACHEDIR=node_modules/.vitest/vitest/da39a3ee5e6b4b0d3255bfef95601890afd80709
command -v timeout >/dev/null || timeout() { shift; "$@"; }  # macOS hosts ship no coreutils timeout
rm -rf "$OUT"; mkdir -p "$OUT"
if [ -n "$CONFIG_WHY" ]; then echo "shard-unit: $CONFIG_WHY" >&2; echo "$CONFIG_WHY" >"$OUT/shards.note"; echo 75 >"$OUT/rc"; exit 75; fi
TREE=$(cd "$TREE" && pwd -P) || exit 64
rssh() { local t=$1 p=$2; shift 2; ssh -n -o ConnectTimeout=6 -o BatchMode=yes -o ServerAliveInterval=30 -p "$p" "$t" "$@"; }
secs() { printf '%dm%02ds' $(($1 / 60)) $(($1 % 60)); }

# probe <name> <target> <port> <cores> <maxw> → prints `<workers> <load>`, or `0 <why>`
probe() {
  local load mem w
  if [ "$2" = local ]; then
    load=$( (sysctl -n vm.loadavg 2>/dev/null | awk '{print $2}') || cut -d' ' -f1 /proc/loadavg); mem=999
  else
    read -r load mem < <(rssh "$2" "$3" 'echo $(cut -d" " -f1 /proc/loadavg) $(awk "/MemAvailable/{print int(\$2/1048576)}" /proc/meminfo)' 2>/dev/null) || true
    [ -z "${load:-}" ] && { echo "0 unreachable"; return; }
  fi
  w=$(awk -v c="$4" -v l="$load" -v m="$mem" -v x="$5" 'BEGIN{w=int(c-l); if (int(m/1.5)<w) w=int(m/1.5); if (x<w) w=x; if (w<0) w=0; print w}')
  # The lander's load is mostly its own gates running beside this shard: it keeps its full share (2026-12-07, a load-based
  # share gave it 2 workers and the run took 6m35s instead of 4m30s).
  [ "$2" = local ] && w=$5
  # A loaded lander (land-git's load_cap) keeps fewer workers for its own shard.
  [ "$2" = local ] && [ -n "${SHARD_LOCAL_MAX_WORKERS:-}" ] && [ "$SHARD_LOCAL_MAX_WORKERS" -lt "$w" ] && w=$SHARD_LOCAL_MAX_WORKERS
  if [ "$w" -lt 2 ]; then echo "0 load-$load-mem-${mem}G"; else echo "$w $load"; fi
}

ACTIVE=(); SKIPPED=(); SKIPNOTE=""; RESERVE=()
declare -A TARGET PORT WORKERS SPEED
while read -r name target port cores maxw speed; do
  case $name in '' | \#*) continue ;; esac
  if [ -n "${SHARD_EXCLUDE:-}" ] && echo "$name" | grep -qE "^($SHARD_EXCLUDE)$"; then SKIPNOTE="$SKIPNOTE $name excluded;"; continue; fi
  read -r w why < <(probe "$name" "$target" "$port" "$cores" "$maxw")
  TARGET[$name]=$target; PORT[$name]=$port; SPEED[$name]=$speed
  if [ "$w" = 0 ]; then SKIPNOTE="$SKIPNOTE $name skipped ($why);"; SKIPPED+=("$name:$why"); continue; fi
  if [ -n "${SHARD_RESERVE:-}" ] && echo "$name" | grep -qE "^($SHARD_RESERVE)$"; then RESERVE+=("$name:$w"); SKIPNOTE="$SKIPNOTE $name reserve;"; continue; fi
  WORKERS[$name]=$w; ACTIVE+=("$name")
done <"$HOSTS_FILE"
# Too little capacity left (every remote host loaded): take back the reachable skipped ones at two workers.
cap=0; for h in "${ACTIVE[@]:-}"; do [ -n "$h" ] && cap=$((cap + WORKERS[$h])); done
if [ "$cap" -lt "$MIN_CAP" ]; then
  for r in "${RESERVE[@]:-}"; do
    [ -z "$r" ] && continue; h=${r%%:*}; WORKERS[$h]=${r#*:}; ACTIVE+=("$h"); cap=$((cap + WORKERS[$h]))
    SKIPNOTE="${SKIPNOTE/ $h reserve;/ $h reserve taken (others under $MIN_CAP workers);}"
  done
fi
if [ "$cap" -lt "$MIN_CAP" ]; then
  for s in "${SKIPPED[@]:-}"; do
    [ -z "$s" ] && continue; case $s in *unreachable*) continue ;; esac
    h=${s%%:*}; WORKERS[$h]=2; ACTIVE+=("$h"); SKIPNOTE="${SKIPNOTE/ $h skipped/ $h taken back at 2w}"
  done
fi
[ ${#ACTIVE[@]} = 0 ] && { echo "no shard host reachable:$SKIPNOTE" >"$OUT/shards.note"; echo 75 >"$OUT/rc"; exit 75; }

# The file list of the tree as Vitest sees it, then the weighted split.
(cd "$TREE" && pnpm exec vitest list --filesOnly --project unit --json="$OUT/list.json" >/dev/null 2>"$OUT/list.err") \
  || { echo "vitest list failed: $(tail -1 "$OUT/list.err")" >"$OUT/shards.note"; echo 75 >"$OUT/rc"; exit 75; }
for h in "${ACTIVE[@]}"; do printf '%s %s %s\n' "$h" "${WORKERS[$h]}" "${SPEED[$h]}"; done >"$OUT/hosts.active"
node -e '
const fs = require("fs"), [list, dur, hostsFile, out, root] = process.argv.slice(1);
const known = (() => { try { return JSON.parse(fs.readFileSync(dur, "utf8")).projects.unit.files } catch { return {} } })();
const only = process.env.SHARD_ONLY ? new RegExp(process.env.SHARD_ONLY) : undefined;
const picked = process.env.SHARD_FILES ? new Set(fs.readFileSync(process.env.SHARD_FILES, "utf8").split("\n").filter(Boolean)) : undefined;
const files = JSON.parse(fs.readFileSync(list, "utf8")).map((f) => f.file.startsWith(root + "/") ? f.file.slice(root.length + 1) : f.file).filter((f) => (!only || only.test(f)) && (!picked || picked.has(f)));
const hosts = fs.readFileSync(hostsFile, "utf8").trim().split("\n").map((l) => { const [name, w, s] = l.split(" "); return { name, cap: Number(w) * Number(s), lanes: Array(Number(w)).fill(0), speed: Number(s), files: [], ms: 0 } });
const ms = (f) => known[f]?.duration ?? 3000;
// Longest first; each file goes to the host whose least busy worker would finish it earliest.
for (const f of [...new Set(files)].sort((a, b) => ms(b) - ms(a))) {
  let best, bestEnd = Infinity, bestLane = 0;
  for (const h of hosts) { const i = h.lanes.indexOf(Math.min(...h.lanes)); const end = h.lanes[i] + ms(f) / h.speed; if (end < bestEnd) { best = h; bestEnd = end; bestLane = i } }
  best.lanes[bestLane] = bestEnd; best.files.push(f); best.ms += ms(f);
}
for (const h of hosts) { fs.writeFileSync(`${out}/shard-${h.name}.files`, h.files.join("\n") + "\n"); console.log(h.name, h.files.length, Math.round(Math.max(...h.lanes) / 1000)) }
' "$OUT/list.json" "$DUR" "$OUT/hosts.active" "$OUT" "$TREE" >"$OUT/plan.txt" || { echo "shard plan failed" >"$OUT/shards.note"; echo 75 >"$OUT/rc"; exit 75; }

# A host the plan gave no file runs nothing: `vitest run` with no filter is the whole project.
ACTIVE=($(awk '$2 > 0 {print $1}' "$OUT/plan.txt"))
REC=""; [ "$RECORD" = 1 ] && REC="--experimental.recordDependencies"
# run_shard <host> <files-file> <log> <workers>: writes <log>, <log>.rc and <log>.secs (`install run`)
run_shard() {
  local h=$1 files=$2 log=$3 w=$4 t0 t1 rc dir="$REMOTE_ROOT/shard-$TAG"
  t0=$(date +%s); t1=$t0
  if [ "${TARGET[$h]}" = local ]; then
    (cd "$TREE" && rm -rf "$READS" && NOTRECODE_TRACE_READS=$TRACE timeout "$TIMEOUT" pnpm exec vitest run --project unit --maxWorkers="$w" $REC $(cat "$files")) >"$log" 2>&1; rc=$?
  else
    local ssh_e="ssh -p ${PORT[$h]} -o ConnectTimeout=6 -o BatchMode=yes"
    # The ignored build and scratch folders stay home: tests create and delete them while the tree ships (2026-12-07,
    # rsync lost apps/web/dist mid-copy and the cachyos shard failed). Exit 24 is "some files vanished", not a failure.
    rsync -a --delete -e "$ssh_e" --exclude node_modules --exclude .git --exclude dist --exclude dist.next --exclude dist.prev \
      --exclude .tmp --exclude .runtime --exclude .turbo --exclude .alchemy --exclude '*.tsbuildinfo' "$TREE/" "${TARGET[$h]}:$dir/" >"$log" 2>&1
    local shipped=$?; [ "$shipped" = 24 ] && shipped=0
    touch "$log.shipped"
    if [ "$shipped" = 0 ] \
      && rsync -a -e "$ssh_e" "$files" "${TARGET[$h]}:$REMOTE_ROOT/shard-$TAG.files" >>"$log" 2>&1 \
      && rssh "${TARGET[$h]}" "${PORT[$h]}" "$RPATH; cd $dir && git init -q 2>/dev/null; timeout 900 pnpm install --frozen-lockfile --prefer-offline >../shard-$TAG.install.log 2>&1" >>"$log" 2>&1; then
      t1=$(date +%s)
      rssh "${TARGET[$h]}" "${PORT[$h]}" "$RPATH; cd $dir && rm -rf $READS && NOTRECODE_TRACE_READS=$TRACE timeout $TIMEOUT pnpm exec vitest run --project unit --maxWorkers=$w $REC \$(cat ../shard-$TAG.files)" >"$log" 2>&1; rc=$?
      [ "$RECORD" = 1 ] && rsync -a -e "$ssh_e" "${TARGET[$h]}:$dir/$CACHEDIR/dependencies.json" "${TARGET[$h]}:$dir/$CACHEDIR/results.json" "$log.cache/" >/dev/null 2>&1
      [ "$TRACE" = 1 ] && rsync -a -e "$ssh_e" "${TARGET[$h]}:$dir/$READS/" "$log.cache/reads/" >/dev/null 2>&1
    else
      rc=75; echo "shard-unit: shipping the tree to $h or installing there failed" >>"$log"; t1=$(date +%s)
    fi
  fi
  if [ "${TARGET[$h]}" = local ] && [ "$RECORD" = 1 ]; then mkdir -p "$log.cache"; cp "$TREE/$CACHEDIR/dependencies.json" "$TREE/$CACHEDIR/results.json" "$log.cache/" 2>/dev/null; fi
  if [ "${TARGET[$h]}" = local ] && [ "$TRACE" = 1 ] && [ -d "$TREE/$READS" ]; then mkdir -p "$log.cache"; cp -R "$TREE/$READS" "$log.cache/reads"; fi
  echo "$rc" >"$log.rc"; echo "$((t1 - t0)) $(($(date +%s) - t1))" >"$log.secs"; mkdir -p "$log.cache"; echo "${SPEED[$h]}" >"$log.cache/speed"
}
# complete <log> <files>: the run's own summary is its LAST `Test Files` line and counts every file the shard was given;
# tests that spawn vitest print summaries of their own mid-log, so "a summary exists" proves nothing.
complete() {
  local n; n=$(sed 's/\x1b\[[0-9;]*m//g' "$1" | grep -E '^ +Test Files ' | tail -1 | sed -nE 's/.*\(([0-9]+)\)[[:space:]]*$/\1/p')
  [ -n "$n" ] && [ "$n" -ge "$(grep -c . "$2")" ]
}

START=$(date +%s)
# Remote shards first; the local one starts once every tree has shipped, so its own writes never race the copy.
for h in "${ACTIVE[@]}"; do [ "${TARGET[$h]}" = local ] && continue; mkdir -p "$OUT/$h.log.cache"; run_shard "$h" "$OUT/shard-$h.files" "$OUT/$h.log" "${WORKERS[$h]}" & done
for h in "${ACTIVE[@]}"; do [ "${TARGET[$h]}" = local ] && continue; until [ -e "$OUT/$h.log.shipped" ] || [ -e "$OUT/$h.log.rc" ]; do sleep 1; done; done
for h in "${ACTIVE[@]}"; do [ "${TARGET[$h]}" = local ] || continue; mkdir -p "$OUT/$h.log.cache"; run_shard "$h" "$OUT/shard-$h.files" "$OUT/$h.log" "${WORKERS[$h]}" & done
wait
# A shard without vitest's summary reruns once on the host that finished first among the others (or itself, alone).
FINAL=(); NOTE=""
for h in "${ACTIVE[@]}"; do
  log=$OUT/$h.log; read -r inst run <"$log.secs"
  NOTE="$NOTE $h ${WORKERS[$h]}w $(grep -c . "$OUT/shard-$h.files")f i${inst}s $(secs "$run");"
  if complete "$log" "$OUT/shard-$h.files"; then FINAL+=("$log"); continue; fi
  alt=""; for o in "${ACTIVE[@]}"; do [ "$o" != "$h" ] && complete "$OUT/$o.log" "$OUT/shard-$o.files" && { alt=$o; break; }; done
  alt=${alt:-$h}
  mv "$log" "$log.first"; mkdir -p "$OUT/$h-retry.log.cache"
  run_shard "$alt" "$OUT/shard-$h.files" "$OUT/$h-retry.log" "${WORKERS[$alt]}"
  read -r inst run <"$OUT/$h-retry.log.secs"
  NOTE="$NOTE RETRY $h on $alt (first rc $(cat "$log.rc")) $(secs "$run");"
  FINAL+=("$OUT/$h-retry.log"); cp "$OUT/shard-$h.files" "$OUT/shard-$h-retry.files"
done
for log in "${FINAL[@]}"; do echo "=== shard $(basename "$log" .log)"; cat "$log"; done >"$OUT/tests.log"
rc=0; for log in "${FINAL[@]}"; do if ! complete "$log" "$OUT/shard-$(basename "$log" .log).files"; then rc=75; break; elif [ "$(cat "$log.rc")" != 0 ]; then rc=1; fi; done
echo "sharded $(secs $(($(date +%s) - START))):$NOTE$SKIPNOTE" | sed 's/;$//' >"$OUT/shards.note"

if [ "$RECORD" = 1 ] && [ $rc != 75 ]; then
  node -e '
const fs = require("fs"), [out, ...dirs] = process.argv.slice(1);
const read = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")) } catch { return undefined } };
const deps = { version: 2, projects: {} }, results = { version: 1, projects: {} };
for (const d of dirs) {
  const dj = read(`${d}/dependencies.json`), rj = read(`${d}/results.json`);
  for (const [p, v] of Object.entries(dj?.projects ?? {})) {
    const into = (deps.projects[p] ??= { modules: [], index: new Map(), files: {} });
    const remap = (e) => e && { at: e.at, deps: e.deps.map((i) => { const m = v.modules[i]; if (!into.index.has(m)) { into.index.set(m, into.modules.length); into.modules.push(m) } return into.index.get(m) }) };
    into.config ??= remap(v.config); if (v.globalSetup) into.globalSetup ??= remap(v.globalSetup);
    for (const [f, e] of Object.entries(v.files)) into.files[f] = remap(e);
  }
  // Durations stay in one unit, the reference host (speed 1): a host twice as fast ran a 10 s file in 5 s.
  const speed = Number(fs.existsSync(`${d}/speed`) ? fs.readFileSync(`${d}/speed`, "utf8") : 1) || 1;
  for (const [p, v] of Object.entries(rj?.projects ?? {})) for (const [f, e] of Object.entries(v.files)) (results.projects[p] ??= { files: {} }).files[f] = { ...e, duration: e.duration * speed };
}
for (const v of Object.values(deps.projects)) delete v.index;
fs.writeFileSync(`${out}/dependencies.json`, JSON.stringify(deps)); fs.writeFileSync(`${out}/results.json`, JSON.stringify(results));
// The traces, merged into the TraceFile test-select decodes: {version: 1, files: {<test>: {read, listed, probed}}}, keys sorted.
const traced = {};
for (const d of dirs) for (const name of (() => { try { return fs.readdirSync(`${d}/reads`) } catch { return [] } })()) {
  const t = read(`${d}/reads/${name}`);
  if (t && typeof t.file === "string") traced[t.file] = { read: t.read ?? [], listed: t.listed ?? [], probed: t.probed ?? [] };
}
const keys = Object.keys(traced).sort();
if (keys.length > 0) fs.writeFileSync(`${out}/reads.json`, JSON.stringify({ version: 1, files: Object.fromEntries(keys.map((k) => [k, traced[k]])) }));
' "$OUT" $(for log in "${FINAL[@]}"; do echo "$log.cache"; done)
fi
echo "$rc" >"$OUT/rc"
exit "$rc"
