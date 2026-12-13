#!/usr/bin/env bash
# land-git-batch-stub.sh [<land-git.sh>]: stages two fleet branches that each raised the same size budget against main
# alone through the lander's own `stage` (sourced with LAND_SOURCE_ONLY=1, in a scratch HOME with a bare origin); both
# also append to the generated research index. The batch must keep both lines, ask for the budget step and one regen
# once, instead of refusing the second as CONFLICTS.
set -u
LG=${1:-$(cd "$(dirname "$0")/../.." && pwd)/land-queue/land-git.sh}
LG=$(cd "$(dirname "$LG")" && pwd)/$(basename "$LG")
S=$(mktemp -d "${TMPDIR:-/tmp}/land-git-budgets.XXXXXX"); trap 'rm -rf "$S"' EXIT
pass=0 fail=0
check() { if eval "$2"; then echo "ok   $1"; pass=$((pass + 1)); else echo "FAIL $1"; fail=$((fail + 1)); fi; }
export HOME=$S GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
git init -q --bare "$S/origin.git"
git init -q -b main "$S/seed" && cd "$S/seed" || exit 1
mkdir -p apps/web/src plugins/a plugins/b research plans tooling/land-line; echo "# Research" >research/README.md
printf '# Deferred\n\n| id | what |\n| -- | ---- |\n' >plans/31-deferred.md
cat >tooling/land-line/merge-tool.ts <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
const [, , base, main, line, output] = process.argv
const merged = readFileSync(main, 'utf8').split('\n')
for (const row of readFileSync(line, 'utf8').split('\n')) if (!merged.includes(row)) merged.push(row)
writeFileSync(output, merged.join('\n'))
JS
printf 'export const budget = {\n  entryGzipBytes: 100_000,\n  initialGzipBytes: 200_000,\n}\n' >apps/web/src/bundle-size.ts
echo a >plugins/a/x.ts; echo b >plugins/b/x.ts
git add -A && git commit -qm base && git remote add origin "$S/origin.git" && git push -q origin main
for b in a b; do
  git checkout -q -b "$b" main
  echo "$b changed" >"plugins/$b/x.ts"; echo "- note $b" >>research/README.md
  printf '| d3%s | row added by %s |\n' "$b" "$b" >>plans/31-deferred.md; git commit -qam "feat: $b"
  n=$([ "$b" = a ] && echo 120_000 || echo 110_000)
  sed -i.bak "s/entryGzipBytes: 100_000/entryGzipBytes: $n/" apps/web/src/bundle-size.ts && rm -f apps/web/src/bundle-size.ts.bak
  git commit -qam "build: size budgets for $b"; git push -q origin "$b"
done
mkdir -p "$S/elsewhere" && git clone -q "$S/origin.git" "$S/elsewhere/clone"
bash "$(dirname "$LG")/setup-lander.sh" --config "$S/lander.conf" --clone "$S/elsewhere/clone" --wt "$S/wt" --main-wt "$S/elsewhere/main" \
  --gates "$S/elsewhere/gates" --gate-logs "$S/elsewhere/logs" --test-map "$S/elsewhere/map" --known-reds "$S/elsewhere/kr.txt" \
  --flakes "$S/elsewhere/flakes.txt" --gates-file "$S/elsewhere/gates.jsonl" --shard-hosts "$S/elsewhere/hosts.tsv" >/dev/null
export LANDER_CONFIG=$S/lander.conf
cd "$S/elsewhere/clone" || exit 1
out=$(LAND_SOURCE_ONLY=1 LAND_W="$S/wt" bash -c ". '$LG'; stage a b; echo MEMBERS=\${MEMBERS[*]} BUDGETS=\$BUDGETS REGEN=\$REGEN; git -C '$S/wt' show HEAD:apps/web/src/bundle-size.ts" 2>&1)
check "both lines stay in the batch" 'echo "$out" | grep -q "MEMBERS=a b"'
check "no CONFLICTS verdict for the second line" '! echo "$out" | grep -q CONFLICTS'
check "both lines regenerated the research index: no conflict, one regen" 'echo "$out" | grep -q "REGEN=1"'
check "the batch asks for the budget step once" 'echo "$out" | grep -q "BUDGETS=1"'
check "the staged tree takes main's budget; set-budgets measures the rest" 'echo "$out" | grep -q "entryGzipBytes: 120_000"'
[ "${STUB_DEBUG:-0}" = 1 ] && echo "$out"
echo "pass=$pass fail=$fail"
[ "$fail" = 0 ]
