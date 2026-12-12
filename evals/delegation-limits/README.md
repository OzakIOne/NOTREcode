# Delegation limits eval set

Six small tasks where subagents could help, and one where they should not, run with `mao evals` under the delegation
and workflow settings, to set their defaults from measurements. Results and the recommendation:
[docs/research/delegation-limits-evals-2026-12-06.md](../../docs/research/delegation-limits-evals-2026-12-06.md).

## Tasks

The task files live with the repository's other eval tasks, in [`.maocode/evals/`](../../.maocode/evals) (`dl-*`), each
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
NOTRECODE_SECRET_OPENCODE_GO_MATHIAS="$(secret get opencode-go-mathias)" evals/delegation-limits/run.sh evals/delegation-limits/plans/core.json
# The pipeline only, scripted model, no tokens:
evals/delegation-limits/run.sh evals/delegation-limits/plans/core.json --dry
```

`run.sh` makes a scratch home (kept when `EVAL_HOME` names one), links the tasks into it, enables the evals plugin
with this checkout's `mao` and the OpenCode Go account, prints `mao evals estimate`, then writes `mao evals run`'s JSON to
`results/<plan>-<time>.json`. Each run has its own scratch home and workspace (the evals plugin), one at a time. Run it
on a test host, not on a working machine: a delegating run starts several agent turns at once.
