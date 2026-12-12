#!/usr/bin/env bash
# serve-ready.sh <mao binary> <home>: start `mao serve --port 0 --json` on <home>, return once it printed its endpoints,
# then stop the process group it started (and only that one). hyperfine times this as "serve to ready"
# (apps/cli/bench/binary-size.md, startup section).
set -euo pipefail
bin="${1:?mao binary}"
home="${2:?scratch NOTRECODE_HOME}"
coproc SERVE { NOTRECODE_HOME="$home" exec setsid "$bin" serve --port 0 --json 2>/dev/null; }
pid=$SERVE_PID
ready=1
while IFS= read -r line <&"${SERVE[0]}"; do
  case $line in *'"url"'*) ready=0; break ;; esac
done
kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
wait "$pid" 2>/dev/null || true
exit $ready
