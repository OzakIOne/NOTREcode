---
work: plan
id: pwatcst7
workstream: rcjhw814
short: ParentWaitCost
audience: internal
---
# Cost of a parent that waits on subagents

Measures ask00067 and backlog row `b:0zsz`. Window: the seven days to 2026-12-27T04:42Z. Sources, reads only:
`usage.requests`, `runs.list`, `delegation.childCounts`, `delegation.childThreads` and `triggers.history` on the running
`notre serve`, plus the code for every rule quoted below. Counts, times, models and token counts only: no thread title and
no message text was read or kept. Exports and the script live in `.tmp/parent-wait-cost/2026-12-27/`.

**The answer.** In the 23 threads that delegated in the window, 560 model calls came after one of their own subagent runs
had ended, and none of the 214 of them that carry the store's expiry classification flags an expired cache: those wakes
followed a median 1.8 minutes (384), 8.0 minutes (170) and 98.7 minutes (6). A rewrite after a long idle does happen here,
on 36 calls whose gap holds no subagent end: they followed more than an hour of quiet and wrote 3.98 M tokens to the cache,
$19.91. The 6 wakes that did land over an hour are not among them, so no subagent's end is followed by one. Neither option
would have cost less — warming as shipped reaches only 30 minutes past a thread's last call, so on the 5–60 minute wakes it
would send 313 pings at the cached price (≈ $27.76) to prevent an expiry the store never flags there, and pre-expiry
compaction would spend ≈ $39.74 on 334 compaction calls for the same nothing.

| Gap since the parent's previous model call | Wakes (a subagent run ended in the gap) | Median gap | Cache those wakes wrote | All calls after idle | Of those, flagged expired |
| --- | --- | --- | --- | --- | --- |
| under 5 minutes | 384 | 1.8 min | 5,505,238 tokens | 4,982 | 0 |
| 5 to 60 minutes | 170 | 8.0 min | 3,120,980 tokens | 1,107 | 0 |
| over 60 minutes | 6 | 98.7 min | 362,650 tokens | 110 | 36 — 3.98 M tokens, $19.91 |

The three wake rows cost $108.35, $60.91 and $3.66 in all. What sits beside the counts is unknown rather than absent: 346
of the 560 wakes and 2,514 of the 6,199 single-call rows behind that table carry no `cacheMisses` at all, and in the
over-an-hour band 19 of the 110 do. Where the numbers come from: 8,474 model-call rows and 7,404 run starts across the 23
threads, 276 subagent threads updated in the window out of 736 in all; `usage.requests` gave each row's `at`, `run`,
model, token counts, `cacheWriteTokens` and the store's own `cacheMisses { expired }`, and `runs.list` gave each subagent
run's end (`updatedAt` of a completed, failed or cancelled run). A **wake** is a call that follows a gap in which one of
that thread's own subagent runs ended. 23 calls are their thread's first inside the window, so their gap is unknown. The
known December fault did not bite: 0 rows were removed as duplicates, matching on thread, time and all three token counts.

Rules, with where each is written. A settled delegation wakes the parent with one report: the report trigger a delegation
creates watches its children's runs, and its action (`delegation.report`) posts their results and runs the coordinator
again (`plugins/delegation/src/plugin.ts:664-697`); the follower a one-shot turn reads watches for those later turns
(`plugins/delegation/src/settled.ts:39-101`). Warming is on by default on the routes in `promptCache.warm.lifetimes`
(`plugins/agent-loop/src/settings.ts:273`), whose default table is `anthropic/*` 300 s and `opencode-go/*` 1800 s (`:140`),
pinging at 90 % of that lifetime (`plugins/agent-loop/src/cache-warm.ts:29-31`) with a one-token answer (`:43`), only for a
step that sent at least `minTokens` 50 000 (`plugins/agent-loop/src/turn.ts:782-792`) and only until `duration` 1800 s
after the last real request (`settings.ts:285`). Pre-expiry compaction is off unless it is turned on (`settings.ts:289`),
makes one call a tenth of the lifetime before the end, at most three minutes
(`plugins/agent-loop/src/pre-expiry-compaction.ts:35-38`), only on a root thread that sent 300 000 prompt tokens or more
(`:32`, `:50`), and it replaces warming for that idle stretch (`turn.ts:773-780`). Cache times: Anthropic 5 minutes, 1
hour with `ttl: '1h'` (`plugins/models/src/anthropic.ts:44`, `settings.ts:140`); OpenAI 24 h retention only when the ttl
is `1h` (`plugins/models/src/openai.ts:6-11`); opencode-go's measured ~30 minutes (`plugins/agent-loop/README.md:161`).
Prices are the ones the store bills with — $4 in, $20 out, $0.20 cached per million for `claude-opus-5-6`
(`plugins/models/src/catalog-snapshot.ts:17`), a cache write at 1.25 × input (`plugins/models/src/provider.ts:300`).

The two options, on the same 560 wakes. **A, warm before it expires:** pings = min(⌊gap ⁄ 270 s⌋, 6), each resending the
thread's prompt at the cached price plus one output token; saved = (write − read) price on the tokens the wake wrote, and
only where the store itself flags the cache expired. Result: 0 pings under 5 minutes, 313 pings ≈ $27.76 for $0 saved in
the 5–60 band, 36 pings ≈ $2.79 for $0 saved over an hour. **B, compact before it expires:** one call per idle stretch
reading the prompt at the cached price — 222, 108 and 4 eligible wakes, ≈ $26.32, $13.03 and $0.39 — and it breaks even
only if compaction drops ≈ 23 700, 24 100 and 19 400 prompt tokens per wake. Warming does run today: the 77 pings recorded
in the window cost $6.71, $0.087 each.

## Recommendation

Keep both where they are: pre-expiry compaction off, warming on for the two routes it ships for. The only cache writes
that expired in this window sit on gaps over an hour, where warming's 30-minute window has already stopped and compaction
would have armed at 4.5 minutes; the 6 wakes that did land in that band carry no expired-cache flag.

Uncertainty. What would change the verdict is not these two switches but the lifetime table: the route these threads
mostly use (`claude-code`, 7,489 of 8,474 calls) is named by no entry of `warm.lifetimes`, and its cache time is the CLI's
own, which this data bounds at over an hour and does not measure. With a 1 h lifetime, one ping every 54 minutes at $0.087
and a window past two hours would be needed to reach 6 wakes a week holding $3.66 of cache writes and $0 of flagged
expiries. Worse for the options, the whole loss they could prevent is a very small part of the spend, and 346 of the 560
wakes cannot say whether they held one.

## What could not be measured

1. **The one missing field: `usage_entries.model_calls` is null on every row here**, so a row holding a whole external CLI
   session reads exactly like one model call. 1,305 of the 8,474 rows send more prompt tokens than the model's 1,000,000
   context (`catalog-snapshot.ts:17`), which cannot be a single call; they carry 79 % of what these threads spent. Every
   token total above is over the 7,169 rows that can be one call, and a rewrite hidden inside an aggregate row is invisible.
2. Why a turn started: no field names it, and `triggers.history` over these threads recorded 1,404 fires, none of them a
   delegation report-back trigger, so a wake is recognised only by a child run ending inside the gap.
3. Subagent ends are the newest five runs of each child (2,349 runs over 724 of the 736 children): an older end, and with
   it an older wake, is invisible.
4. The `claude-code` route's own cache time: bounded at over an hour here, not measured, and not a setting of this
   repository — no provider page covers what that CLI asks for.
5. The 23 calls that are their thread's first in the window say nothing about the gap before them.
