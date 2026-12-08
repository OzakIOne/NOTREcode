# Swarm: a DAG of cheap agents over one cached prefix

Owner ask (2026-12-08, through the web-ux lead): a way to run a **swarm** of 3–15 cheap agents on one task whose steps
are truly parallel. A spec becomes a task graph; each task owns declared paths in its own jj workspace, and the claims
are checked at merge so two agents never land on one file; every child shares one byte-identical cached prompt prefix
(the spec and repo context once, a tiny per-task suffix), then a join/integration step, retries and a budget cap — with
proof that it saves wall time or tokens at a good success rate.

Status: `CANDIDATE` (design for the lead/owner; **Phase 1, nothing built**). Verified against main `190c0f28` on
2026-12-08. Related: [plans-as-steps](../32-plans-as-steps.md), [fleet order dispatch](../../docs/guide/fleet-order-dispatch.md),
[delegation](../../plugins/delegation/README.md), [workflows](../../plugins/workflows/README.md),
[best-of](../../plugins/best-of/README.md), [agent-loop prompt cache](../../plugins/agent-loop/README.md#cache-and-the-frozen-prefix).

Council round 1 (2026-12-08, two Flash seats and Sol run from the shell) read this plan and its findings are folded in
below; the verbatim answers and a findings table are in [swarm-council-2026-12-08](../../docs/research/swarm-council-2026-12-08.md).
The item-attachment question (§7) also has an outside read: [swarm-work-items-2026-12-08](../../docs/research/swarm-work-items-2026-12-08.md).

## 0. Design decisions

| #   | Decision                                                                                                                                                                                                                                                                                                            | Status      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| D1  | A new off-by-default `@maocode/swarm` plugin. `workflows.run` keeps its semantics (shared workspace, no retry, no merge); the swarm imports its DAG layer planner and plans' ownership rule instead of growing a second one.                                                                                        | `PREFERRED` |
| D2  | Each task's thread and workspace are started by the swarm on the loop `bestof.start` already runs (`threads.create` + `workspaces.create { base }` + `agent.run` + `runs.watch`, `plugins/best-of/src/plugin.ts:328-450`), so the packet's base is exact and 15 tasks fit one run tree; only the response-based spacing is reused from delegation (`makeStagger`, `stagger.ts:4`). `agent.delegate` is left untouched: its isolated mode pins no base and caps at 8 tasks per call, 8 unreported children. | `PREFERRED` |
| D3  | The prefix contract: each child inherits the coordinator's agent, so tools and system prompt are byte-identical (what `agent.context.prefix.hash` attests); the packet's `spec` block is the identical head of the first user message and the per-task suffix is its tail. Equal hashes prove only tools and system, and each call carries `cache: { key: threadId }`, so the proof is empirical: the **second child's first call** shows `cachedTokens > 0` in `usage.requests`, with a spec-only control arm to separate the spec bytes from the system bytes. | `PREFERRED` |
| D4  | A task declares `own`: 1–64 exact POSIX files, validated by the rule `plans.previewOrders` already applies (exact, disjoint, case-safe, no glob/dir/traversal/reserved segment). After the task and again before landing, its actual changed paths must be a subset of `own`; an escape fails the task and names the paths. | `DECIDED` (owner ask) |
| D5  | One retry policy per task: attempts default 1 (max 2), a retry is a fresh thread and attempt identity that re-enters `runs.retry` on a fresh workspace from the same input revision with the failure text in the suffix; a crash replay recovers the existing child, workspace and landing ticket instead of starting a second one. A claim escape, a budget refusal and a cancellation are not retried. | `CANDIDATE` |
| D6  | One `budgets` definition per swarm run tree, supplied by a person and named in the packet (budgets writes refuse an agent caller: `budgets/plugin.ts:51`, `contracts.ts:199`); the swarm checks `budgets.status` and the layer's worst-case estimate before each layer starts, and refuses the layer it cannot afford. Concurrent calls in one layer can still overshoot by at most one call each: the cap names that residual, and per-call reservation stays budgets' work, not a second budget system. `maxAgents` is checked before any spend and hard-caps at 15. | `DECIDED` (owner ask) |
| D7  | The packet's optional `join` is a task, not an afterthought: a join that writes declares `own` and runs on the assembled candidate **before** the single landing; a read-only join runs after and only reports. One review gate opens on everything that landed, including a packet with no join. | `CANDIDATE` |
| D8  | Off by default (`plugins.builtin.swarm.enabled: false`), and every operation is exposed from one declaration: agent tool, MCP tool, `mao swarm …`, web palette action and a panel. A feature that spends tokens ships off until a measurement pays for it.                                                           | `DECIDED` (repo rules) |
| D9  | The swarm is an execution shape attached to a work item, not a workstream node kind: the packet names an optional backlog `itemId` and the workstream ids it serves, and the item's own rollup answers "what is left?". §7 has the options, the outside read and the pick.                                              | `PREFERRED` |
| D10 | A task with `dependsOn` starts from the packet base **plus its predecessors' accepted revisions** (its layer's assembled stack), not from the base alone: a dependency carries code, not just an answer string. Independent tasks share the base, so they can start together. | `PREFERRED` |

## 1. What exists to reuse (verified at main `190c0f28`)

1. ✓ `agent.delegate` — one child thread and turn per task, in the background: `plugins/delegation/src/contracts.ts:43`; at most 8 tasks per call (`plugin.ts:171`), 8 unreported children (`plugin.ts:170`), depth 2 (`plugin.ts:169`), and `workspace: "isolated"` already gives each child its own jj workspace through `workspaces.create` (`contracts.ts:51`).
2. ✓ The cache-warm stagger — the next child starts once the previous one's **first model response** arrived, so the provider has just cached the prefix the batch shares: `plugins/delegation/src/stagger.ts:4`; on by default, bounded at 3 s (`stagger.ts:23`).
3. ✓ The frozen prefix — tools then system prompt stay byte-stable per thread, memory digest read once per thread and compaction epoch: `plugins/agent-loop/src/prompt-prefix.ts:16`; a child sends its coordinator's system prompt and tool list byte for byte, with the lineage as a turn **after** the prefix (`context.ts:64`, `agent-loop/README.md` §cache).
4. ✓ Prompt caching itself — `promptCache.enabled` default on, `{ enabled, ttl }` at `plugins/agent-loop/src/settings-contracts.ts:27` and `:203`, wired at `plugin.ts:636`; each call carries `cache: { key: threadId }`, and DeepSeek caches stable prefixes on its own (`agent-loop/README.md:131`).
5. ✓ The proof and the meter — `agent.context` reports the prefix's tokens, FNV-1a hash and ancestors, and the provider's cached tokens: `plugins/agent-loop/src/context-contracts.ts:83`, prefix `:53`, cache hit `:66`, `cacheBreak` `:73`; a child's hash equals its parent's (`agent-loop/README.md:135`, `:137`).
6. ✓ Tool search / deferred catalog — `tools.search` at `plugins/mcp/src/contracts.ts:150`, offers computed in `plugins/agent-loop/src/deferred.ts:91`, `auto` thresholds `{ tools: 8, tokens: 2000 }` at `settings-contracts.ts:35`; measured 13 eager tools = 1 071 est. tokens against 2 tools = 449 (`agent-loop/README.md:119`).
7. ✓ `workflows.run` — a real DAG: steps with `dependsOn` and `{{steps.id.answer}}`, layer by layer, `concurrency` default 4 max 8, ≤16 steps: `plugins/workflows/src/contracts.ts:60`; skips a failed step's dependents, no retry, no merge, one shared workspace (`workflows/README.md`).
8. ✓ `plans.previewOrders` — exact, disjoint path ownership per order (1–64 exact POSIX files), canonical packet plus one digest, and refusals naming the fix: `plugins/plans/src/contracts.ts:307`, the rule at `plugins/plans/src/orders.ts:128`; deploying the packet (pinning workspaces, checking changed paths before landing) is explicitly a later slice (`plans/README.md` §Executor orders).
9. ✓ `bestof.start` — N attempts of one task, each its own thread and jj workspace off one base, staggered 250 ms, max 8: `plugins/best-of/src/contracts.ts:139`, `plugin.ts:191`; evidence (diffstat, checks, cost, tokens) through `bestof.compare`.
10. ✓ The workspace seams — `workspaces.create` `plugins/workspace-jj/src/contracts.ts:263`, `changes` `:354`, `diff` `:397`, `integrate` `:454` (reports conflicts instead of advancing), `stack` `:546` (batch landing with per-unit conflicts).
11. ✓ The durable run — `runs.start` `plugins/runs/src/contracts.ts:247`, `runs.retry` `:275` (re-enters `running` and replays the journal, `run-machine.ts:74`), `runs.get` `:341`, `runs.watch` `:367`; the swarm's status, retry and resume ride these instead of new state.
12. ✓ Budgets that refuse before spending — metrics `costMicros`, `tokens`, `calls`, `wallMillis`, `quotaPercent` (`plugins/budgets/src/contracts.ts:24`), scoped to a run tree with delegated children included, pausing runs at the next step (`budgets/README.md`).
13. ✓ Serialized landing — `integrations.enqueue` `plugins/integration-queue/src/contracts.ts:279`: one batch at a time per target, stack then gate then advance, entries that conflict taken out and recorded (`integration-queue/README.md`).
14. ✓ Approved-packet dispatch, already governed — `backlog.dispatchOrder` `plugins/backlog/src/contracts.ts:723` with `docs/guide/fleet-order-dispatch.md`: a reviewed packet (digest, base, lane, per-order worker/account/model) becomes work one tick at a time, journaled `intent → start`.
15. ✓ The measurement harness — `evals.run` `plugins/evals/src/contracts.ts:245`, `evals.estimate` `:235`: an isolated scratch home and workspace per run, a hard `budgetMicros`, and one row per run with pass, cost, tokens and time (`evals/README.md`).
16. ✓ The counters — `usage.report` `packages/runtime-contracts/src/usage.ts:150` and `usage.thread` `plugins/observability/src/contracts.ts:80` give `inputTokens`, `cachedTokens`, `cacheWriteTokens`, `outputTokens` and `costMicros` per thread, model and account — measured, not estimated.
17. ✓ The cheap route pinned to one model — `models.routes` `plugins/models/src/routes-contracts.ts:58`; DeepSeek Flash is $0.30 in / $1.20 out / $0.006 cached per million at peak, `deepseek-v4.1-flash` being the gateway's name (`plugins/models/src/deepseek.ts:7`).
18. ✓ The off-by-default pattern and the channels budget — `packages/runtime/src/best-of-builtin.ts:7` (builtin present, disabled until `plugins.builtin.<id>.enabled`), and one `exposeTools` declaration feeding tool, MCP, generated CLI and palette (`best-of/README.md` §Operations).
19. ✓ Per-call usage — `usage.requests` `plugins/observability/src/contracts.ts:172` gives one row per model call with `cachedTokens`, cost, duration and outcome: the only way to prove a *second child's first call* was served from the shared prefix.
20. ✓ A run's children — `runs.children` `plugins/runs/src/contracts.ts:539`: a swarm's task runs roll up under one run tree, so the work item needs one attempt link, not N.
21. ✓ The child-start loop — `bestof.start` creates a thread, a workspace from a recorded shared base, `agent.run` and a `runs.watch` per candidate, in order, staggered (`plugins/best-of/src/plugin.ts:328-450`, batch row records the base); the swarm lifts this loop and swaps the sleep for `makeStagger`.

## 2. Gaps

| #   | Gap                                                                                                                                                                                                                                                                    |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G1  | Nothing fans a **DAG** out with per-task isolated workspaces: `workflows.run` has the graph but one shared workspace, no retry, no merge; `best-of` has the workspaces and evidence but N copies of one task, not a graph; `plans.previewOrders` owns paths but dispatches nothing (one order per lane tick). |
| G2  | Path claims are a declaration, never an enforcement: nothing reads a task's actual changed paths and compares them with its declared `own` before a landing; `bestof.compare` reads a diffstat for a ranking, not a claim.                                                |
| G3  | No operation takes a spec plus tasks and starts the swarm: `agent.delegate` tops out at 8 tasks per call and reports per child; there is no packet, no layers, no join, no per-task `own`.                                                                                |
| G4  | The shared prefix is implicit, not a contract: nothing builds "spec + repo context once, tiny per-task suffix"; and the existing proof is too weak for it — `agent.context.prefix.hash` covers tools and system prompt only, the spec head of the first user message is outside it, and the per-thread cache key means equal hashes across child threads are not cross-child reuse. |
| G5  | No single hard cap for one fan-out (delegation 8/call, workflows 16 steps, best-of 8), so a 15-agent run has no one refusal that names 15 and the setting that raises it.                                                                                                |
| G6  | No evidence for fan-out width: `evals` compares configurations, not N; `usage` records per thread and model but no row per swarm run; no `bench/` fixture prices N=1 against 5 and 15.                                                                                     |
| G7  | Retry is manual (`runs.retry`) and `workflows.run` retries nothing, so "retries and a budget cap" is not yet one policy with one journal. A retry also needs a fresh attempt identity while a crash replay recovers the existing child.                                                                                                                  |
| G8  | No channel surface: no tool, MCP tool, `mao` command, palette row or panel for a swarm, because the operation does not exist yet.                                                                                                                                        |
| G9  | The only N-workspace start loop that pins a shared base is `best-of`'s, and it is private to that plugin: `agent.delegate`'s isolated mode creates the workspace without a base and caps at 8 tasks and 8 unreported children, so a 15-task swarm cannot ride it and still share one base. The swarm owns the loop. |
| G10 | No operation returns a workspace's changed **paths**: `workspaces.changes` answers a count (`files: Int`) and `workspaces.diff` a patch cut at `maxBytes`, so the claim check has nothing exact to read until S3 adds a small read (or extends `changes`).                               |
| G11 | Budgets are person-written and pause at the next step rather than reserving atomically across a concurrent burst, so a 15-call layer can overshoot a run-tree cap by up to one call per task; nothing yet prices a layer before it starts.                                                     |

## 3. Shape of the feature

| Operation      | Kind     | What                                                                                                                                  |
| -------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `swarm.plan`   | query    | Validates a packet (spec, base, 1–15 tasks with `own` and optional `dependsOn`, optional join, budget) and answers the canonical packet, its digest, its layers, the per-task start order and a token/cost estimate. Refuses a cycle, overlapping `own`, more than `maxAgents`, or a task with no `own`. Starts nothing. |
| `swarm.start`  | mutation | Starts each task on its own thread and workspace (the `best-of` loop, pinned to `base` or, for a dependent, to its predecessors' accepted revisions), with the prompt = the `spec` block then the task suffix; names a person-supplied budget, then checks claims, runs a writing join on the assembled candidate and lands everything in one stack, reviews once. Persons or agents; spends tokens; runs only when asked. |
| `swarm.status` | query    | The packet's tasks with their state, thread, workspace, changed paths, attempt, tokens and cost, the observed concurrency, plus the join and the landing. Read-only. |
| `swarm.cancel` | mutation | Cancels every task's run (`runs.cancel`) and stops the run tree; records the cancellation so nothing it started keeps going. |

Settings (`plugins.builtin.swarm.config`): `enabled` default `false`; `maxAgents` default 5, hard cap 15; `retry.attempts`
default 1, max 2; `budget` required at start, naming a definition a person already created (no default that spends); `stagger`
on; `executor` default the `executor` agent preset with a short, explicit tool list (files, shell, report), never the whole
catalog.

A packet is data, like an executor order: `{ version, spec, base, tasks[], join?, budget, retry? }`. The prefix
is: inherited tools, inherited system prompt, then one first user message whose head is `spec` and whose tail is
`task <key>: <prompt>`. The byte-identical part is everything before that tail; the join's suffix carries the answers.
The `own` claim is a declaration checked after the fact (§6.1): it never prevents a write.

## 4. Slices (smallest first)

| Slice | State | Scope                                                                                                                                                                                                                                                             | Proof                                                                                                                       |
| ----- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| S1    | ○     | `swarm.plan`: the packet Schema, its refusals (cycle, overlap, >15, empty `own`, base moved), the layer planner lifted from `workflows`, the ownership rule lifted from `plans/orders.ts` (one function, both callers), digest and estimate. Every channel from one declaration. | Tests for each refusal and one recorded `mao swarm plan`; no spend.                                                          |
| S2    | ○     | `swarm.start` without join/retry: each task's own thread and workspace on the `best-of` loop from its input revision (base, or the layer's assembled revisions for a dependent), the spec+suffix prompt, `swarm.status` with attempt, tokens and **observed** concurrency, and the two-child cache probe. | Scripted-model test (each child's workspace at its input revision, no tokens) and one real Flash run: the **second child's first call** shows `cachedTokens > 0` in `usage.requests`; the spec-only control arm shows a lower cached share. |
| S3    | ○     | Claims at the merge: a small read for a workspace's changed paths (extend `workspaces.changes` or add `workspaces.paths`; a count and a truncated patch are not enough), refuse an escape with the paths named, run a writing join as a claimed task on the assembled candidate, land once through `workspaces.stack` + `integrations`, record conflicts, then the read-only join. | A task writing outside `own` fails with `claim-escaped` and nothing lands; a writing join's file sits in its own claim; a clean packet lands once and opens one review gate. |
| S4    | ○     | Retries and the budget: per-task attempts as fresh identities through `runs.retry`, the person-supplied budget checked with `budgets.status` and the layer's worst-case estimate before each layer starts, `swarm.cancel`, and the `maxAgents` 15 refusal. | A flaky task retried once and passing; a layer refused before starting when the budget cannot afford its worst case; a 16-task packet refused. |
| S5    | ○     | Measurement: `bench/swarm` on a fixture with at least 15 disjoint files, arms N=1, 5, 15 (paired runs), the prefix-broken arm only at the winning N, and one scripted claim escape; the table lands in this file and the plugin README. | The numbers in §5, from a command that ran, with observed concurrency and cache share per arm; the claim escape proven with the scripted model. |
| S6    | ○     | Only if S5 clears the gate: web panel (task rows, claim and landing state), palette, TUI, phone width, screenshots; a new screen also needs the visual council median ≥ 8.                                                                                         | Panel and palette on desktop and phone with screenshots; the gate's own verdict table.                                      |

## 5. Measurement plan

Fixed: **DeepSeek 4.1 Flash only** (`deepseek-v4.1-flash` through the gateway route, `models.routes` pins it); **hard cap
15**; one fixture whose steps are genuinely parallel and **at least 15 disjoint files** (the council's fix: eight files
cannot support a valid 15-way arm under D4) plus one file only the join may touch; the same base commit, the same
executor, tool list and acceptance checks for every arm, the N=1 arm also doing the join and the same retries; a scratch
home and `--port 0`; one person-supplied budget; measured on cachyos, never the M4 (helper rule 28).

| Arm | What                                                                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------ |
| 1   | N=1: one executor does every task in sequence — the control, same tools, same join, same checks.                          |
| 2   | N=5: five tasks, staggered starts, `spec` in the prefix — **the gate's arm**.                                             |
| 3   | N=15: fifteen tasks, the cap and the regression arm.                                                                     |
| 4   | N=5 with the prefix broken on purpose (stagger off, the same spec bytes moved behind task-specific text) — prices the prefix claim; run it only at the winning width. |
| 5   | The claim escape, once with the scripted model: a correctness test, not a benchmark arm.                                  |

Five **paired** repetitions per paid arm (same fixture, same base, interleaved order, cache state controlled; one outcome
moves a five-trial success rate by 20 points, so treat five as a pilot and report the interval). Metrics, all from
recorded evidence, never estimates:

1. **Wall time**: first task start to validated result, join and landing included — the primary metric, because the
   critical path and the join bound it. Report median and the lower bound across repetitions.
2. **Cost per successful run**: `costMicros` summed over the run tree, retries and failed runs included, priced at Flash's
   peak rates; the guardrail that stops a faster-but-pricier default.
3. **Total vs cached tokens**: `inputTokens`, `cachedTokens`, `cacheWriteTokens`, `outputTokens` from `usage.report`, and
   the cache share = `cachedTokens / inputTokens`; per call, the second child's first request is read from
   `usage.requests` — the only evidence that the shared prefix was served.
4. **Success rate**: arms whose landing passes the project's own checks and whose every task stayed inside its claim, as
   successes over repetitions, with the interval, not a single table.
5. **Conflicts**: claim escapes and rebase conflicts recorded by the landing.
6. Also: retries used, the join's share of wall time, and the **observed** concurrency (what ran, not what was requested).

Gate to keep the feature, set at **N=5** (N=15 is the cap and regression arm, not a second way to pass): median wall time
at least **30 %** lower than N=1, success no worse than N=1's, and cost per successful run at most **1.1×** N=1's; or, if
the token claim is the one that matters, cost per successful run at least **25 %** lower with wall time at most 1.1× and
the same success guard. The broken-prefix arm must show a materially lower cached share or the prefix claim is withdrawn.
Five repetitions make this a screening gate: a result whose interval spans the threshold is inconclusive, not a pass.
Below the gate, the plan records the numbers and the feature stays off (or is dropped). Today's expectations from
recorded evidence: a warm child reports ~83 % cached (VISION §27), a cold prefix is paid once per burst (stagger), and a
deferred catalog is 449 tokens against 1 071 (S2's short tool list).

## 6. Limits

1. A declared claim is **not a sandbox**: an executor can still write outside `own`; the check is after the fact and fails the task, it does not prevent the write. The refusal says which paths escaped and leaves the workspace as evidence. The executor's tool list stays explicit and small, and a path-scoped shell (a pre-write allowlist instead of a post-diff check) is `CANDIDATE`, not assumed.
2. Path-disjoint tasks can still conflict **semantically** (a lockfile both depend on, a generated file nobody reserved); the packet rule makes that a preview refusal, not a merge surprise, but only when the planner listed the file.
3. Wall time is bounded by the DAG's critical path, not by N; a "parallel" task graph with one long task gains nothing, and the join is serial by construction.
4. The shared prefix only pays inside the provider's cache window (about 45 minutes for the measured provider, VISION §27) and DeepSeek caches stable prefixes itself; a 15-way burst that drifts past that window has no prefix to hit. Equal `agent.context.prefix.hash` values prove the tools and system prompt match, not that a sibling's request was served from cache: each call carries `cache: { key: threadId }`, so the cross-child hit is only real if the second child's **first** call reports `cachedTokens > 0` in `usage.requests`. If it does not, the prefix claim is withdrawn and the swarm re-scopes to fewer cold prefixes (batching the burst) before S3.
5. Fifteen children spend one account's quota: `budgets` `quotaPercent`/`quotaShare` is the cap that sees it, and a spent window refuses at the next step rather than mid-call. Calls already in flight in one layer can overshoot by up to one call each; the pre-layer check bounds that, it does not eliminate it.

## 7. Should the swarm be part of the workstream?

**Answer: no — the swarm is an execution shape, and the work item is the unit; attach by id, never add a node kind.**
That is option A below. Two Flash seats answered a neutral description of the need (no maocode names or repository
context) and a light replicate-best covered GitHub, Linear, Devin, Factory and Cursor; their verbatim answers and the
sources are in [swarm-work-items-2026-12-08](../../docs/research/swarm-work-items-2026-12-08.md). All of them converged on
one shape: item first, runs attached many-to-many with a role, the item view a derived rollup, evidence instead of a typed
status, and a person closes.

**The two systems as they are today.**

1. **Backlog** (`plugins/backlog`) is the item store: a SQLite board people and agents share, with columns, claims, and
   `item → thread + jj workspace + agent run → review gate → done`. Several attempts per item are links with
   `relation: attempt` (`plugins/backlog/src/contracts.ts:42`), and each attempt's spend is a receipt from `usage.report`
   (`:151`, read by `backlog.get`). Tracker sync is live and two-way (`backlog.sync`, `:656`), and an approved packet
   dispatches one order at a time (`backlog.dispatchOrder`, `:723`).
2. **Workstream** (`plugins/workstream`) is the repository's work tree: markdown work files (a workstream, phases, plans)
   with ids and checklist items, advanced by `Work-Item` / `Work-Done` trailer lines on landed revisions, with a recap and
   changelog computed from what landed. A thread points at its nodes (`workstream.link`), and the context column's **Work**
   card reads those links (`workstream.thread`, `plugins/workstream/src/ui-metadata.ts:12`). It is read-only over jj
   (`plugins/workstream/src/repo.ts`); its tracker projection (WH28, [workstream-backends](workstream-backends.md)) is
   `PREFERRED` and unbuilt, and a backlog item as a tree node is a later slice
   ([work-hierarchy](work-hierarchy.md) §7 slice 5). Workstream has **no `ask` entity** today: ask-shaped intake is a
   backlog item (`backlog.capture` / `backlog.triage`).

**What the best products do.**

| Product                                                                                                | How a session or fleet attaches to the item                                                                                                             | Take                                                        | Skip                                                     |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------- |
| [GitHub Issues + Projects, Copilot coding agent](https://blog.github.com/changelog/2026-03-26-agent-activity-in-github-issues-and-projects/) | Assigning an agent to an issue puts its session under the assignee with `queued · working · waiting for review · completed`; Projects shows agent sessions in table and board views; several sessions per item | session states on the item row, many sessions per item      | PR-only artifacts, one-session-per-item                  |
| [Linear agent sessions](https://linear.app/developers/agent-best-practices)                             | The issue is the unit; delegation creates a session on it; move to `started` when work begins; states (working, waiting on input, error, finished) and an activity timeline; delegated work in My Issues | item-first, delegate badge, started-on-begin, activity      | agent owns status, free-text truth, auto-close           |
| [Devin × Linear](https://linear.app/integrations/devin)                                                 | Assign, @mention or label an issue; Devin comments a plan with confidence; its session and PRs are auto-linked; several issues at once                   | auto-link, plan-first comment, many-items-per-session        | chat transcript as the record                            |
| [Factory delegations](https://docs.factory.com/delegations/linear)                                       | Assign or @mention Factory on a Linear issue; a Droid session runs under the org Agent Profile, posts progress to the issue, moves backlog → started, attaches the PR, anyone can stop it | per-issue session, started move, stop from the item          | one droid per issue as the only fan-out                  |
| [Cursor background agents](https://linear.app/changelog/2025-08-21-cursor-agent)                         | Assign an issue to Cursor or launch from Linear/GitHub; session states surface in the item list                                                         | launch and states in the item surface                        | a separate agent console as the source of truth          |

**Options.**

| Option | What it would mean                                                                                                                                                                                                                                                                                                                                                              | Verdict     |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| A      | **Item stays the unit; the swarm is an execution shape.** The packet names an optional `itemId` (`b:<id>`) and the workstream ids it serves; each task's thread is an `attempt` link on the item and a `workstream.link` to those nodes; the landing's trailers advance the work items; one review gate; `swarm.status` rolls up "N of M tasks" on the item. | `PREFERRED` (pick) |
| B      | **The swarm becomes a workstream node** (a new node kind, or a plan whose items are the tasks, updated live).                                                                                                                                                                                                                                                                   | `REJECTED`: the workstream's state is derived from landed revisions and read-only over jj; live run state would rewrite markdown on every step or need a second database, and WH2 already made backlog the SQLite backend and the tracker path ([work-hierarchy](work-hierarchy.md#2-decisions)). |
| C      | **A swarm layer above items** (a swarm groups N backlog items).                                                                                                                                                                                                                                                                                                                 | `DEFERRED`: not the owner's ask (one task fanned out), and the workstream's plan and phase layers already group items. |
| D      | **Mirror both live** (a backlog item and a workstream node kept in sync).                                                                                                                                                                                                                                                                                                        | `REJECTED`: two systems for one unit (golden rule 15); WH28's two-way mirror was already rejected for needing merge rules per field. |

**What option A means, concretely.**

1. `swarm.plan` and `swarm.start` take `itemId` and `workItems`; `swarm.plan` refuses an id no work file holds, the way `workstream.link` does.
2. The swarm takes the item **once** — one durable claim, one `attempt` link: its run tree is the item's attempt, and the per-task runs show through `runs.children` (`runs/contracts.ts:539`). It does not call `backlog.start` per task (that would claim once more per attempt) nor link every task as its own attempt, which would read as N independent tries at the whole item.
3. The coordinator thread `workstream.link`s `workItems` once, so the Work card names the work with no new node kind and no repeated node (a task thread does not link it again).
4. The landing raises **one** review gate on everything that landed, a writing join included (D7); accepting it moves the item to done through the existing backlog observe on `reviews.accept`; a person accepts, no agent closes.
5. Evidence: `Work-Item` / `Work-Done` trailers on the landing update the recap and changelog; one receipt comment on the item carries the run tree's cost, claim checks and proof links; `backlog.sync` forwards that comment, and never a status the swarm typed itself.
6. `swarm.status` adds the item's state to its own rollup, so the item row answers "what is left?" without opening threads.

**Not building**, so a later reader does not infer it: a new workstream node kind, a swarm board, an ask entity, a second sync, or agent-owned status. Both Flash seats in the separate work-items round independently proposed a per-item proof contract with a signed receipt; it is recorded as `CANDIDATE` in that research doc, not a prerequisite for S1–S5.

## 8. Resume here

| Item                       | State                    | Next                                                                                                                   |
| -------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Inventory (§1)             | ✓ verified at `190c0f28` | Re-grep if a fan-out operation lands elsewhere before S1 starts.                                                       |
| Child start loop (§1.21)   | ○ design, unbuilt        | Lift `best-of`'s thread + workspace { base } + `agent.run` + `runs.watch` loop and swap its 250 ms sleep for `makeStagger`; no change to `agent.delegate`. |
| S1 `swarm.plan`            | ○ nothing built          | The packet Schema, the refusals, the two lifted functions (workflows' layer planner, plans' ownership rule) and its tests. |
| S2 fan-out + prefix        | ○                        | After S1: the two-child probe — the second child's **first** call shows `cachedTokens > 0`; the spec-only control arm is lower. |
| S3 claims + landing + join | ○                        | After S2; starts with the changed-paths read (G10) and the writing join as a claimed task.                              |
| S4 retries + budget        | ○                        | After S3.                                                                                                              |
| S5 measurement             | ○                        | After S4: `bench/swarm` + `evals` arms, numbers in §5.                                                                  |
| S6 UI                      | ○                        | Only if §5 clears the gate.                                                                                            |
| Item link (option A, §7)   | ○                        | With S1: the `itemId` / `workItems` fields, the refusal for an unknown id, and the `attempt` + `workstream.link` wiring at `swarm.start`. |

**Resume here:** nothing built; this file is the design only, and the council findings of 2026-12-08 are folded in (§5
gate at N=5, the swarm-owned start loop, dependency inputs, the cache probe on the second child's first call, the writing
join before the landing, the person's budget). Next is S1 (`swarm.plan`, read-only, spend-free) together with the §7 item
link; code waits on the lead's Opus seat and the blind council.
