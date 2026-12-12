#!/usr/bin/env bash
# One realistic scripted session on a scratch home (no tokens, --port 0), traced, then every span aggregated by name.
# Usage: bash bench/recompute/session.sh [out-dir]   (extra arguments after out-dir are ignored)
# Prints the span table (total ms, calls, median, max per span name) and writes <out-dir>/spans.json.
set -uo pipefail
out="${1:-.tmp/recompute}"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
S=(node verification/src/scratch/main.ts)
stamp() { python3 -c 'import time;print(int(time.time()*1000))'; }
timed() { # timed <label> <cmd…>: wall ms of one command, appended to wall.tsv
  local label="$1"; shift
  local t0; t0=$(stamp)
  "$@" >>"$out/cli.log" 2>&1
  local rc=$?
  local t1; t1=$(stamp)
  printf '%s\t%s\t%s\t%s\t%s\n' "$label" "$((t1 - t0))" "$rc" "$t0" "$t1" | tee -a "$out/wall.tsv"
}
: >"$out/wall.tsv"
"${S[@]}" up --json --evidence "$out/evidence" --project "$PWD" >"$out/up.json" || { cat "$out/up.json"; exit 1; }
dir="$(python3 -c 'import json,sys;print(json.loads(open(sys.argv[1]).read().strip().splitlines()[-1])["dir"])' "$out/up.json")"
export NOTRECODE_VERIFY_DIR="$dir"
trap '"${S[@]}" down --dir "$dir" >/dev/null 2>&1' EXIT
mao() { "${S[@]}" mao -- "$@"; }
mao plugins enable tracing >>"$out/cli.log" 2>&1 || { echo "tracing not enabled"; tail -5 "$out/cli.log"; exit 1; }

for i in 1 2 3; do timed "mao --help #$i" mao --help; done
for i in 1 2 3; do timed "mao threads list #$i" mao threads list; done
for i in 1 2; do timed "mao doctor #$i" mao doctor; done
timed "threads new" mao threads new "recompute session"
thread="$(mao threads list --json 2>/dev/null | python3 -c 'import json,sys,re;print(re.search(r"\"id\":\s*\"([^\"]+)\"",sys.stdin.read()).group(1))')"
for i in 1 2 3; do timed "turn #$i" mao --resume "$thread" -p "turn $i: summarise the repository"; done
for i in 1 2; do timed "web open thread #$i" "${S[@]}" shot --name "open-$i" --click "recompute session" --viewport desktop; done
timed "mao tui --help" mao tui --help

python3 - "$out" "$dir" <<'EOF'
import collections, glob, json, sqlite3, statistics, sys
out, scratch = sys.argv[1], sys.argv[2]
spans = []
for db in glob.glob(f"{scratch}/**/*.db", recursive=True) + glob.glob(f"{scratch}/**/*.sqlite", recursive=True):
    try:
        con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
        spans += con.execute("SELECT name, start_us, end_us, trace_id, parent_span_id, span_id FROM trace_spans").fetchall()
    except sqlite3.Error:
        pass
phases = [line.rstrip("\n").split("\t") for line in open(f"{out}/wall.tsv")]
def table(rows, limit):
    by = collections.defaultdict(list)
    for name, start, end, *_ in rows:
        by[name].append((end - start) / 1000)
    agg = sorted(((sum(v), len(v), statistics.median(v), max(v), k) for k, v in by.items()), reverse=True)
    for a, n, m, x, k in agg[:limit]:
        print(f"  {a:9.1f} ms  n={n:4d}  p50={m:8.2f}  max={x:8.1f}  {k}")
    return agg
print(f"{len(spans)} spans, {len({s[3] for s in spans})} traces")
print("== whole session, by span name")
agg = table(spans, 60)
json.dump([dict(span=k, totalMs=round(a, 1), calls=n, medianMs=round(m, 2), maxMs=round(x, 1)) for a, n, m, x, k in agg], open(f"{out}/spans.json", "w"), indent=1)
traces = collections.defaultdict(list)
for row in spans:
    traces[row[3]].append(row)
roots = collections.defaultdict(list)
for tid, rows in traces.items():
    root = min(rows, key=lambda r: r[1])
    roots[root[0]].append((root[2] - root[1], tid))
for name in ["op config.get", "op profiles.list", "op onboarding.status", "op plugins.list", "op threads.watch", "op runs.start", "op config.resolve", "op installation.doctor"]:
    if not roots[name]:
        continue
    ranked = sorted(roots[name])
    duration, tid = ranked[len(ranked) // 2]
    rows = sorted(traces[tid], key=lambda r: r[1])
    t0 = rows[0][1]
    print(f"== median trace of {name}: {duration / 1000:.1f} ms, {len(rows)} spans")
    for r in rows[:45]:
        print(f"  +{(r[1] - t0) / 1000:8.1f} {(r[2] - r[1]) / 1000:8.1f} ms  {r[0]}")
# N+1: one parent span calling the same child several times (one op per row).
by_id = {row[5]: row for row in spans}
children = collections.defaultdict(list)
for row in spans:
    if row[4] is not None:
        children[row[4]].append(row)
repeats = collections.defaultdict(lambda: [0, 0, 0.0])
for parent_id, kids in children.items():
    parent = by_id.get(parent_id)
    if parent is None:
        continue
    counts = collections.Counter(kid[0] for kid in kids)
    for name, count in counts.items():
        if count < 2 or name == "policies check":
            continue
        entry = repeats[(parent[0], name)]
        entry[0] += 1
        entry[1] += count
        entry[2] += sum((kid[2] - kid[1]) / 1000 for kid in kids if kid[0] == name)
print("== repeated children (parent -> child: parents, calls, total ms)")
for (parent, child), (parents, calls, total) in sorted(repeats.items(), key=lambda item: -item[1][2])[:25]:
    print(f"  {total:9.1f} ms  {calls:5d} calls in {parents:4d} parents  {parent} -> {child} (x{calls / parents:.1f})")
# Serial chains: a parent whose children never overlap, where running them together would save sum - max.
chains = collections.defaultdict(lambda: [0, 0.0, 0.0])
for parent_id, kids in children.items():
    parent = by_id.get(parent_id)
    work = sorted((kid for kid in kids if kid[0] != "policies check" and kid[2] - kid[1] > 500), key=lambda kid: kid[1])
    if parent is None or len(work) < 2:
        continue
    if any(later[1] < earlier[2] for earlier, later in zip(work, work[1:])):
        continue
    durations = [(kid[2] - kid[1]) / 1000 for kid in work]
    entry = chains[(parent[0], " > ".join(dict.fromkeys(kid[0] for kid in work)))]
    entry[0] += 1
    entry[1] += sum(durations)
    entry[2] += sum(durations) - max(durations)
print("== sequential children (parent: chain; times seen, serial ms, ms saved if all ran at once)")
for (parent, chain), (seen, serial, saved) in sorted(chains.items(), key=lambda item: -item[1][2])[:20]:
    print(f"  saved {saved:8.1f} of {serial:8.1f} ms  x{seen:3d}  {parent}: {chain[:160]}")
# Bursts: the same root operation started many times within 200 ms (a client looping one call per row).
roots_by_time = sorted(((min(rows, key=lambda r: r[1])) for rows in traces.values()), key=lambda r: r[1])
bursts = collections.defaultdict(lambda: [0, 0, 0.0])
window = collections.defaultdict(list)
for root in roots_by_time:
    seen = [r for r in window[root[0]] if root[1] - r[1] <= 200_000]
    window[root[0]] = seen + [root]
for name, rows in ((n, sorted(r for r in roots_by_time if r[0] == n)) for n in {r[0] for r in roots_by_time}):
    group = []
    for row in rows:
        if group and row[1] - group[0][1] > 200_000:
            if len(group) >= 3:
                bursts[name][0] += 1; bursts[name][1] += len(group); bursts[name][2] += sum((r[2] - r[1]) / 1000 for r in group)
            group = []
        group.append(row)
    if len(group) >= 3:
        bursts[name][0] += 1; bursts[name][1] += len(group); bursts[name][2] += sum((r[2] - r[1]) / 1000 for r in group)
print("== root bursts (>=3 starts of one operation within 200 ms: bursts, calls, total ms)")
for name, (count, calls, total) in sorted(bursts.items(), key=lambda item: -item[1][2])[:15]:
    print(f"  {total:9.1f} ms  {calls:5d} calls in {count:3d} bursts  {name}")
for label, wall, rc, t0, t1 in phases:
    inside = [s for s in spans if int(t0) * 1000 <= s[1] <= int(t1) * 1000]
    print(f"== {label}: wall {wall} ms rc {rc}, {len(inside)} spans")
    table(inside, 10)
EOF
echo "--- cli.log tail"; tail -15 "$out/cli.log"
