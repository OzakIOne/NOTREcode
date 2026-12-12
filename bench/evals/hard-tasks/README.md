# Hard eval tasks (bench, not a project's set)

Eight tasks for measuring whether a reasoning-effort setting pays, for round 2 of
[`../flash-effort-2026-12-07.md`](../flash-effort-2026-12-07.md). They live here, not in `.maocode/evals`, because they
are a bench instrument: a task set that a run calibrates and replaces, not the repository's own role comparison (which
`plugins/evals/test/project-tasks.test.ts` gates).

| Task                   | What it makes the agent do                                                   | Why it is hard                                                                                                                            |
| ---------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `hard-tz-dst`          | Fix day buckets that drift with the machine timezone                         | The public test only fails under a timezone with DST; the fix must hold across a DST change, a month end and a leap day                   |
| `hard-rank-ties`       | Rank a leaderboard with ties, disqualifications and two-decimal rounding     | Four rules at once (tiebreak, drop, normalize, no mutation); the obvious sort passes one test and fails three                             |
| `hard-csv`             | Write RFC 4180 CSV quoting from a one-line `join`                            | Quoting, quote doubling, CRLF, no trailing newline, empty cells; only two of seven cases are public                                       |
| `hard-cache`           | Fix a TTL cache that never expires                                           | Three bugs: expiry on read, a read counting as a use, least-recently-used eviction; the public test catches one                           |
| `hard-join-invoices`   | Join teams, members and invoices into one exact `report.json`                | Ten data files, integer cents, sorting on three levels, an error list for unknown members; the check is an exact deep compare             |
| `hard-plan-then-build` | Write `PLAN.md` first, then implement `windows()` to a spec                  | A plan the checks inspect (heading, numbered steps, the files it must name) plus hidden edge cases in the code                            |
| `hard-delegate-review` | Fix three modules through three subagents, then review and write `REVIEW.md` | Delegation and review are the task, not an accident: one module per child, a review file naming each, and the harness records `subagents` |
| `hard-multi-bug`       | Diagnose five failing tests down to three root causes                        | Two modules share a helper whose doc comment is the contract (NaN clamps to `min`); a naive fix leaves them failing                       |

## Running them

The eval runner loads installation tasks from `<NOTRECODE_HOME>/evals`, so copy this directory's task files and fixtures
there:

```sh
H=$HOME/scratch-home
mkdir -p "$H/evals"
cp -R bench/evals/hard-tasks/fixtures "$H/evals/"
cp bench/evals/hard-tasks/*.eval.json "$H/evals/"
NOTRECODE_HOME=$H mao evals tasks --json | grep hard-
```

Then name the eight ids in a plan (`tasks`) and run `mao evals run --input …`. Both configurations in a comparison must
get the same task hashes; `evals.results` records them per row.

## Proving the set before it spends a token

```sh
node bench/evals/hard-tasks/verify.ts
```

Every task's starting files must fail at least one scorer, and its reference solution under `solutions/` must pass all of
them. The reference solutions are also what a dry run replays; they are not part of a run's workspace.
