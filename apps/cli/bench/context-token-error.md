# context-token-error: `agent.context`'s estimate against what the provider billed

The harness behind CX3 in [plans/17-verification-debt.md](../../plans/17-verification-debt.md) and VISION 16.28: is
`agent.context.estimatedTokens` within 15 % of the first `Finish.usage.inputTokens` of the same single request?

`agent.context` counts 4 characters per token (`plugins/agent-loop/src/context-report.ts`, `tokensOf`), which is a
heuristic and not a tokenizer. This bench compares the two numbers for one request at a time, offline, from a capture:
nothing here spends a token, needs a key or reads a prompt body.

- Harness: `apps/cli/bench/context-token-error.ts` (comparison, record shape, table, recipe).
- Test: `apps/cli/test/context-token-error.test.ts` (7 tests, hand-written pairs; no provider, no process).

## Running it

```
node apps/cli/bench/context-token-error.ts capture.json [--bound 15] [--json]
node apps/cli/bench/context-token-error.ts --recipe
```

`--bound` moves the acceptance bound only, never the arithmetic; the default 15 is CX3's bound for this comparison and
is not a claim that 4 characters per token holds for every model (the report prints `ratio`, the tokens the provider
counted per estimated one, so the spread is data). `--json` prints the same `Report` as data. Exit is 0 for a capture
that decodes, whatever it concludes: a conclusion is a result, not a bench failure. A missing file or a record that does
not decode exits 1 with the next step in the message.

## A record is one request

```json
{
  "note": "where this file came from",
  "samples": [
    {
      "label": "2026-11-30 haiku, one turn",
      "estimate": {
        "model": "anthropic/claude-haiku-4-5",
        "estimatedTokens": 100,
        "sections": [{ "section": "system", "tokens": 10 }, "… eight in breakdown order"],
        "through": 3,
        "prefixHash": "0f2a",
        "wouldCompact": false
      },
      "usage": {
        "model": "anthropic/claude-haiku-4-5",
        "inputTokens": 125,
        "measured": true,
        "attempts": 1,
        "calls": 1,
        "estimatedCalls": 0,
        "runId": "run-a",
        "through": 3,
        "prefixHash": "0f2a"
      }
    }
  ]
}
```

Counts and hashes only: no system prompt, message or tool text, so a capture can be shared as evidence. `usage` is
`null` when the turn ended before any `Finish` arrived.

The estimate side is `agent.context`: `model`, `estimatedTokens`, `breakdown` as `{section, tokens}`, `through`,
`prefix.hash`, `compaction.wouldRun`. The usage side is the first model call that answered plus
`usage.report`'s row for the window it belongs to. `sections` must add up to `estimatedTokens`, and must name each of the
eight sections once: a breakdown that does not add up is not the number CX3 asks about.

## What it refuses to average

The comparison is `|estimate - actual| / actual` — the provider's count is the denominator. A record is only given a
number when both sides describe the same request; otherwise the row carries the reason and no arithmetic:

| verdict    | reason              | why                                                                                  |
| ---------- | ------------------- | ------------------------------------------------------------------------------------ |
| `mismatch` | `sections-disagree` | the sections do not add up to `estimatedTokens`, or a section is missing or repeated |
| `mismatch` | `would-compact`     | compaction would rewrite the prompt first, so the estimate describes another prompt  |
| `mismatch` | `model-changed`     | the answering model is not the estimated one: a fallback bills another tokenizer     |
| `mismatch` | `revision-changed`  | `through` or `prefix.hash` moved between the estimate and the call                   |
| `unknown`  | `not-one-call`      | the usage window counted more than one call                                          |
| `unknown`  | `estimated-calls`   | the window holds a call whose numbers the provider did not report                    |
| `unknown`  | `retried`           | the call took more than one provider attempt, and `Finish` reports only the last     |
| `unknown`  | `unmeasured-usage`  | `Finish.measured` is false: the numbers are not the provider's                       |
| `unknown`  | `zero-actual`       | the provider billed no prompt tokens: there is nothing to divide by                  |
| `unknown`  | `no-first-call`     | the turn reported no `Finish` (cancelled, failed, answered without a model)          |

A capture's `conclusion` is `within-bound` only when it has at least one comparable sample and no unknown or mismatched
one; a partly comparable capture is `incomplete` and one that compared nothing is `unmeasured`. Neither is a pass.

## Measured so far: the arithmetic only (2026-11-30)

No provider result yet, and none is claimed here: these two pairs are hand-written to exercise the harness, the same
ones the test drives. Recorded stdout of
`node apps/cli/bench/context-token-error.ts capture.json`:

```
capture  synthetic: two hand-written pairs, no provider called
label                estimate  actual  error %  ratio                 verdict
synthetic haiku 1         100     125   20.00%  1.250            OUTSIDE ±15%
synthetic cancelled         —       —        —      —  unknown: no-first-call

sections  system 20 (10%, 2 samples) · instructions 40 (20%, 2 samples) · memory 0 (0%, 2 samples) · mode 0 (0%, 2 samples) · threads 0 (0%, 2 samples) · tools 60 (30%, 2 samples) · history 80 (40%, 2 samples) · attachments 0 (0%, 2 samples)
outside-bound: 1 measured (0 within ±15%, 1 outside), 1 unknown, 0 mismatched, widest error 20.00%
```

100 estimated against 125 billed is **20 % error against actual** and outside the 15 % bound. Dividing by the estimate
would have printed 25 %, which the test forbids: `|100 − 125| / 100` answers a question about the estimate, not about
how far the estimate sits from the bill. `--bound 20` on the same file prints `within ±20%` and concludes `incomplete`,
because the second sample still never came back — a wider bound does not make a missing actual a measurement.

`system 20 (10 %, 2 samples)` and the other section totals are the second half of a section claim: when a real capture
lands, the section whose share is largest is the one whose tokenizer error dominates the total, so a 20 % total is
attributable (`tools` and `history` are the usual candidates: JSON tool specs and message JSON are the worst offenders
for a characters-per-token count).

## Pending: the one capture that needs a provider

Opt-in by construction: an authorized low-cost model, a scratch home, one short tool-free request. `--recipe` prints
this; it is the whole procedure.

```sh
export NOTRECODE_HOME=$(mktemp -d)                       # a scratch home: nothing here touches your own
export NOTRECODE_SHARED_SERVER=off
MODEL=<provider/low-cost-model>                        # a model you are allowed to spend on, cheapest that answers

T=$(mao threads new --json)                            # a fresh thread: no history to estimate
mao threads send "$T" "<one short message>"            # the request, posted without starting a turn
mao ops run agent.context "{\"threadId\":\"$T\"}" --json > estimate.json
# estimate.json must say compaction.wouldRun: false, or the prompt the call sends is not the one estimated
mao ops run agent.run "{\"threadId\":\"$T\",\"model\":\"$MODEL\",\"wait\":true}" --json > run.json
mao ops run usage.report "{\"groupBy\":\"thread\",\"thread\":\"$T\",\"model\":\"$MODEL\"}" --json > usage.json
```

Then write one sample from those three files: `estimate.json` is the estimate side, `usage.json`'s single group is the
usage side (`calls` must be 1 and `estimatedCalls` 0 — a turn that made a second model call counted its follow-up too,
so use a request the model answers in one tool-free step), and `run.json`'s `runId` names the request. Feed the file to
the harness; a sample that fails a refusal in the table above names what to capture again instead of printing a number.

Two things this capture cannot settle, and should not be read as settling:

1. **One model is one tokenizer.** A pass on the cheapest configured model says nothing about a model it was not run
   against; the bound is a per-model question and the capture records the model for that reason.
2. **The estimate has no per-section bill.** A provider reports one prompt total, so section totals can attribute an
   error only when separate captures move one section at a time (a thread with a large attachment, a thread with many
   tools loaded). The harness totals the sections and stays silent about which one is wrong.

## Reproducing the mechanics

```
pnpm exec vitest run apps/cli/test/context-token-error.test.ts
```

The test builds the same two pairs the receipt above uses, plus the refusals: the denominator (`20 %`, never `25 %`),
the bound as a parameter, a missing/zero/unmeasured/retried/not-one-call/estimated-call usage, another model, a moved
`through` or prefix hash, a prompt compaction would rewrite, sections that disagree, and a partly comparable capture
that concludes `incomplete` rather than `within-bound`. Two mutations of the harness were run against it while it was
written and each failed it: dividing by the estimate (5 tests red, `expected 25 to equal 20`) and dropping the
model/revision checks (1 test red, `expected 'measured' to equal 'mismatch'`).
