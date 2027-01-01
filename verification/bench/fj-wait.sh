#!/usr/bin/env bash
# Linux with strace, from the repository root: bash verification/bench/fj-wait.sh
# Compare identical timeout paths so startup and final log printing cancel out.
set -euo pipefail
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
export HOME="$scratch" FJ_BOOT="$scratch/boot"
job="$HOME/fleet/scratch/fj/synthetic"
mkdir -p "$job"
echo synthetic >"$FJ_BOOT"
echo "$$" >"$job/pid"
echo running >"$job/state"
touch "$job/start" "$job/log"

starts() {
  local rc=0
  strace -f -e trace=execve,execveat -o "$scratch/trace" \
    bash tooling/test-remote/job-runner.sh wait synthetic "$1" >"$scratch/out" || rc=$?
  if [[ $rc != 75 ]] || ! grep -Fxq 'synthetic: running' "$scratch/out"; then
    echo "Expected a running job and timeout 75, got $rc" >&2
    exit 1
  fi
  grep -Ec 'execve(at)?(\(| resumed>).* = 0$' "$scratch/trace"
}

once=$(starts 0)
held=$(starts 6)
echo "fj wait successful execs at timeout 0s=$once 6s=$held"
[[ $held == "$once" ]]
