#!/usr/bin/env bash
# reserve-stub.sh [<shard-unit.ts> [<part>]]: SHARD_RESERVE against a fake fleet (stub `ssh`, `rsync`, `pnpm` and `timeout`, no
# test runs). With one shard host unreachable and the other under the minimum capacity, the reserve takes its share and
# the run completes; with enough capacity elsewhere it runs nothing.
# A part has a fleet of its own, so shard-unit.test.ts runs them side by side; without one, all of them run.
set -u
PART=${2:-all}; part() { [ "$PART" = all ] || [ "$PART" = "$1" ]; }
HERE=$(cd "$(dirname "$0")/.." && pwd)
SU=$(cd "$(dirname "${1:-$HERE/shard-unit.ts}")" && pwd)/$(basename "${1:-$HERE/shard-unit.ts}")
S=$(mktemp -d "${TMPDIR:-/tmp}/shard-reserve.XXXXXX"); trap 'if [ "${STUB_DEBUG:-0}" = 1 ]; then echo "kept $S" >&2; else rm -rf "$S"; fi' EXIT
pass=0 fail=0
# macOS pads what wc prints, and a padded number is not the number a check compares
wc() { command wc "$@" | tr -d ' '; }
check() { if eval "$2"; then echo "ok   $1"; pass=$((pass + 1)); else echo "FAIL $1"; fail=$((fail + 1)); fi; }
unset FAKE_HOST
# A real shard's env reaches the tests it runs locally (a lander exports SHARD_RESERVE, SHARD_MIN_CAPACITY, LANDER_CONFIG):
# this fake fleet starts from none of them.
unset $(compgen -v | grep -E '^(SHARD|LANDER)_')
mkdir -p "$S/bin" "$S/hosts" "$S/tree" "$S/hosts/wsl-box@wsl-box" "$S/hosts/me@build-box"
mkdir -p "$S/tree/tooling/land-shard" && cp "$(dirname "$SU")/gate-clock.sh" "$S/tree/tooling/land-shard/"
export FAKE_ROOT=$S SHARD_HOSTS_FILE=$S/hosts.tsv SHARD_DURATIONS=$S/results.json SHARD_REMOTE_ROOT=fleet/ci SHARD_PNPM=$S/bin/pnpm PATH=$S/bin:$PATH

printf '{"version":1,"projects":{"unit":{"files":{"a.test.ts":{"duration":40000},"b.test.ts":{"duration":9000},"c.test.ts":{"duration":9000},"d.test.ts":{"duration":9000},"e.test.ts":{"duration":9000},"f.test.ts":{"duration":5000}}}}}' >"$S/results.json"
export FAKE_FILES="a.test.ts b.test.ts c.test.ts d.test.ts e.test.ts f.test.ts"
printf 'me local 22 10 4 4.8\neve wsl-box@wsl-box 2222 16 2 1.2\nbuild-box me@build-box 22 12 2 1.0\n' >"$S/hosts.tsv"
for h in wsl-box@wsl-box me@build-box; do echo 1 >"$S/hosts/$h/load"; done
echo wsl-box >"$S/hosts/wsl-box@wsl-box/name"; echo build-box >"$S/hosts/me@build-box/name"

cat >"$S/bin/ssh" <<'EOF'
#!/usr/bin/env bash
while [ $# -gt 0 ]; do case $1 in -n) shift ;; -o | -p) shift 2 ;; *) break ;; esac; done
target=$1; shift; home=$FAKE_ROOT/hosts/$target
[ -f "$home/load" ] || exit 255
case "$*" in *loadavg*) [ -f "$home/free-after" ] && { n=$(($(cat "$home/free-after") - 1)); echo $n >"$home/free-after"; [ $n -le 0 ] && echo 0 >"$home/landing"; }
  echo "$(cat "$home/load") 8000 0 $(cat "$home/landing" 2>/dev/null || echo 0)"; exit 0 ;; esac
cmd=$(printf '%s' "$*" | sed -E 's/(^|[; ])timeout [0-9]+ /\1/g')
cd "$home" && FAKE_HOST=$(cat "$home/name" 2>/dev/null || basename "$home") PATH=$FAKE_ROOT/bin:$PATH bash -c "pnpm() { \"\$FAKE_ROOT/bin/pnpm\" \"\$@\"; }; $cmd"
EOF
cat >"$S/bin/rsync" <<'EOF'
#!/usr/bin/env bash
args=(); while [ $# -gt 0 ]; do case $1 in -e | --exclude) shift 2 ;; -*) shift ;; *) args+=("$1"); shift ;; esac; done
src=${args[0]}; dest=${args[1]}
case $dest in *:*) t=${dest%%:*}; [ -f "$FAKE_ROOT/hosts/$t/load" ] || exit 255; dest=$FAKE_ROOT/hosts/$t/${dest#*:} ;; esac
if [ -d "$src" ]; then mkdir -p "$dest"; cp -Rf "$src"/. "$dest"/
elif [ "${dest%/}" != "$dest" ]; then mkdir -p "$dest"; cp -f "$src" "$dest"
else mkdir -p "$(dirname "$dest")"; cp -f "$src" "$dest"; fi
EOF
cat >"$S/bin/timeout" <<'EOF'
#!/usr/bin/env bash
shift; exec "$@"
EOF
cat >"$S/bin/pnpm" <<'EOF'
#!/usr/bin/env bash
[ "$1" = install ] && exit 0
host=${FAKE_HOST:-local}
if [ "$1" = exec ] && [ "$2" = vitest ] && [ "$3" = list ]; then
  json=""; for a in "$@"; do case $a in --json=*) json=${a#--json=} ;; esac; done
  node -e 'const files=process.argv[1].split(" ").filter(Boolean).map((f)=>({file:process.cwd()+"/"+f}));process.stdout.write(JSON.stringify(files))' "$FAKE_FILES" >"$json"
  exit 0
fi
files=(); for a in "$@"; do case $a in *.test.ts) files+=("$a") ;; esac; done
echo "$host ${files[*]}" >>"$FAKE_ROOT/calls"
echo "$host ${VITEST_FS_MODULE_CACHE:-on}" >>"$FAKE_ROOT/calls.cache"
case " $* " in *" --pool"*) echo "$host" >>"$FAKE_ROOT/calls.pool" ;; esac
echo "$host ${NOTRECODE_YIELD_TO_GATE:-no}" >>"$FAKE_ROOT/calls.yield"
[ -e "$FAKE_ROOT/dies-$host" ] && { echo "Killed"; exit 137; }
# A landing that starts meanwhile takes its lock the way land-git.sh does.
[ -e "$FAKE_ROOT/gate-starts" ] && mkdir "$NOTRECODE_YIELD_TO_GATE" 2>/dev/null && echo "taken beside ${#files[@]}" >>"$FAKE_ROOT/gate-starts"
[ -e "$FAKE_ROOT/hangs" ] && { echo " ✓ |unit| ${files[0]} (1 test) 3ms"; sleep 60; }
[ -e "$FAKE_ROOT/lasts" ] && sleep 1.2
red=0
for f in "${files[@]}"; do
  if grep -qxF "$host $f" "$FAKE_ROOT/rules" 2>/dev/null; then echo " FAIL  |unit| $f > it works"; red=$((red + 1)); else echo " ✓ |unit| $f (1 test) 3ms"; fi
done
echo " Test Files  $red failed | $((${#files[@]} - red)) passed (${#files[@]})"
[ "$red" = 0 ]
EOF
chmod +x "$S/bin/"*
: >"$S/rules"
runs() { awk 'NF > 1 { for (i = 2; i <= NF; i++) print $i }' "$S/calls"; }

if part capacity; then
mv "$S/hosts/wsl-box@wsl-box/load" "$S/wsl-box.load"
out=$S/run1; : >"$S/calls"; SHARD_RESERVE=me node "$SU" "$S/tree" "$out" >/dev/null 2>&1; rc=$?
check "one shard host unreachable, still complete: exit 0, every file ran once" '[ "$rc" = 0 ] && [ "$(runs | sort | uniq -c | awk "\$1 != 1" | wc -l)" -eq 0 ] && [ "$(runs | sort -u | wc -l)" -eq 6 ]'
check "the reserve lander took its share, and the note says why" 'grep -q "^local " "$S/calls" && grep -q "me reserve taken" "$out/shards.note"'
out=$S/run2; : >"$S/calls"; SHARD_RESERVE=me SHARD_MIN_CAPACITY=2 node "$SU" "$S/tree" "$out" >/dev/null 2>&1; rc=$?
check "enough capacity elsewhere: the reserve runs nothing" '[ "$rc" = 0 ] && ! grep -q "^local " "$S/calls" && grep -q "me reserve;" "$out/shards.note" && [ "$(runs | sort -u | wc -l)" -eq 6 ]'
# A host the fleet file caps at one worker (eve, 2026-12-22: crashed three times under load) runs one, never two:
# before, it was skipped as under two workers and the low-capacity fallback took it back at 2w.
mv "$S/wsl-box.load" "$S/hosts/wsl-box@wsl-box/load"
printf 'eve wsl-box@wsl-box 2222 16 1 1.0\nbuild-box me@build-box 22 12 2 1.0\n' >"$S/hosts.tsv"
out=$S/run3; : >"$S/calls"; node "$SU" "$S/tree" "$out" >/dev/null 2>&1; rc=$?
check "a one-worker host runs at 1w, never taken back at 2w" '[ "$rc" = 0 ] && grep -q " eve 1w " "$out/shards.note" && ! grep -q "eve 2w\|eve taken back" "$out/shards.note"'
# A host gating its own landing is no shard for another lander's gate (2026-12-22: m1's shards on cascade while cascade
# gated 2898+2899 put its floor at 218 s), not even when the rest of the fleet is under the minimum capacity.
printf 'eve wsl-box@wsl-box 2222 16 2 1.0\nbuild-box me@build-box 22 12 2 1.0\n' >"$S/hosts.tsv"
echo 1 >"$S/hosts/me@build-box/landing"
out=$S/run4; : >"$S/calls"; SHARD_MIN_CAPACITY=2 node "$SU" "$S/tree" "$out" >/dev/null 2>&1; rc=$?
check "a host running its own gate gets no files, and the note says landing" '[ "$rc" = 0 ] && ! grep -q "^build-box " "$S/calls" && grep -q "build-box left alone (landing, " "$out/shards.note" && [ "$(runs | sort -u | wc -l)" -eq 6 ]'
out=$S/run5; : >"$S/calls"; node "$SU" "$S/tree" "$out" >/dev/null 2>&1; rc=$?
check "under the minimum capacity the landing host is left alone, the run goes smaller" '[ "$rc" = 0 ] && ! grep -q "^build-box " "$S/calls" && grep -q "build-box left alone (landing, 2w left)" "$out/shards.note" && [ "$(runs | sort -u | wc -l)" -eq 6 ]'
# No other host at all: the run waits for that gate to end (bounded), never fails at once and never hangs.
printf 'build-box me@build-box 22 12 2 1.0\n' >"$S/hosts.tsv"
echo 3 >"$S/hosts/me@build-box/free-after"
out=$S/run6; : >"$S/calls"; SHARD_LANDING_POLL=0.2 SHARD_LANDING_WAIT=20 node "$SU" "$S/tree" "$out" >/dev/null 2>&1; rc=$?
check "the only host landing: the run waits for its gate, then runs there" '[ "$rc" = 0 ] && grep -q "build-box left alone (landing, 0w left)" "$out/shards.note" && grep -q "build-box free after [0-9]*s at 2w" "$out/shards.note" && [ "$(runs | sort -u | wc -l)" -eq 6 ]'
rm -f "$S/hosts/me@build-box/free-after"; echo 1 >"$S/hosts/me@build-box/landing"
out=$S/run7; : >"$S/calls"; start=$(date +%s)
SHARD_LANDING_POLL=0.2 SHARD_LANDING_WAIT=1 node "$SU" "$S/tree" "$out" >/dev/null 2>&1; rc=$?; took=$(($(date +%s) - start))
check "a gate that outlasts the wait: rc 75 (host failure, no red) after the bound, note says it waited" '[ "$rc" = 75 ] && [ "$took" -ge 1 ] && [ "$took" -lt 15 ] && grep -q "waited [0-9]*s for a landing gate to end" "$out/shards.note" && [ ! -s "$S/calls" ]'

check "a gate reads Vitest's module cache on every host" '[ -s "$S/calls.cache" ] && ! grep -qv " on$" "$S/calls.cache"'
check "a gate's own shards never give way to a gate" '[ -s "$S/calls.yield" ] && ! grep -qv " no$" "$S/calls.yield"'

fi
echo "pass=$pass fail=$fail"
[ "$fail" = 0 ]
