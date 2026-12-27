#!/usr/bin/env bash
# stacked-batch-stub.sh [<land-git.sh>|-] [<part>...]: a line stacked on another line of its batch stages only its own commits (2026-12-23: 3199-3202
# were one linear stack, 3201 and 3202 were thrown out as conflicting with 3200, which they contained, and gated again).
# The real stage() runs on a stack of four that edits one file in every commit. All four are members of one batch, so one
# gate and one push take them. Lines that do conflict still split.
# The parts share nothing, so the test runs them side by side; without one all run. One process answers a stub's lander
# calls (warm-lander.sh).
set -u
PARTS=" ${*:2} "; want() { [ "$PARTS" = "  " ] || case "$PARTS" in *" $1 "*) ;; *) return 1 ;; esac; }
Q=$(cd "$(dirname "$0")/.." && pwd); LG=${1:--}; [ "$LG" = - ] && LG=$Q/land-git.sh
export REAL_NODE; REAL_NODE=$(command -v node)
. "$Q/test/warm-lander.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
pass=0 fail=0
check() { if eval "$2"; then echo "ok   $1"; pass=$((pass + 1)); else echo "FAIL $1"; fail=$((fail + 1)); fi; }
export HOME=$T GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
git init -q --bare "$T/origin.git"
git init -q -b main "$T/dev" && cd "$T/dev" || exit 1
git remote add origin "$T/origin.git"
mkdir src; echo 0 >src/stack.ts; echo 0 >src/other.ts; echo 0 >pnpm-lock.yaml
git add -A && git commit -qm base && git push -q origin main
commit() { git add -A && git commit -qm "$1"; } # commit <message>
# One stack: every commit rewrites the same line, line s1 has two of them and the lockfile.
git checkout -q -b s1; echo 1a >src/stack.ts; commit s1a; echo 1b >src/stack.ts; echo 1 >pnpm-lock.yaml; commit s1b
for n in 2 3 4; do git checkout -q -b "s$n"; echo "$n" >src/stack.ts; echo t >"src/s$n.test.ts"; commit "s$n"; done
# Two lines from main that edit the stack's file and each other's.
git checkout -q main && git checkout -q -b clash; echo clash >src/stack.ts; commit clash
git checkout -q main && git checkout -q -b apart; echo apart >src/other.ts; commit apart
# The same change as another line's, under another name: git replays nothing for the second of them.
git checkout -q main && git checkout -q -b twin; echo apart >src/other.ts; commit twin
git push -q origin s1 s2 s3 s4 clash apart twin
git clone -q "$T/origin.git" "$T/clone"
warm_lander_start "$T/lander" || exit 1
(warm_lander "$Q/setup-lander.ts" --config "$T/conf/lander.conf" --clone "$T/clone" --wt "$T/x/wt" --main-wt "$T/x/main" \
  --gates "$T/gates" --gate-logs "$T/logs" --test-map "$T/x/map" --known-reds "$T/x/known-reds.txt" --flakes "$T/x/flakes.txt" \
  --gates-file "$T/x/gates.jsonl" --shard-hosts "$T/x/hosts.tsv") >/dev/null || exit 1
export LANDER_CONFIG=$T/conf/lander.conf
mkdir -p "$T/bin"; fake_timeout "$T/bin" "$LG" || exit 1; export PATH=$T/bin:$PATH
W=$T/x/wt
stage_lines() { # stage_lines <branch>... → the verdicts stage printed, then what it left for the gate
  LAND_SOURCE_ONLY=1 LAND_W=$W LAND_G=$T/gates bash -c '. "$1"; . "$WARM_LANDER_TEST/warm-lander.sh"; lander_quick; shift; stage "$@"; echo "MEMBERS ${MEMBERS[*]}"; echo "TESTS$TESTS"; echo "LOCKFILE $LOCKFILE"' _ "$LG" "$@" 2>&1 9>&-
}
staged() { git -C "$W" log --reverse --format=%s origin/main..HEAD | paste -sd' ' -; }
if want stack; then
out=$(stage_lines s1 s2 s3 s4)
check "a linear stack of four is one batch, one gate" 'echo "$out" | grep -qx "MEMBERS s1 s2 s3 s4"'
check "no line of it conflicts" '! echo "$out" | grep -q CONFLICT'
check "it lands once: every commit is staged one time, in order" '[ "$(staged)" = "s1a s1b s2 s3 s4" ]'
check "on an unmoved main the staged tip is the stack's tip itself" '[ "$(git -C "$W" rev-parse HEAD)" = "$(git rev-parse s4)" ]'
check "each test file is named once" 'echo "$out" | grep -qx "TESTS src/s2.test.ts src/s3.test.ts src/s4.test.ts"'
check "a lockfile only the first line changed is not rebuilt" 'echo "$out" | grep -qx "LOCKFILE 0"'
fi

if want between; then
out=$(stage_lines s1 apart s3)
check "another line between two of a stack changes nothing" 'echo "$out" | grep -qx "MEMBERS s1 apart s3" && [ "$(staged)" = "s1a s1b apart s2 s3" ]'
out=$(stage_lines s3 s1)
check "a line a staged one already contains is a member with nothing to replay" 'echo "$out" | grep -qx "MEMBERS s3 s1" && [ "$(staged)" = "s1a s1b s2 s3" ]'
fi

if want clash; then
out=$(stage_lines s1 s2 clash)
check "a line that does conflict with the stack is still thrown out, and the stack stays" 'echo "$out" | grep -q "^VERDICT agent-imp-clash PEER_CONFLICT src/stack.ts" && echo "$out" | grep -qx "MEMBERS s1 s2"'
out=$(stage_lines clash s1 s2)
check "a stack behind a line it conflicts with is thrown out whole" '[ "$(echo "$out" | grep -c PEER_CONFLICT)" = 2 ] && echo "$out" | grep -qx "MEMBERS clash"'
fi

# land_lines <shell> <branch>...: the real land() over the real stage(), with gates() green, after <shell>
land_lines() {
  local setup=$1; shift; rm -f "$T/calls"
  SETUP=$setup CALLS=$T/calls LAND_SOURCE_ONLY=1 LAND_W=$W LAND_G=$T/gates bash -c '. "$1"; . "$WARM_LANDER_TEST/warm-lander.sh"; lander_quick; shift
    eval "real_$(declare -f lander)"
    GATETIME=gate TESTNOTE="" FRAMESNOTE=""; gates() { :; }
    keep_gate_logs() { :; }; gate_record() { :; }
    eval "$SETUP"; land "$@"' _ "$LG" "$@" 2>&1 9>&-
}
says() { echo "$out" | grep -q "^VERDICT agent-imp-$1 $2"; }
if want lost; then
# 2026-12-23: the command that puts the change ids back died, nothing was staged for the line, the next one was replayed
# without it, and both were called landed.
dead='lander() { if [ "$1" = carry-change-ids ] && [ "$4" = apart ]; then echo x >>"$CALLS"; [ "$(grep -c . "$CALLS")" -gt "$TIMES" ] || return 137; fi; real_lander "$@"; }'
out=$(TIMES=9 land_lines "$dead" apart s1)
check "a line whose change-id step died twice is the host's, by name, never landed" 'says apart "HOST_FAILED lander carry-change-ids died" && ! says apart READY && [ "$(grep -c . "$T/calls")" = 2 ]'
check "and the other line of the batch lands without it" 'says s1 READY && [ "$(staged)" = "s1a s1b" ] && echo "$out" | grep -q "^LANDED direct $(git -C "$W" rev-parse HEAD)$"'
out=$(TIMES=1 land_lines "$dead" apart s1)
check "answered the second time, both land" 'says apart READY && says s1 READY && [ "$(staged)" = "apart s1a s1b" ]'
# Whatever the cause, a tip that lacks a commit of its batch is not pushed.
out=$(land_lines 'lander() { if [ "$1" = carry-change-ids ] && [ "$4" = apart ]; then echo "$2"; else real_lander "$@"; fi; }' apart s1)
check "a line lost by an answer that was wrong stops the push, by name" '! echo "$out" | grep -q "^LANDED\|READY" && says apart "HOST_FAILED lost line: 1 commit(s) of apart " && says s1 "HOST_FAILED lost line: 1 commit(s) of apart "'
out=$(land_lines 'gates() { git checkout -q -B _lander HEAD~1; }' apart s1)
check "so does one commit of a line lost while the gate ran" '! echo "$out" | grep -q "^LANDED\|READY" && says s1 "HOST_FAILED lost line: 1 commit(s) of s1 .*s1b"'
out=$(LAND_PRECHECK=1 land_lines 'gates() { git checkout -q -B _lander HEAD~1; }' s1)
check "a precheck does not pass such a line either" '! echo "$out" | grep -q "PRECHECK OK" && says s1 "HOST_FAILED lost line"'
fi

if want kept; then
out=$(land_lines '' s3 s1)
check "a line another one contains lands with it" 'says s3 READY && says s1 READY && echo "$out" | grep -q "^LANDED "'
out=$(land_lines '' apart twin)
check "a line whose change the batch already has is not a lost one" 'says apart READY && says twin READY && [ "$(staged)" = apart ]'
out=$(LAND_WORK_ITEMS="apart=3kq7m2xd" land_lines 'gates() { git commit -q --allow-empty -m "chore(derived): x"; }' apart s2)
check "nor is one with a work stamp, or with a commit of the gate on top" 'git -C "$W" log --format=%B origin/main..HEAD | grep -qx "Work-Item: 3kq7m2xd" && says apart READY && says s2 READY && [ "$(staged)" = "apart s1a s1b s2 chore(derived): x" ]'
fi

if want merge; then
# The merge resolves the file differently from both parents. A repair follows it.
git checkout -q -b merged main
git merge -q --no-ff --no-commit s2 || exit 1
echo resolved >src/stack.ts; commit resolved
merge=$(git rev-parse HEAD)
git branch exact
echo fix >repair; commit repair
tip=$(git rev-parse HEAD)
git branch swapped "$(git commit-tree HEAD^{tree} -p s2 -p main -m swapped)"
git push -q origin merged exact swapped
out=$(land_lines 'carry_change_ids() { return 1; }' exact)
check "a merge keeps its sha without carrying change ids" 'says exact READY && echo "$out" | grep -qx "LANDED direct $merge"'
out=$(land_lines '' merged)
check "the resolved tree and its repair reach the push unchanged" 'echo "$out" | grep -qx "LANDED direct $tip" && git -C "$W" merge-base --is-ancestor "$merge" HEAD && [ "$(cat "$W/src/stack.ts")" = resolved ]'
check "main counts the merge and repair, and sees the resolution" '[ "$(git rev-list --first-parent --count main..merged)" = 2 ] && git diff-tree --diff-merges=first-parent --no-commit-id --name-only -r exact | grep -qx src/stack.ts'
check "reverting the repair and merge against first parents restores main" '(git checkout -q --detach merged && git revert --no-edit -m 1 merged && git revert --no-edit -m 1 exact && git diff --quiet main HEAD)'
out=$(land_lines '' swapped)
check "main as the second parent is refused" 'says swapped "CONFLICTS .*$(git rev-parse swapped).*$(git rev-parse main)"'
out=$(land_lines '' apart merged)
check "a merge waits behind a peer while the ordinary line stages" 'says merged PEER_CONFLICT && says apart READY && [ "$(staged)" = apart ]'
out=$(LAND_STACK_BASE=$(git rev-parse apart) land_lines '' merged)
check "a merge drops a speculative base" 'echo "$out" | grep -q "^UNSTACKED " && echo "$out" | grep -qx "LANDED direct $tip"'
out=$(land_lines 'gates() { git checkout -q -B _lander origin/s2; }' exact)
check "keeping every non-merge commit without the merge stops the push" 'says exact "HOST_FAILED .*merge" && ! echo "$out" | grep -q "^LANDED "'
git checkout -q main; echo moved >advance; commit advance; git push -q origin main
out=$(land_lines '' merged)
check "moved main names the merge and the new required first parent" 'says merged "CONFLICTS .*$merge.*$(git rev-parse main)" && ! says merged READY'
fi

if want moved; then
# Main moves under the stack: every commit is rewritten, still once.
git checkout -q main; echo moved >README.md; commit moved; git push -q origin main
out=$(stage_lines s1 s2 s3 s4)
check "after main moved the stack is still one batch, each commit once" 'echo "$out" | grep -qx "MEMBERS s1 s2 s3 s4" && [ "$(staged)" = "s1a s1b s2 s3 s4" ] && [ "$(cat "$W/src/stack.ts")" = 4 ]'
out=$(land_lines '' s2 apart)
check "a rewritten commit is still its line's own" 'says s2 READY && says apart READY && [ "$(staged)" = "s1a s1b s2 apart" ]'
fi

echo "pass=$pass fail=$fail"
[ "$fail" = 0 ]
