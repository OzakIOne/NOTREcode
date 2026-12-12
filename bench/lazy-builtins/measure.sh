#!/usr/bin/env bash
# Per-plugin boot cost of a bundled `mao` one-shot (NOTRECODE_BOOT_TRACE=1), on a scratch home. Run from the repo root:
#   bash bench/lazy-builtins/measure.sh [runs=3] [out-dir=<scratch>]
# Prints, per command: wall ms per run, and the median `plugin resolve` / `plugin setup` row per plugin id.
set -euo pipefail
runs="${1:-3}"
work="$(mktemp -d "${TMPDIR:-/tmp}/lazy-builtins.XXXXXX")"
trap 'rm -rf "$work"' EXIT
out="${2:-$work/build}"
if [ ! -f "$out/mao.mjs" ]; then node apps/cli/build.ts --no-binaries --no-web --out-dir "$out" >/dev/null; fi
export NOTRECODE_HOME="$work/home" NOTRECODE_PROJECT="$work/project"
mkdir -p "$NOTRECODE_HOME" "$NOTRECODE_PROJECT"
cd "$NOTRECODE_PROJECT"
mao() { node "$out/mao.mjs" "$@"; }
mao --help >/dev/null 2>&1 || true
mao threads list --json >/dev/null 2>&1 || true
measure() {
  local label="$1"; shift
  local traces="$work/trace-$label"; mkdir -p "$traces"
  for i in $(seq 1 "$runs"); do
    local start end rc
    start=$(date +%s%N)
    rc=0; NOTRECODE_BOOT_TRACE=1 mao "$@" >/dev/null 2>"$traces/$i.txt" || rc=$?
    end=$(date +%s%N)
    echo "$label run $i: $(( (end - start) / 1000000 )) ms exit $rc"
  done
  echo "--- $label: phases (median over $runs runs, ms)"
  cat "$traces"/*.txt | awk '
    /^  / {
      key=""; for (i=1;i<=NF;i++) { if ($i ~ /^[0-9.]+$/) { ms=$i; continue } ; key=key (key=="" ? "" : " ") $i }
      v[key]=v[key] " " ms
    }
    END { for (k in v) { n=split(v[k], a, " "); asort(a); print a[int((n+1)/2)] "\t" k } }' | sort -rn | head -"${ROWS:-60}"
}
measure config-get config get --json
measure threads-list threads list --json
measure threads-new threads new --json
measure config-set config set approvals.mode ask
measure status status
