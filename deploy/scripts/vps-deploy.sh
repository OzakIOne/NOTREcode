#!/usr/bin/env bash
# Ships the repo to a VPS over SSH and (re)starts the systemd unit. Needs Node >= 24.11 and pnpm on the host.
# Environment: NOTRECODE_VPS_HOST=user@host (required), NOTRECODE_VPS_PORT=7340 (the server.port in the installation config).
# `--check-readiness <url>` runs the post-restart probe alone: the deploy runs it over SSH once the unit is restarted, and
# deploy/test/vps-readiness.test.ts runs it here against a local responder.
set -euo pipefail

unit=maocode-threads
# One probe a second, twenty times: a unit that has not answered in twenty seconds is not going to.
readiness_attempts=20

# Bounded: probes the service's own `/health` once a second until it answers 200, and on exhaustion prints the unit's
# journal and fails. Only 200 counts: a 503 while the unit is still starting, a 404 from a build without the route and a
# refused connection are all "not up yet", never a successful deploy.
check_readiness() {
  local url="$1" attempt code
  for ((attempt = 1; attempt <= readiness_attempts; attempt++)); do
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$url" || true)"
    if [ "${code:-000}" = '200' ]; then
      echo "$unit answered 200 at $url (probe $attempt of $readiness_attempts)" >&2
      return 0
    fi
    sleep 1
  done
  echo "$unit never answered 200 at $url after $readiness_attempts probes (last status ${code:-000})" >&2
  journalctl -u "$unit" -n 50 --no-pager >&2 || true
  return 1
}

if [ "${1:-}" = '--check-readiness' ]; then
  [ -n "${2:-}" ] || { echo "usage: $0 --check-readiness <url>" >&2; exit 2; }
  check_readiness "$2" || exit 1
  exit 0
fi

host="${NOTRECODE_VPS_HOST:?set NOTRECODE_VPS_HOST=user@host}"
port="${NOTRECODE_VPS_PORT:-7340}"
root="$(cd "$(dirname "$0")/../.." && pwd)"
rsync -az --delete --exclude node_modules --exclude .jj --exclude .git --exclude '*.db' --exclude '*.db-*' --exclude dist "$root/" "$host:/opt/maocode/"
ssh "$host" "cd /opt/maocode && pnpm install --frozen-lockfile --prod=false --filter @maocode/deploy... \
  && install -m 644 deploy/scripts/maocode-threads.service /etc/systemd/system/maocode-threads.service \
  && systemctl daemon-reload && systemctl enable maocode-threads && systemctl restart maocode-threads \
  && bash deploy/scripts/vps-deploy.sh --check-readiness http://127.0.0.1:${port}/health"
