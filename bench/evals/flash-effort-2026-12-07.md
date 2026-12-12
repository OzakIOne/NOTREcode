# DeepSeek 4.1 Flash: reasoning effort `high` vs `auto` (2026-12-07)

**Verdict: `auto` wins on cost at equal quality.** On 10 deterministic maocode eval tasks, 3 repeats each, `high` passed
exactly as often as `auto` (30/30 runs each), spent 24% more reasoning tokens, 8% more output tokens, 6% more prompt
tokens and 8% more money — $0.119 against $0.111 for the whole arm — and was slower at the median (55.1 s against 49.2 s
per run). The two arms were the same model on the same gateway: `auto` sent **no `reasoning_effort` field at all** (the
gateway's own default), `high` sent `"reasoning_effort": "high"`. The field is real — it moved reasoning volume by a
third at the median — but on this task class it bought nothing.

## Results

### Both arms, 10 tasks × 3 repeats (30 runs each)

| Metric                  | `auto` (no effort field) | `high` (`reasoning_effort: "high"`) | Δ high vs auto |
| ----------------------- | -----------------------: | ----------------------------------: | -------------: |
| Runs / passed           |                    30/30 |                               30/30 |                |
| Pass rate               |                     100% |                                100% |                |
| Wall mean (s)           |                     56.6 |                                58.8 |          +3.9% |
| Wall median (s)         |                     49.2 |                                55.1 |         +12.0% |
| Model calls             |                      231 |                                 240 |          +3.9% |
| Tool calls              |                      435 |                                 447 |          +2.8% |
| Input tokens            |                4,129,471 |                           4,351,325 |          +5.4% |
| of which cache reads    |        3,732,224 (90.4%) |                   3,921,536 (90.1%) |                |
| Output tokens           |                   66,378 |                              71,974 |          +8.4% |
| of which reasoning      | 21,344 (32.2% of output) |            26,384 (36.7% of output) |         +23.6% |
| Cost (µ$)               |                  110,605 |                             119,424 |          +8.0% |
| Cost per run (µ$)       |                     3687 |                                3981 |          +8.0% |
| Cost (USD)              |                   $0.111 |                              $0.119 |                |
| Account that paid       |      opencode-go_mathias |                    opencode-go_alex |                |
| Effort seen on the wire |                     None |                                high |                |

### Per task (3 attempts each)

| Task                    | pass auto | pass high | wall mean s (auto → high) | output tok (auto → high) | reasoning tok (auto → high) | cost µ$ (auto → high) | tool calls (auto → high) |
| ----------------------- | :-------: | :-------: | ------------------------: | -----------------------: | --------------------------: | --------------------: | -----------------------: |
| `dl-fix-eight-modules`  |    3/3    |    3/3    |                   91 → 78 |            5,807 → 6,497 |                 804 → 1,553 |        11,080 → 9,729 |                  79 → 77 |
| `dl-service-errors`     |    3/3    |    3/3    |                   75 → 62 |          10,929 → 10,080 |               3,960 → 3,403 |       16,221 → 15,599 |                  34 → 41 |
| `dl-single-rename`      |    3/3    |    3/3    |                   41 → 55 |            2,263 → 4,305 |                 412 → 1,546 |         4,720 → 8,963 |                  20 → 26 |
| `dl-three-packages`     |    3/3    |    3/3    |                   67 → 69 |          12,705 → 11,254 |               3,713 → 3,390 |       14,584 → 13,240 |                  94 → 70 |
| `fix-failing-test`      |    3/3    |    3/3    |                   53 → 51 |            4,503 → 3,923 |               1,721 → 1,949 |        9,989 → 11,809 |                  26 → 28 |
| `fix-pagination`        |    3/3    |    3/3    |                   45 → 46 |            2,961 → 2,104 |                   725 → 519 |        10,252 → 9,444 |                  22 → 21 |
| `orders-summary`        |    3/3    |    3/3    |                   35 → 37 |            4,865 → 6,184 |               1,922 → 2,137 |        7,897 → 11,354 |                  18 → 30 |
| `refactor-split-module` |    3/3    |    3/3    |                   76 → 86 |          13,758 → 14,911 |               6,069 → 7,585 |       20,698 → 23,061 |                  67 → 74 |
| `rename-across-files`   |    3/3    |    3/3    |                   46 → 55 |            5,198 → 5,809 |               1,421 → 1,935 |        10,740 → 8,815 |                  53 → 52 |
| `todo-report`           |    3/3    |    3/3    |                   38 → 49 |            3,389 → 6,907 |                 597 → 2,367 |         4,424 → 7,410 |                  22 → 28 |

### Where the money goes (list price, shortest path)

- `auto`: uncached prompt 59,587 µ$ (54%), cache reads 11,197 µ$ (10%), output 39,827 µ$ (36%) → 110,611 µ$
- `high`: uncached prompt 64,468 µ$ (54%), cache reads 11,765 µ$ (10%), output 43,184 µ$ (36%) → 119,417 µ$

The harness' own per-run tokens and cost and the provider-side measurement agree to the token on all 60 runs
(`inputTokens`, `outputTokens` and `costMicros` in `runs[].harness` and `runs[].usage` in the raw JSON are identical),
so the table's numbers are not an estimate.

### What the numbers say

1. **No pass-rate difference, and the tasks could not have shown one.** All 60 runs passed every deterministic scorer. A
   30-run arm with zero failures only bounds a real difference below roughly 10 points, so this is "no evidence that
   `high` helps", not "proven equal": the task set is too easy for a quality comparison.
2. **`high` spends more everywhere it can.** +23.6% reasoning tokens (21,344 → 26,384), +8.4% output tokens, +3.9% model
   calls, +5.4% input tokens. The extra calls explain most of the rest: each turn's reasoning is a little longer, so the
   loop takes a few more steps, so more prompt is re-sent.
3. **Per task it is mixed, and noise-sized.** `high` was cheaper on 4 of 10 tasks (`dl-three-packages` −9%,
   `rename-across-files` −18%, `dl-service-errors` −4%, `dl-fix-eight-modules` −12%) and dearer on 6, by up to +89%
   (`todo-report`, where its reasoning tokens quadrupled: 597 → 2,367). With 3 runs per cell those per-task numbers are
   anecdotes, not a signal; the aggregate is the finding.
4. **Caching is identical, so cost tracks tokens.** 90.4% of input tokens were cache reads in `auto`, 90.1% in `high`:
   `high` does not disturb the prefix cache. At list price 54% of the spend is uncached prompt, 36% output and 10% cache
   reads, so an 8% output increase plus a 6% prompt increase is an 8% bill.
5. **`auto` means "send nothing".** `models.reasoningEfforts` is empty on a default install, so the models plugin's
   `reasoning-default` contribution never joins and the request carries no effort field. That is why `auto` is not a
   third value the gateway recognises: it is the gateway's own behaviour, and the gateway's default sits _below_
   `reasoning_effort: "high"` in reasoning volume (median 536 vs 721 reasoning tokens per run).

## Recommendation

1. **Flash helpers: `auto` — leave `agent-loop.reasoningEffort` unset.** A delegated executor that already passes its
   deterministic checks gains nothing measurable from `high` and costs 8% more per arm; at helper volumes that is the
   whole difference. Keep `high` as a per-call choice (`agent.run { reasoningEffort: 'high' }`) for hard, ambiguous or
   plan-shaped work, where this eval has no data.
2. **maocode's default profile: keep no effort default.** Do not set `agent-loop.reasoningEffort` in the installation
   profile, and do not add one to `models.reasoningEfforts`: a default of `high` would make every Flash turn ~8% dearer
   on evidence that shows no gain. If a role wants deliberation, set it on that agent (`agents`) or template, not
   globally.
3. **Measure quality where it can differ.** The two judge-scored tasks (`plan-lockout`, `ui-copy`) were left out on
   purpose (a second model, a second bill, rubric variance). If the question becomes "does `high` plan better?", run
   those two, not these ten.
4. **Close the measurement gap.** maocode parses `reasoning_tokens` from the provider into `Finish.usage.reasoningTokens`
   but `usage.record` drops it, so neither `mao usage` nor `evals.results` can show reasoning tokens and this eval needed
   a local patch to see them. Adding `reasoningTokens` to the usage record and store (and `cachedTokens`/`reasoningTokens`
   to `EvalResult`) would make an effort eval a table on main instead of an instrumented run.

## Method

| What                                   | How                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Harness                                | `mao evals run` (`plugins/evals`), 10 project tasks from `.maocode/evals/*.eval.json`, `repeats: 3`, one configuration per arm, two `evals.run` invocations (one per arm) started together at 22:12 Europe/Paris, both finished by 22:40                                                                                                                                                                                                                                                                                                |
| Checkout                               | maocode `ee55a85f` (main@origin at run time) plus the uncommitted observation patch in Appendix B                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Model                                  | `opencode-go/deepseek-v4.1-flash` through the OpenCode Go gateway, exactly as `mao -p` calls it (`reasoning: 'reasoning_effort'` in `plugins/models/src/opencode-go.ts`)                                                                                                                                                                                                                                                                                                                                                                |
| Arm `high`                             | `mao config set agent-loop.reasoningEffort high` in the run's scratch home → the turn names `reasoningEffort` → the body carries `"reasoning_effort": "high"`                                                                                                                                                                                                                                                                                                                                                                           |
| Arm `auto`                             | the setting is absent and `models.reasoningEfforts` is empty, so no `reasoning_effort` field is sent                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Proof of the arm                       | every model call's `Finish.reasoningEffort` was recorded: `auto` rows carry `null`, `high` rows carry `high` (raw JSON `usageCalls[].effort`; this is the same field `plugins/agent-loop/test/reasoning-effort.test.ts` pins)                                                                                                                                                                                                                                                                                                           |
| Isolation                              | each run gets its own scratch home and workspace under `.tmp/scratch-<arm>/`, removed afterwards; the live `~/.maocode` was never touched by a run                                                                                                                                                                                                                                                                                                                                                                                      |
| Agent policy                           | approvals full auto, `agent-loop.questions` off, per-run budget 300,000 µ$ ($0.30), turn timeout 420 s, no memory, no project config beyond the task fixture                                                                                                                                                                                                                                                                                                                                                                            |
| Accounts                               | both OpenCode Go API-key accounts (`opencode-go_mathias`, `opencode-go_alex`) registered in every run home by `secret:` reference, resolved from the local DSH credential store (never printed); `auto` ordered mathias→alex and `high` alex→mathias, and `priority` routing used the first usable one with the other as the 429 fallback. Every call of `auto` went to mathias and every call of `high` to alex, with no fallback to the other account recorded; the two arms therefore also spread their load across the two accounts |
| Tasks                                  | 10 tasks: 4 coding fixes, 4 multi-file/delegation-shaped edits, 2 aggregations; all deterministic scorers at threshold 1, no judge, so only one model is billed                                                                                                                                                                                                                                                                                                                                                                         |
| Skill-load tasks                       | the 3 `bench/prompt-cache` tasks are **not on main** (`bench/prompt-cache/` does not exist), so they were not run                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Host                                   | this Mac (Apple M4, macOS), not cachyos: its load average sat at 21–28 all session and the rule is to use it only below 20. Both arms ran concurrently on the same host and network, so host conditions are shared; wall times are therefore comparable but absolute numbers include two concurrent agent loops                                                                                                                                                                                                                         |
| Reasoning tokens, cache reads, account | measured from the provider's own `Finish` usage by the local patch in Appendix B: one JSONL line per model call with `inputTokens`, `cachedTokens`, `outputTokens`, `reasoningTokens`, `costMicros`, `account`, `effort`, tagged with the eval cell                                                                                                                                                                                                                                                                                     |
| Cost                                   | exact, from `@maocode/models`' opencode-go catalog ($0.15/M input, $0.60/M output, $0.003/M cached input), summed per call by the provider path (`costMicros` on each `Finish`); `costEstimated` is false on every run                                                                                                                                                                                                                                                                                                                  |
| Wall time                              | the harness' own `millis` per run: scratch setup, `mao` boot, the whole turn, and the scorer commands                                                                                                                                                                                                                                                                                                                                                                                                                                   |

The 60 runs cost **$0.230** in total against the 900,000 µ$ ($0.90) each arm accepted.

### What each run actually did

```
mao -p --output-format stream-json --yes --model opencode-go/deepseek-v4.1-flash '<task prompt>'
```

in a fresh home, with `agent-loop.questions` off, a 300,000 µ$ budget and a 420 s stop. The agent had maocode's own
tools (`fs.*`, `shell.run`, `glob`, `grep`) inside its scratch workspace and nothing else.

## Limits

1. **n = 3 per task per arm, and every task passed.** The pass rate cannot discriminate below ~10 points per arm, and
   these ten tasks are single-shot fixes of one to thirteen files, not long or ambiguous work.
2. **The tasks that could show a quality difference were excluded.** `plan-lockout` and `ui-copy` are judge-graded; they
   would need a judge model and a rubric, so this eval says nothing about plan or copy quality.
3. **The arms ran on different accounts** (mathias vs alex) at the same time. Both are OpenCode Go API-key accounts of
   the same plan class, but an account-level latency or throttling difference would land in the wall-time column. The
   token and cost columns do not depend on the account.
4. **The wall times include two concurrent agent loops** on one Mac, plus CLI boots and scorer commands. They compare the
   arms fairly; they are not "time to finish a task on a quiet machine".
5. **Reasoning tokens are the provider's count, not a tokenizer's.** `usage.reasoningTokens` comes from
   `completion_tokens_details.reasoning_tokens` on the OpenAI-compatible response, which the gateway sends; no estimate is
   involved.

## Appendix A: the 10 tasks

| Task                    | What it asks                                                      | Role       | Scorers                                                       | Task hash (sha256, first 12) |
| ----------------------- | ----------------------------------------------------------------- | ---------- | ------------------------------------------------------------- | ---------------------------- |
| `fix-failing-test`      | Fix the bug a failing test shows, without touching the test       | `executor` | command, file-equals, command                                 | `82722c0dabdc`               |
| `fix-pagination`        | Fix pagination so its tests pass (one file, control task)         | —          | command, command, command                                     | `20e81ee97111`               |
| `refactor-split-module` | Split a module into one file per function, tests included         | `executor` | command, command, command, command, command, command, command | `3a905f74f1e0`               |
| `rename-across-files`   | Rename a function across thirteen files and its test              | —          | command, command, command                                     | `e3ef61eb0f53`               |
| `dl-single-rename`      | Rename one function in one file (a task that should not be split) | —          | command, command, command                                     | `2f750382a66a`               |
| `dl-fix-eight-modules`  | Fix eight independent modules (parallel edits across files)       | —          | command, command                                              | `2c70ca9853db`               |
| `dl-three-packages`     | Implement nine stubs across three packages (nested fan-out)       | —          | command, command                                              | `bd9664512c08`               |
| `dl-service-errors`     | Error report across six services (research fan-out)               | —          | json-schema, command                                          | `e98eb2285623`               |
| `todo-report`           | Collect every TODO comment across eleven files into a report      | —          | command, command                                              | `c1f5f184bedb`               |
| `orders-summary`        | Summarise twelve order files into one report                      | —          | json-schema, command, command                                 | `08d4f76540dc`               |

## Appendix B: the observation patch (uncommitted)

Both arms ran against this checkout plus the diff below. It only observes: it writes the provider's own `Finish` usage to
a JSONL file named by `NOTRECODE_EVAL_USAGE_FILE`, and tags each run's child process with its eval cell
(`NOTRECODE_EVAL_CELL`) so rows can be joined. It changes no prompt, tool, model request or scorer. It was reverted before
the report was committed.

```diff
diff --git a/plugins/evals/src/runner.ts b/plugins/evals/src/runner.ts
index 6640dc9348..b781dd5369 100644
--- a/plugins/evals/src/runner.ts
+++ b/plugins/evals/src/runner.ts
@@ -107,6 +107,8 @@ class SetupRefused extends Data.TaggedError('SetupRefused')<{ readonly message:
   readonly cwd: string
   readonly home: string
   readonly script: string | undefined
+  /** Local eval instrumentation (uncommitted): the cell this run is, so per-call usage rows can be joined back. */
+  readonly cell?: string | undefined
 }

 interface RunCell {
@@ -336,7 +338,12 @@ onNone: () => ({ home: null, project: null, trusted: false }),
     services.spawner.spawn(
       ChildProcess.make(cli.command, [...cli.args, ...args], {
         cwd: place.cwd,
-        env: { NOTRECODE_HOME: place.home, NOTRECODE_SCRIPTED_MODEL: place.script, NO_COLOR: '1' },
+        env: {
+          NOTRECODE_HOME: place.home,
+          NOTRECODE_SCRIPTED_MODEL: place.script,
+          ...(place.cell === undefined ? {} : { NOTRECODE_EVAL_CELL: place.cell }),
+          NO_COLOR: '1',
+        },
         extendEnv: true,
         stdout: 'pipe',
         stderr: 'pipe',
@@ -469,7 +476,7 @@ onNone: () => ({ home: null, project: null, trusted: false }),
         }
         const script = input.dry ? path.join(root, 'script.json') : undefined
         if (script !== undefined) yield* fs.writeFileString(script, JSON.stringify(cell.task.script ?? []))
-        const place = { cwd: workspace, home, script }
+        const place = { cwd: workspace, home, script, cell: `${input.evalId}:${cell.task.id}:${cell.config.label}:${cell.attempt}` }
         // Runs before the scratch directory is removed: the home's process supervisor, and what the agent started under
         // it, outlive the turn and kept writing into the home and workspace while they were removed (ENOTEMPTY). A run
         // that never started one has no registration file, and skips the extra `mao` start.
diff --git a/plugins/models/src/models-plugin.ts b/plugins/models/src/models-plugin.ts
index d9e8f341ee..37349aa136 100644
--- a/plugins/models/src/models-plugin.ts
+++ b/plugins/models/src/models-plugin.ts
@@ -1,3 +1,4 @@
+import { appendFileSync } from 'node:fs'
 import { contributeUi } from '@maocode/runtime-contracts/ui'
 import { modelsSettingsSection } from './ui-metadata.ts'
 import { contribute, definePlugin, invoke, type InvokeError, Kernel } from '@maocode/kernel'
@@ -75,20 +76,48 @@
   ...(timing.firstPartAt === undefined ? EMPTY_ATTRIBUTION : { ttftMs: Math.max(0, timing.firstPartAt - timing.started) }),
 })

+/** Local eval instrumentation (uncommitted): one JSON line per finished call when NOTRECODE_EVAL_USAGE_FILE is set. */
+const appendUsageRow = (part: Finish) => {
+  const sink = process.env.NOTRECODE_EVAL_USAGE_FILE
+  if (sink === undefined || sink === '') return
+  appendFileSync(
+    sink,
+    `${JSON.stringify({
+      cell: process.env.NOTRECODE_EVAL_CELL ?? null,
+      pid: process.pid,
+      at: Date.now(),
+      model: part.model,
+      provider: part.provider,
+      account: part.account,
+      effort: part.reasoningEffort ?? null,
+      inputTokens: part.usage.inputTokens,
+      cachedTokens: part.usage.cachedTokens,
+      cacheWriteTokens: part.usage.cacheWriteTokens,
+      outputTokens: part.usage.outputTokens,
+      reasoningTokens: part.usage.reasoningTokens,
+      costMicros: part.costMicros,
+      measured: part.measured,
+    })}\n`,
+  )
+}
+
 const recordFinish = (part: Finish, timing: CallTiming, now: number) =>
-  record({
-    provider: part.provider,
-    model: part.model,
-    ...accountOf(part.account),
-    inputTokens: part.usage.inputTokens,
-    outputTokens: part.usage.outputTokens,
-    cachedTokens: part.usage.cachedTokens,
-    cacheWriteTokens: part.usage.cacheWriteTokens,
-    costMicros: part.costMicros,
-    measured: part.measured,
-    reason: part.reason,
-    ...timingOf(timing, now),
-  })
+  Effect.tap(
+    record({
+      provider: part.provider,
+      model: part.model,
+      ...accountOf(part.account),
+      inputTokens: part.usage.inputTokens,
+      outputTokens: part.usage.outputTokens,
+      cachedTokens: part.usage.cachedTokens,
+      cacheWriteTokens: part.usage.cacheWriteTokens,
+      costMicros: part.costMicros,
+      measured: part.measured,
+      reason: part.reason,
+      ...timingOf(timing, now),
+    }),
+    () => Effect.sync(() => appendUsageRow(part)),
+  )

 /**
  * A call that ended without a Finish: a typed failure, or the caller stopping it. No tokens were reported, so the row
```

Each row: `{cell, pid, at, model, provider, account, effort, inputTokens, cachedTokens, cacheWriteTokens, outputTokens,
reasoningTokens, costMicros, measured}`.

## Appendix C: reproduction

```sh
export NOTRECODE_HOME=$PWD/.tmp/home-auto               # a scratch home, never ~/.maocode
mao plugins enable evals
mao trust --yes                                        # loads .maocode/evals
mao config set evals.accounts '[{"id":"opencode-go_mathias","kind":"api","provider":"opencode-go","secret":"secret:OPENCODE_GO_MATHIAS_API_KEY"},{"id":"opencode-go_alex","kind":"api","provider":"opencode-go","secret":"secret:OPENCODEX_OPENCODE_GO_API_KEY"}]'
mao config set evals.cli '{"command":"node","args":["$PWD/apps/cli/src/main.ts"]}'
mao config set evals.scratchRoot "$PWD/.tmp/scratch-auto"
# arm "auto" (repeat with a second home and the setting for "high")
mao evals estimate --input "$(cat .tmp/plan-auto.json)"
mao evals run --input "$(cat .tmp/plan-auto.json)"
```

The plans (`tasks`, `configs`, `repeats`, `budgetMicros`, `timeoutSeconds`, `acceptTotalMicros`) are echoed in the raw
JSON under `arms.<arm>.plan`. `bench/evals/flash-effort-2026-12-07.json` holds the 60 run rows and the 471 per-call usage
rows behind every number above.
