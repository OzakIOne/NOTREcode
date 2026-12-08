#!/usr/bin/env bash
# usage: DSH_SESSIONS=<dsh sessions folder> bash evals/cache-expiry/run.sh [cases-file]
# Spends tokens: 4 Flash calls per case (about $0.10 per case at peak rates). The key is read with `secret get`.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
: "${DSH_SESSIONS:?set DSH_SESSIONS to the DSH sessions folder (read-only; logs are copied before decoding)}"
cases=${1:-$here/cases-2026-12-08.txt}
scratch=${SCRATCH:-$here/../../.tmp/cache-expiry}
zstd=${ZSTD:-$(command -v zstd || echo zstd)}
OPENCODE_GO_API_KEY=$(cd ~ && secret get "${OPENCODE_GO_ACCOUNT:-opencode-go-mathias}") \
  python3 "$here/quality.py" --sessions "$DSH_SESSIONS" --cases "$cases" --zstd "$zstd" --scratch "$scratch" \
  --out "$here/results/quality-$(date -u +%Y-%m-%dT%H-%M-%SZ).json" "${@:2}"
