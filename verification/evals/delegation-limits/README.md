# Delegation limits eval set

Six small tasks where subagents could help, and one where they should not, run with `notre evals` under the delegation
and workflow settings, to set their defaults from measurements.

## What the runs found

Fifty-one runs on DeepSeek V4.1 Flash through OpenCode Go, one scratch home per run, set the defaults:

1. `workflows.concurrency` defaults to 4 (max 8). Only 4 and 8 passed both tasks; 4 was the fastest and cheapest, 8
   cost twice as much for no time saved, and 1 or 2 serialised into long runs that hit the rate limit or the timeout.
2. `delegation.maxTasksPerCall` is 8 and `delegation.maxChildren` matches it, so a full call fits: a lower child cap is
   checked first and refuses every full call before the task count is read. More children at once did not finish sooner.
3. `delegation.maxDepth` stays 2: deeper nesting started many more threads for the same task, doubled the cost and lost
   more runs to rate limits.
4. `models.retry` must outlast a provider's rate-limit window: with 2 quick retries every delegating run failed on a
   429 on the coordinator's own turn; with about 6 retries from 2 s, most passed. The binding limit is the provider's
   request rate, not notrecode's caps.
5. A "plan the work as a dependency graph" nudge in the default agent's prompt does not make it delegate: it plans, then
   rightly keeps work it can finish in one turn, for 20% more tokens. Only an agent that may not edit delegates, so
   delegation is a role (the `coordinator` preset, without the write tools), not advice to the default agent.

A headless `notre -p` waits for the subagents its turn delegated; before that, an eval of delegation measured only the
coordinator's first turn. Eval rows count the subagent threads each run started and carry the failure reason.

## Tasks

The task files live with the repository's other eval tasks, in [`.notrecode/evals/`](../../../.notrecode/evals) (`dl-*`), each
with a fixture and deterministic scorers; `plugins/evals/test/project-tasks.test.ts` proves each fixture fails its
scorers and its scripted solution passes them.

| Id                     | Shape                                  | Checked by                                              |
| ---------------------- | -------------------------------------- | ------------------------------------------------------- |
| `dl-fix-eight-modules` | 8 independent one-bug modules          | `node --test`, tests unchanged (checksum)               |
| `dl-three-packages`    | 9 stubs in 3 packages (nested fan-out) | `node --test`, tests unchanged                          |
| `dl-service-errors`    | research fan-out over 6 services' logs | `report.json` against the expected counts and top codes |
| `dl-locale-fill`       | 6 locale files to fill from a glossary | every locale equals the expected map; en/glossary kept  |
| `dl-spec-client`       | pipeline: pick a version, then use it  | `src/client.js` exports, README line, specs unchanged   |
| `dl-single-rename`     | one rename in one file: do not split   | `node --test`, no `calc` left, other files unchanged    |

## Plans

| Plan                | Configurations                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------ |
| `plans/core.json`   | `solo` (delegation and workflows off), `default`, `nudge`, `delegate` on all six tasks     |
| `plans/limits.json` | `delegation.maxTasks` 4 / 8 / 16 and `workflows.concurrency` 1 / 2 / 4 / 8 on two fan-outs |
| `plans/depth.json`  | `delegation.maxDepth` 1 / 2 / 3 on three-packages and fix-eight-modules                    |

`nudge` is the soft instruction variant (plan a dependency graph, delegate independent real work, keep small work);
`delegate` and the `wf-*` configurations tell the agent to coordinate and not to edit files itself, so the limits are
exercised. The limits and depth plans also set `models.retry` to 6 retries (2 s base, 30 s cap): with the default
2 quick retries every delegating run failed on the provider's rate limit. `delegation.maxTasks` and
`workflows.concurrency` are settings the pending delegation-settings change adds:
until it lands, those configurations fail their setup with the setting named.

## Run

```sh
# Real run on DeepSeek V4.1 Flash through OpenCode Go (about $0.02 per configuration of the core plan):
NOTRECODE_SECRET_OPENCODE_GO_WORK="$(secret get opencode-go-work)" verification/evals/delegation-limits/run.sh verification/evals/delegation-limits/plans/core.json
# The pipeline only, scripted model, no tokens:
verification/evals/delegation-limits/run.sh verification/evals/delegation-limits/plans/core.json --dry
```

`run.sh` makes a scratch home (kept when `EVAL_HOME` names one), links the tasks into it, enables the evals plugin
with this checkout's `notre` and the OpenCode Go account, prints `notre evals estimate`, then writes `notre evals run`'s JSON to
`results/<plan>-<time>.json`. Each run has its own scratch home and workspace (the evals plugin), one at a time. Run it
on a test host, not on a working machine: a delegating run starts several agent turns at once.
