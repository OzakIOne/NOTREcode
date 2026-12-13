#!/usr/bin/env bash
# classify-stub.sh: the one list both resolvers share. Every row the land-line README names, plus the two that stopped
# the queue on 2026-12-07 (a plans row both lines added merges; a hand-edited skill reference is markdown, not a stop).
set -u
C=$(cd "$(dirname "$0")/.." && pwd)/classify.sh
pass=0 fail=0
check() { if [ "$(bash "$C" "$1")" = "$2" ]; then echo "ok   $1 → $2"; pass=$((pass + 1)); else echo "FAIL $1 → $(bash "$C" "$1") (want $2)"; fail=$((fail + 1)); fi; }
check apps/web/src/bundle-size.ts main
check packages/docklayout/test/bundle-size.ts main
check apps/web/artifacts/capture-stamps/panel-x/a.png main
check apps/web/artifacts/capture-stamps/panel-x.json main
# A pre-split line must not resurrect the flat file or call a private Python resolver.
cd "$(dirname "$C")/../.." || exit 1
check apps/web/artifacts/capture-stamps.json unhandled
check apps/cli/artifacts/render-parity/foo.txt line
check apps/tui/test/__screens__/flow-awake-80x24.txt line
check research/README.md main-regen
check tooling/ui-scenes/index.json main-regen
check packages/sdk/src/generated/operations.ts main-regen
check apps/cli/src/exposed/builtin-operations.gen.ts main-regen
check plans/31-deferred.md merge
check plans/work/README.md merge
check .agents/skills/verify-notrecode/references/feature-map.md main-regen
check apps/web/test/copy-guard.test.ts unhandled
check plugins/a/src/main.ts unhandled
echo "pass=$pass fail=$fail"
[ "$fail" = 0 ]
