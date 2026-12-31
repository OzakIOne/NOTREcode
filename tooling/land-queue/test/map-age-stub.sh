#!/usr/bin/env bash
# map-age-stub.sh [<land-git.sh>]: a gate's verdict names a test map no run adds to any more (2026-12-13: the map
# froze on Dec 8 and five days of gates ran 221 unrecorded unit files without a word). Runs the real `map_age_note`
# against a fake checkout. Pass a path to check an older lander: against the script before the clause every case fails.
set -u
LG=${1:-$(cd "$(dirname "$0")/.." && pwd)/land-git.sh}
SETUPDIR=$(cd "$(dirname "$0")/.." && pwd)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
pass=0 fail=0
check() { if eval "$2"; then echo "ok   $1"; pass=$((pass + 1)); else echo "FAIL $1"; fail=$((fail + 1)); fi; }
export HOME=$T GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
export W=$T/work
git init -q -b main "$W" && cd "$W" || exit 1
printf 'base\n' >README && git add -A && git commit -qm 'recorded run'
RECORD=$(git rev-parse HEAD)
for i in $(seq 1 3); do printf '%s\n' "$i" >>README && git commit -qam "landing $i"; done
git update-ref refs/remotes/origin/main "$(git rev-parse HEAD)"
node "$SETUPDIR/setup-lander.ts" --config "$T/conf/lander.conf" --clone "$W" --wt "$T/x/wt" --main-wt "$T/x/main" \
  --gates "$T/x/gates" --gate-logs "$T/x/logs" --test-map "$T/x/map" --known-reds "$T/x/known-reds.txt" --flakes "$T/x/flakes.txt" \
  --gates-file "$T/x/gates.jsonl" --shard-hosts "$T/x/hosts.tsv" >/dev/null
export LANDER_CONFIG=$T/conf/lander.conf
mkdir -p "$T/x/map" "$T/x/gates"
note() { LAND_SOURCE_ONLY=1 LAND_W=$W LAND_G=$T/x/gates LAND_MAP_STALE=${1:-20} bash -c '. "$1"; map_age_note' _ "$LG" 2>"$T/err"; }

printf '%s\n' "$RECORD" >"$T/x/map/sha"
check "a map within the threshold adds nothing" '[ -z "$(note 20)" ]'
check "a map past the threshold names how far behind main it is" '[[ "$(note 2)" == "; test map 3 commits behind main (${RECORD:0:12}, "*") and no run was added to it for a day" ]]'
printf '%s000\n' "$(date +%s)" >"$T/x/map/folded"
check "a map a run was just folded into adds nothing, however old its sha" '[ -z "$(note 2)" ]'
printf '%s\n' 0123456789abcdef0123456789abcdef01234567 >"$T/x/map/sha"
check "a sha the clone does not know is named" '[[ "$(note 20)" == "; test map sha 0123456789ab is not in this clone"* ]]'
rm -f "$T/x/map/sha"
check "a map with no sha is named" '[[ "$(note 20)" == "; test map has no sha"* ]]'
[ "${STUB_DEBUG:-0}" = 1 ] && { echo "--- err"; cat "$T/err"; }
echo "pass=$pass fail=$fail"
[ "$fail" = 0 ]
