---
work: plan
id: acbdgt27
workstream: rcjhw814
short: Budgets
audience: user
---

# Account budgets: combinable rules on subscription windows

Owner round 18 item 8 (2026-12-04): an AI account card shows the rules that hold its subscription windows, with a link
to configure them, and the rules combine: "20 % of the weekly window for the next 2 h (or 2 days)", "100 % of the next
two 5-hour windows", "use everything while at least 10 % of the weekly and the 5-hour windows remain, until Monday, then
100 %", one or several at once.

## What `plugins/budgets` supports today (read 2026-12-04)

A budget is one rule: `scope` (installation, project, thread, agent, participant, trigger, run) × `metric` (`costMicros`,
`tokens`, `calls`, `wallMillis`, `quotaPercent`) × `window` (`run`, `day`, `week`, `month` in UTC, `rolling` N minutes,
`total`) × `limit`, with `alertPercent`, `pausePercent` and `onExceed` (`deny` or `ask`). `quotaPercent` names an
ai-accounts `account` and a `quotaWindow` (an id such as `five_hour`, or a kind: `session`, `weekly`); its spend is the
provider's own used percent of that window, so `limit: 90` keeps a 10 % floor. Every enabled rule applies at once, so
rules already combine as a conjunction: a call passes only when every rule in scope passes.

Missing: a rule cannot start or stop on a date, cannot count spend since a moment (only the provider's absolute used
percent), and cannot count windows.

## Rule shapes and how each maps

| Shape                                             | Example                                         | Needs                                                                                  | Status                  |
| ------------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------- |
| Floor: keep X % of a window                       | keep 10 % of weekly and of 5 h                  | `quotaPercent`, `limit: 100 − X`, one rule per window                                  | ✓ today                 |
| Dated floor: keep X % until a date, then all      | keep 10 % until Monday 09:00, then 100 %        | `from` / `until` on any rule                                                           | ✓ 2026-12-04 (smallest) |
| Share over a period: Y % of a window for a period | 20 % of weekly over the next 2 h or 2 days      | `quotaShare`: spend = used % now − used % at `from`, across resets; a stored baseline | ✓ 2026-12-05            |
| Next N windows                                    | 100 % of the next two 5 h windows, then stop    | `windows: N`: the rule ends when the Nth reset after `from` passes (`until` computed) | ✓ 2026-12-05            |
| Several combined                                  | dated floor + share, on two accounts            | several rules; every active one holds (existing conjunction)                           | ✓ today                 |

## Engine design (DECIDED, owner may revise)

1. **Activation period** (built): `from` and `until` (epoch ms, `until` exclusive) on every budget. The engine's
   `active` set keeps a rule only inside its period, so a dated rule costs one comparison per call and a schedule is a
   list of dated rules. `budgets.status` lists only the rules in their period; `budgets.list` lists every definition.
2. **Share over a period** (`metric: quotaShare`): at `from` (or the first check after it) the engine stores the
   window's used percent and its `resetsAt` as a baseline row in the budgets store. Spend is `used − baseline` while
   `resetsAt` is unchanged; after a reset the spend so far is carried and the new window counts from 0. `limit` is the
   share in percent. A missing reading keeps the last spend (never resets it to 0), and a rule whose account never
   reported is `unknown`, which the card says.
3. **Next N windows** (`windows: N` on a `quotaPercent` or `quotaShare` rule): the rule records the window's
   `resetsAt` at `from`; each later reset counts one, and the rule's `until` becomes the Nth reset. Nothing else in the
   engine changes: the activation period from point 1 does the rest.
4. **Presentation**: each rule reads as one sentence on the account card ("Keeps 10 % of Weekly until Mon 09:00",
   "20 % of Weekly until 23:00 · 6 % used"), the card links to Settings › Budgets, and `notre budgets set` takes
   `--from` / `--until` (built) and later `--share` / `--windows`.

## Progress

| Step                                                       | State                           |
| ---------------------------------------------------------- | ------------------------------- |
| Account maximum per window (jjz313hd, jdzfqgyz) | AI accounts owns the maximum. PlanGuard checks provider usage before routing and during a turn. Only a person can approve changes. |
| Account card (plan badge, bars, resets, menu, budget line) | landed in this round            |
| `from` / `until` on budgets, CLI flags, test               | landed in this round            |
| `quotaShare` baseline                                      | landed 2026-12-05               |
| `windows: N`                                               | landed 2026-12-05               |
| Card and panel sentences for both                          | landed 2026-12-05               |
| Announced Codex resets (mthwteqa) | Landed, not seen on the server yet. Optional tracker and per-account owner switch. A regular announcement pauses the maximum for 12 hours by default. Withdrawal, expiry or two missed reads restore it. Forecasts and banked credits never qualify. |
| Saved Codex resets (c3dydpdh, kyhb3kk1, xhz3cm86) | Built, not landed. One switch per account, off by default, only a person changes it. On: a saved reset is used when the week is used up (100 %, or the account's lower maximum) unless a free reset is announced or the week refills within 12 hours, and in any case 5, 10 or 15 minutes before it expires. A person's own press is only warned about these waits, not refused. Codex is started when stored data gives a reason and every 30 minutes, not every minute. Below the limit nothing is used. One notice after each use. The rule is one function, `plugins/codex-resets/src/rule.ts`. |
| Settings › Budgets editor for the four shapes              | next; open question             |

Owner asks this plan covers (built, not live yet; ticked once they run on the server):

- [ ] An account can have its own weekly maximum, such as 40 %, on any provider; left: see it hold on the server ^jjz313hd
- [ ] That maximum is set on the account's page in AI accounts; left: set one there on the server ^jdzfqgyz
- [ ] NOTREcode knows of announced Codex resets from codex-resets.com, so an account is used up before one instead of wasted; left: switch it on and see one announced reset ^mthwteqa
- [ ] A saved Codex reset is not used while enough of the week is left, only shortly before it expires; left: switch it on and see one real use ^c3dydpdh
- [ ] An account with a lower weekly maximum uses a saved reset at that maximum by itself, without a button; left: switch it on and see one real use ^kyhb3kk1
- [ ] The card has one simple view: a reset is used 5 minutes before it expires or when the week is used up; left: switch it on and see one real use ^xhz3cm86
- [x] An agent can ask for a saved reset ^5th89bg3
- [ ] A saved reset can be used while the person sleeps, without wasting one; left: switch it on and see one real use ^eah1c3m9
- [x] A simpler card that also uses a reset 5 minutes before it expires ^636zytbv
- [x] The same on a phone ^dk7ajyz8
- [ ] Where Revoke stands on a computer: the approval form it was about is gone, the one switch replaces it; left: land it ^sn4t8dhn
- [ ] Where Revoke stands on a phone: the approval form it was about is gone, the one switch replaces it; left: land it ^7jgftnj0
- [ ] The wording and width of the approval form on a computer: the approval form it was about is gone, the one switch replaces it; left: land it ^agwgvbq6
- [ ] The wording and width of the approval form on a phone: the approval form it was about is gone, the one switch replaces it; left: land it ^mh5nm7d6

Resume here: the Settings › Budgets editor for the four shapes (the card and panel Budgets buttons open
Settings › Budgets today); "then stop" after N windows needs a follow-up rule whose `from` is the computed `until`.

## Open work from the December 7 list

- [ ] **LOOKED AT, FIX NOT BUILT** Find why some keep-warm calls write thousands of tokens instead of one short word ^k3wpt8mz
  - Seen: five on 27 Dec 2026 between 19:27 and 20:28, with 8,426 to 43,832 output tokens, $4.73 together. Such a call normally writes 4.
  - Checked on 28 Dec 2026, reading only: 17 of the 325 calls since 24 Dec wrote over 100 tokens (3,548 to 43,832), $11.65 of $24.56. Likely, not proven: the call itself sets off a summary of the session, which is then thrown away. The token counts of all 17 fit that, but nobody saw one happen.
  - Since the server start of 26 Dec 11:05, 67 of 147 calls went to a thread with a newer Claude turn ($6.70 of $9.52), all 5 large ones among them. Read in the code: a turn the session starts itself never cancels the waiting call. Likely, not proven: a plugin reload leaves a waiting call in the old copy, where the next turn cannot cancel it.
  - Closed when a look at live calls after `q7hv4mzd` has landed shows none to a thread with a newer turn.
- [ ] **NOT STARTED** Right before a keep-warm call, check that the turn that set it up is still the thread's newest Claude turn; send nothing otherwise, nor while a Claude turn runs, nor when the lookup fails ^q7hv4mzd
  - DECIDED (orchestrator, 28 Dec 2026): the check comes after any wait in a queue, and each skipped call leaves a counted reason (newer turn, running, lookup failed). A session that woke itself then loses its call; that price is accepted for now.
  - Waits for the orchestrator's hand-out mail, then one `executor` helper builds it. It lands after the compaction trial decision of 31 Dec 2026 23:00, because fewer calls change which later turns still find their cache.
- [ ] **NOT STARTED** Find why the Flash models send old prompt text again uncached within 5 minutes of the last request: 0.90 points of the prompt here against 0.38 in dshfiles, after 17 Dec 2026 (ask t13bqr5w) ^f5hk8rwe
  - Known: account changes explain 0.03 points. Opus 5.6 does not have this (0.02 points).
  - The stored records do not show the cause. One small record per request would: a hash of each part of the prompt (instructions, tools, messages) and the provider that answered, so a miss shows either a changed part or an unchanged prompt the provider did not find. Start after the compaction trial ends on 31 Dec 2026.
- [ ] **PARTIAL** AI account cards ported from dshfiles — per-provider cards (`nlzuulxx`) and status-bar popover (`tpwoqnwu`) landed; queue C still lists it ⚠ what is missing is not written down ^n2cmjqx3
- [ ] **PARTIAL** Usage tables sort by their headers; two Usage panels keep their own controls — sorting `2ce12d5afe`; the two-panel independence is ⚠ unverified ^qxjemdzh
- [ ] **PARTIAL** Find what makes Opus 5.6 take in 3 to 4 times more new text per call than Opus 5.5 (ask rp9jqwpt): large tool outputs, repeated reads of the same file, or longer answers ^n8fr5mqd
  - Known, 22 Dec 2026, both models on the same day, turns of 4 calls or more: 5,067 against 1,538 new tokens per call after a mail, and 5.13 against 1.33 compactions per 100 calls. Turns of 1 to 3 calls are nearly equal.
  - Found, 27 Dec 2026, from stored records: the main source is long Bash results. They are 5,653 of the 7,462 characters added per call, with a mean of 7,429 characters against 1,600 on Opus 5.5, at the same number of Bash calls per request (0.76 and 0.77). In a sample of 222 sessions and 66,341 results, about 5 % of that text had been read before since the last compaction, so repeated reads are not the cause. Most of it comes from calls that print or search files, often several commands joined in one call.
  - Opus 5.6 also writes more per call (887 against 459 tokens). Per written token it takes in 10 % more uncached text, not 3 to 4 times more. The two models did different work, so this is no proof that the model is the cause.
  - Not known: how much of the printed text was needed. One small record per Bash call would show it: the length of the result, the kind of command, and whether a later step used the file or lines it printed. Start after the compaction trial ends on 31 Dec 2026. A cap on Bash output changes a default and needs its own decision.
- [ ] The status bar's accounts are read to the end while the person changes threads. Read from the code, not reproduced: each change starts the read anew (`status.ts`, key `asked`), and after a write the one before it ends 2 s later, so a list that takes longer than the person stays on a thread never answers. Wanted: a thread change waits for the read under way, with a test. Found repairing the accounts panel (orchestrator's order 4f9056e0), not started. ^w4cr7nzb
- [ ] The Spend API credit switch does not cover a Mistral key written straight into `models.accounts` with no AI account row: `mistral/*` calls on it are billed whatever the switch says (`plugins/ai-accounts/README.md`, rule 8). No such key is set on 2026-12-26, so nothing spends today. Waits until one is set or the lead starts it: refuse the key, or put it under the same switch (lead, mail 2a607d31) ^d8n3w6tk
- [ ] The extra usage amount of an account is kept over time beside its quota readings (`ai_accounts_quota_readings` holds only the windows), so "when did it last grow, and which turns ran then" has an answer. Seen 26 December: 56 EUR on one login, day unknown, while calls had run with its 5-hour window at 100 % on 20 and 21 December. Lead mail bcbfaacc. Recorded, not started. ^r4k8w2nx
- [ ] An account pin records who set it. Today `ai_accounts_sticky` keeps no author, so the sweep for stopped subagents (`personPicked` in delegation) reads every pin as a person's choice and leaves the child waiting, even when an agent set the pin: seen 26 December. A turn's own follow-up does move on. Left: store person or agent with the pin, and let only a person's pin hold a child. Waits for the lead to start it (mail af0282c6) ^p3n7v9kt

- [x] Label old or missing account limits explicitly (bdf878b5cdba). ^0hbtdfrk
