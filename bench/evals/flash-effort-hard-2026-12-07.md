# DeepSeek 4.1 Flash on hard tasks: reasoning effort `high` vs `auto` (2026-12-08)

**Verdict: on tasks hard enough that runs fail, `high` passed 24/24 against `auto` 20/24, at the same total spend,
so its cost per pass is 15% lower — but it takes 39% longer, and most of the gap is one task plus two runs that parked.
The two settings still do not separate cleanly on quality.**

Round 1 ([`flash-effort-2026-12-07.md`](flash-effort-2026-12-07.md)) hit a ceiling: ten project tasks, 30/30 both
arms, and `high` cost 8% more for nothing. These eight bench tasks
([`hard-tasks/`](hard-tasks/README.md), 24 runs per arm) were built to leave some runs failing, and they do: `auto`
fails 4 of 24, `high` fails none.

## Results

| Metric                                                     |     `auto` (no effort field) | `high` (`reasoning_effort: "high"`) |
| ---------------------------------------------------------- | ---------------------------: | ----------------------------------: |
| Runs / passed (a completed turn and every check)           |                24 / 20 (83%) |                      24 / 24 (100%) |
| Runs whose checks passed (a parked turn counted as passed) |                22 / 24 (92%) |                      24 / 24 (100%) |
| Cost per pass, run completion required                     |                      $0.0060 |                             $0.0052 |
| Cost per pass, checks only                                 |                      $0.0055 |                             $0.0052 |
| Cost of the whole arm                                      |                       $0.121 |                              $0.124 |
| Cost per run                                               |                      $0.0050 |                             $0.0052 |
| Wall mean / median (s)                                     |                  70.3 / 62.3 |                         99.2 / 86.5 |
| Input tokens (cache reads)                                 | 2,892,273 (2,610,304, 90.2%) |        3,316,007 (3,034,624, 91.5%) |
| Output tokens (reasoning)                                  |      117,743 (48,574, 41.2%) |             121,113 (51,751, 42.7%) |
| Tool calls                                                 |                          302 |                                 329 |
| Subagent threads                                           |                            9 |                                   9 |

### Per task (3 attempts each)

| Task                   | pass auto | pass high | cost per pass auto | cost per pass high | wall mean s (auto → high) | reasoning tok (auto → high) |
| ---------------------- | :-------: | :-------: | -----------------: | -----------------: | ------------------------: | --------------------------: |
| `hard-cache`           |    3/3    |    3/3    |            $0.0063 |            $0.0041 |                 110 → 100 |               8,368 → 4,125 |
| `hard-csv`             |    3/3    |    3/3    |            $0.0069 |            $0.0051 |                   86 → 94 |              11,250 → 8,343 |
| `hard-delegate-review` |    1/3    |    3/3    |            $0.0295 |            $0.0135 |                  83 → 150 |             10,365 → 21,810 |
| `hard-join-invoices`   |    3/3    |    3/3    |            $0.0026 |            $0.0023 |                   46 → 71 |               2,464 → 1,967 |
| `hard-multi-bug`       |    3/3    |    3/3    |            $0.0027 |            $0.0043 |                   60 → 76 |               2,941 → 4,323 |
| `hard-plan-then-build` |    3/3    |    3/3    |            $0.0017 |            $0.0030 |                   38 → 48 |                 1,091 → 948 |
| `hard-rank-ties`       |    3/3    |    3/3    |            $0.0049 |            $0.0045 |                  80 → 120 |               7,460 → 4,971 |
| `hard-tz-dst`          |    1/3    |    3/3    |            $0.0161 |            $0.0045 |                  60 → 135 |               4,635 → 5,264 |

Every arm row carries its checks, so the two failure rows above are inspectable in the raw JSON.

## What the numbers say

1. **The pass-rate gap is four runs, and two of them are not a quality difference.** `hard-tz-dst` failed twice for
   `auto` with `the turn ended waiting` while **every checker had scored 1.0**: the turn parked on a wait (the run's
   own rate-limit/await path) and the harness requires a completed turn, so it scored 0. Counted by checks, `auto` is
   22/24. The other two are real: `hard-delegate-review` passed 1/3 for `auto` against 3/3 for `high`, where the
   coordinator had to delegate three subtasks, review the children's work and write `REVIEW.md`.
2. **Cost per pass is where `high` wins, and only because it stops paying for failures.** The arms spent within 2.7%
   of each other ($0.121 against $0.124), but `auto`'s failed runs still cost
   tokens: at equal pass counts the price per pass would be the same, and the whole "cost per pass" advantage is 4
   runs that did not finish. A failing run is the expensive run, not a slow one.
3. **`high` buys its extra pass with time, not with much more money.** Wall rose 39% at the median (86.5 s against
   62.3 s), input tokens 14.7%, output 2.9% and reasoning 6.5%. The effort setting is not free, but at these prices
   (+$0.003 for the whole arm) the wall time is the real cost.
4. **The delegation task is the one place the setting visibly mattered.** `hard-delegate-review` was the only task
   with a real `auto` failure on every attempt (1/3), and the only one where `high`'s reasoning jumped (21,810 against
   10,365 tokens): a multi-step, multi-agent task is where deliberation pays.
5. **The task set is still mostly a ceiling.** Before the 3 repeats, a one-shot calibration of the same eight tasks
   had `auto` pass 7/8 (`mxdthxb0-3iuh`); hardening four tasks (`hard-csv`, `hard-tz-dst`, `hard-join-invoices`,
   `hard-plan-then-build`) then made 1 of those 4 fail on a recheck, so the final 83% is the measured result, not a
   task set tuned to a number. Getting a genuine ~50% ceiling for this model needs judged or much larger work: a
   single-file deterministic task is exactly what a reasoning model does well.

## Recommendation

1. **Flash helpers on multi-step work (delegation, refactors, anything with more than one kind of failure): set
   `high`.** It passed every hard task, the only real differential was the delegated review, and the price difference
   was 2.7% of the arm; the 39% wall penalty is the trade to name.
2. **Flash helpers on short, deterministic tasks: leave effort unset.** Round 1 measured `high` at 8% more cost and
   12% slower with no pass difference on ten such tasks; that result stands.
3. **maocode's default profile: keep no effort default.** A global `high` would slow every trivial turn by ~40%. If
   the owner wants one profile knob instead of per-role choices, the defensible split is the one above: unset by
   default, `high` on the executor/delegation roles that run multi-step work.
4. **Do not read the 20/24 against 24/24 as a quality proof.** n = 3 per task, one real task differs, and two of the
   four failures were parked turns. A stronger design is the next step if this decision matters: same account for both
   arms, 5 repeats, and the two judge-scored tasks (`plan-lockout`, `ui-copy`).

## Method

| What                          | How                                                                                                                                                                                                                                                                                                                               |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Harness                       | `mao evals run` (`plugins/evals` at `ebadd8b2`), 8 bench tasks from [`hard-tasks/`](hard-tasks/README.md), `repeats: 3`, one arm per invocation, arm `auto` then arm `high`, **one run at a time**                                                                                                                                |
| Host                          | `cachyos-x8664-alex` (12 cores, load 7–15 through the runs), a scratch home per arm under `~/fleet/evals/home-<arm>`, never the owner's Mac and never `~/.maocode`                                                                                                                                                                |
| Model                         | `opencode-go/deepseek-v4.1-flash` through the OpenCode Go gateway, called by `mao -p --output-format stream-json --yes`                                                                                                                                                                                                           |
| Arm `high`                    | `agent-loop.reasoningEffort: high` in each run's scratch home → the body carries `"reasoning_effort": "high"`                                                                                                                                                                                                                     |
| Arm `auto`                    | the setting is absent and `models.reasoningEfforts` is empty → **no `reasoning_effort` field is sent**                                                                                                                                                                                                                            |
| Accounts                      | both API-key accounts registered in every run home by `secret:` reference (values from the local DSH credential store, passed as `NOTRECODE_SECRET_*` env, never written or printed); `auto` ordered mathias→alex, `high` alex→mathias, the other as the 429 fallback. **`auto` ran on mathias, `high` on alex** — see the limits |
| Agent policy                  | `approvals.mode: full-access`, `agent-loop.questions` off, per-run budget 400,000 µ$ ($0.40), turn timeout 420 s, no memory, no project config beyond the fixture                                                                                                                                                                 |
| Reasoning tokens, cache reads | recorded by the usage store and copied into every eval row by `28278f50` (`EvalResult.reasoningTokens`, `cachedTokens`); no instrumentation patch this round                                                                                                                                                                      |
| Cost                          | exact, from `@maocode/models`' price for the model ($0.15/M input, $0.60/M output, $0.003/M cached), summed per run by the provider path                                                                                                                                                                                          |
| Task set                      | the eight tasks under [`hard-tasks/`](hard-tasks/README.md), each proven to fail its starting files and pass its reference solution by `node bench/evals/hard-tasks/verify.ts`                                                                                                                                                    |

Both arms together cost $0.245; each plan accepted 4,000,000 µ$ ($4.00).

## Limits

1. **The arms ran on different accounts again** (mathias for `auto`, alex for `high`), which is how the two accounts
   share the load, but it also means a parked rate-limit wait on one account lands in that arm's pass rate. The two
   `hard-tz-dst` failures look exactly like that; a same-account rerun is the clean follow-up.
2. **n = 3 per task.** 20/24 against 24/24 is four runs; with two of them parked and one task (`hard-delegate-review`)
   carrying the rest of the difference, the honest claim is "no evidence that `high` hurts, and it passed everything",
   not "high is 17 points better".
3. **Parked turns count as failures.** The harness requires `state: completed`; a run that parked on a wait after
   passing every checker scored 0. The table shows both numbers for that reason.
4. **The set is still a ceiling** (see point 5 above): what it can measure is the cost of a failure and the behaviour of
   a multi-step delegation, not a general quality difference on this model.

## Appendix: raw rows

`bench/evals/flash-effort-hard-2026-12-07.json` holds the 48 runs: arm, task, attempt, pass, score, millis, input,
cached, output, reasoning tokens, cost, tool calls, subagents, stopped and the failure detail. The plans (tasks,
configs, settings, budget, timeout, accepted total) are under `arms.<arm>.plan`.
