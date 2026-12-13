#!/usr/bin/env bash
set -euo pipefail
umask 077

cache=${XDG_CACHE_HOME:-"$HOME/.cache"}/notrecode/test-remote
mkdir -p -- "$cache"
export CI=1
lock_hash=$(sha256sum pnpm-lock.yaml)
lock_hash=${lock_hash%% *}
# Reusing pnpm's linked layout is safe only for the same toolchain, lockfile and workspace manifests.
fingerprint=$(
  {
    printf '%s\n' "$lock_hash" "$(node -p 'process.version + process.platform + process.arch')" "$(pnpm --version)"
    sha256sum pnpm-workspace.yaml
    find . -name node_modules -prune -o -type f -name package.json -print0 | sort -z | xargs -0 sha256sum
  } | sha256sum
)
archive=$cache/modules-${fingerprint%% *}.tar
exec 9>"$cache/dependencies.lock"
flock 9
# A build killed before its `mv` leaves the temporary archive behind, and nothing else ever collects it. Prune the stale
# ones under this lock, and only them: a direct regular file named exactly `install.` plus the eight characters `mktemp`
# writes, older than twelve hours so a live build keeps its own, never through a symlink, and never outside this cache.
find "$cache" -maxdepth 1 -type f -name 'install.????????' -mmin +720 -delete
if [[ -f "$archive" ]]; then
  printf '[remote] node_modules cache hit (%s)\n' "${lock_hash:0:12}"
  tar -xf "$archive"
  # The tree was built in an earlier run's folder: point pnpm's workspace state here, or the first pnpm a test spawns
  # reinstalls the whole tree under the running files (see workspace-state.ts).
  state=node_modules/.pnpm-workspace-state-v1.json
  if [[ -f $state ]]; then
    node tooling/test-remote/workspace-state.ts "$(pwd -P)" <"$state" >"$state.next"
    mv -- "$state.next" "$state"
  fi
else
  printf '[remote] node_modules cache miss (%s)\n' "${lock_hash:0:12}"
  pnpm install --frozen-lockfile --prefer-offline --store-dir "$cache/store"
  pending=$(mktemp -- "$cache/install.XXXXXXXX")
  trap 'rm -f -- "$pending"' EXIT
  find . -type d -name node_modules -prune -print0 | tar -cf "$pending" --null -T -
  mv -- "$pending" "$archive"
  trap - EXIT
  # Keep just the newest complete linked tree. The pnpm store still deduplicates downloads across lockfiles.
  for previous in "$cache"/modules-*.tar; do
    if [[ "$previous" != "$archive" ]]; then rm -f -- "$previous"; fi
  done
fi
exec 9>&-

project=$1
shift
# Every run starts its own fleet worker here, whichever machine sent it, so only a lock on this host counts them: hold
# one of NOTRECODE_TEST_REMOTE_SLOTS slot locks for the whole run (fd 8 survives the exec below), or wait for one.
slots=${NOTRECODE_TEST_REMOTE_SLOTS:-2}
held=0
for slot in $(seq 1 "$slots"); do
  exec 8>"$cache/slot-$slot"
  if flock -n 8; then
    held=1
    break
  fi
  exec 8>&-
done
if [[ $held = 0 ]]; then
  printf '[remote] %s runs already on this host, waiting for a slot\n' "$slots" >&2
  exec 8>"$cache/slot-$(($$ % slots + 1))"
  flock 8
fi
if [[ $project = typecheck ]]; then
  # The snapshot carries no history, so there is no change to narrow to: the whole repository, as CI runs it.
  run=(node tooling/typecheck/main.ts --all)
else
  run=(node node_modules/vitest/vitest.mjs run --project "$project" --maxWorkers=2 "$@")
fi
# Hold this machine awake while the shard runs. The tool that does it is argv, not a shell string, so worker.ts builds the
# prefix and this shell reads its words NUL-separated and runs them in front of vitest. Nothing watches a pid and nothing
# sets a timer: the hold lasts exactly as long as the shard, and the cancel that kills the shard's process group takes the
# inhibitor with it.
# A refused inhibitor exits without running what it wraps, so ask for the same lock once before the shard: over SSH with
# no logind session polkit answers "Access denied", and then the shard runs without the hold instead of failing.
inhibit=$(command -v systemd-inhibit || true)
refused=
if [[ -n $inhibit ]] && ! "$inhibit" --what=sleep:idle --mode=block true 2>/dev/null; then refused=refused; fi
keep_awake=()
mapfile -d '' -t keep_awake < <(node tooling/test-remote/worker.ts keep-awake \
  "$inhibit" "$(command -v caffeinate || true)" $refused)
exec "${keep_awake[@]}" "${run[@]}"
