# A helper's rebase copied other agents' work, 2026-12-31

Status: `OPEN` (the copies are still visible; the rule below ships with the next handover)

## Impact

A helper rebased its own change while other agents' revisions sat on top of it. jj rewrote those revisions as new
commits next to the originals, so nine changes became divergent. Nothing was lost and main was not touched. Every
agent that reads those change ids now sees two or more commits per id.

## Timeline

1. Op `b40d69971376`: the dock helper ran `jj rebase -s dde16714f2a4 -d main@origin` on its change `tskqzluq`. That
   moved the change and every descendant.
2. Op `f13c725692fd`: the helper ran `jj rebase -r dde16714f2a4 -d main@origin`. Its descendants were rewritten
   again, onto the change's old parent: new copies `eb262257` `731a3f16` `33b75620` `55ffd50c` `fb0adad7` `b33f0e8a`
   `6970191c` `870ca8da`, plus `6c492fdb` (change `usoyyvly`) on top of them.
3. The lead of that helper found the divergence and stopped the helper's history edits. The orchestrator ordered a
   cleanup limited to copies with no workspace `@`, no outside descendant and no bookmark.

## Root cause

The helper's brief allowed a rebase on its own change without checking for descendants. A rebase rewrites every
descendant, including revisions other agents built on that change. Evidence: `jj op show f13c725692fd` lists the
rewritten commits; the table is in `.tmp/divergence/2026-12-31/copies.md`.

## Fix

No copy was abandoned. All eight carry `usoyyvly 6c492fdb` as a descendant, and that is the only visible commit of
its change, so abandoning them would rewrite it. The orchestrator decides which side of each divergent change to keep.

## Rule

An executor rebases only when the lead asks, only with `-r`/`-s` on its own change ids, never a revset, and only
after `jj log -r 'descendants(<id>) ~ <id>'` prints nothing. It lives in
`packs/notrecode-skills/skills/plan-and-delegate/references/executor-brief.md` (Follow the plan, step 4).
