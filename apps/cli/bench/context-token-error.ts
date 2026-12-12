/* oxlint-disable antislop/no-export-bag -- bench/ is evidence, not product code: the record shape, the comparison and the table are the three things one report is reproduced from, and the test mutates the first two by name. */
/**
 * How far `agent.context`'s estimate is from what the provider billed for the very request that estimate described.
 *
 * `agent.context` counts 4 characters per token (`plugins/agent-loop/src/context-report.ts`). CX3 in plans/17 asks
 * whether that estimate lands within 15 % of the first `Finish.usage.inputTokens` of the same single request — a
 * question about a model's tokenizer, not about this arithmetic, so nothing here spends a token or needs an account:
 * a capture is taken once (recipe in `apps/cli/bench/context-token-error.md`) and every later run re-reads the file.
 *
 *     NOTRECODE_HOME=<scratch> node apps/cli/bench/context-token-error.ts capture.json [--bound 15] [--json]
 *     node apps/cli/bench/context-token-error.ts --recipe
 *
 * One sample is one request: an `agent.context` reading and the first `Finish` of the call that sent exactly that
 * prompt. Anything that makes the two sides describe different work — another model, a moved `through` or prefix hash,
 * a compaction in between, a retried call, a window that counted more than one call — is reported as a mismatch or an
 * unknown, never folded into a number. A missing or zero `inputTokens` is unmeasurable, not a pass.
 *
 * The 15 % is CX3's acceptance bound for this comparison (`CONTEXT_ERROR_BOUND_PERCENT`), passed to `compare` beside
 * the sample: it is not a claim that 4 characters per token is right for every model, and the report prints the ratio
 * the provider actually counted per estimated token so the spread is data instead of an assumption.
 */
import { ContextSection } from '@maocode/agent-loop/context'
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Schema, Stdio } from 'effect'

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

/** Every section `agent.context.breakdown` reports, in the order it reports them. Typed against the plugin's own list. */
const contextSections: ReadonlyArray<ContextSection> = ['system', 'instructions', 'memory', 'mode', 'threads', 'tools', 'history', 'attachments']

/** CX3's bound: the estimate is accepted when it is within this percent of what the provider billed. */
const CONTEXT_ERROR_BOUND_PERCENT = 15

/**
 * One `agent.context` reading, as counts only: no system prompt, no message and no tool text, so a capture can be
 * committed and read without a prompt body leaking into evidence.
 */
export const ContextEstimate = Schema.Struct({
  /** `agent.context.model`: one comparison holds one model, because two tokenizers are two questions. */
  model: Schema.String,
  /** `agent.context.estimatedTokens`. */
  estimatedTokens: Count,
  /** `agent.context.breakdown`, as `{ section, tokens }`. Their sum is checked against `estimatedTokens`, not trusted. */
  sections: Schema.Array(Schema.Struct({ section: ContextSection, tokens: Count })),
  /** `agent.context.through`: the highest message seq the estimated prompt included. */
  through: Count,
  /** `agent.context.prefix.hash`: the frozen prefix the call actually sends. */
  prefixHash: Schema.String,
  /** `agent.context.compaction.wouldRun`: a prompt compaction rewrites first is not the prompt that was estimated. */
  wouldCompact: Schema.Boolean,
})
export type ContextEstimate = typeof ContextEstimate.Type

/** The first model call that answered, as the call itself reported it. */
export const FirstCallUsage = Schema.Struct({
  /** `Finish.model`: a fallback answered on another model whose tokenizer is not the one the estimate assumed. */
  model: Schema.String,
  /** `Finish.usage.inputTokens`: every prompt token, cached and freshly written ones included. */
  inputTokens: Count,
  /** `Finish.measured`: false when the provider reported nothing and the numbers are its own estimate. */
  measured: Schema.Boolean,
  /** Provider attempts the call took: a retry bills a prompt of its own, and `Finish` reports only the last. */
  attempts: Count,
  /** `usage.report.groups[0].calls` for the window narrowed to this one request. */
  calls: Count,
  /** `usage.report.groups[0].estimatedCalls` for the same window. */
  estimatedCalls: Count,
  /** `agent.run`'s run id, kept so a capture names the request it came from. */
  runId: Schema.String,
  /** `agent.context.through` read for the prompt the call sent. */
  through: Count,
  /** `agent.context.prefix.hash` read for that same prompt. */
  prefixHash: Schema.String,
})
export type FirstCallUsage = typeof FirstCallUsage.Type

export const Sample = Schema.Struct({
  /** Where this pair came from: a date and a model, never a prompt. */
  label: Schema.String,
  estimate: ContextEstimate,
  /** Null when the turn ended before any `Finish` arrived (cancelled, failed, answered without a model). */
  usage: Schema.NullOr(FirstCallUsage),
})
export type Sample = typeof Sample.Type

export const Capture = Schema.Struct({
  /** Free note for the reader: where the file came from. */
  note: Schema.optionalKey(Schema.String),
  samples: Schema.Array(Sample),
})
export type Capture = typeof Capture.Type

/** No answer to compare against, so the sample proves nothing either way. */
export type UnknownReason = 'no-first-call' | 'zero-actual' | 'unmeasured-usage' | 'retried' | 'not-one-call' | 'estimated-calls'

/** The two sides are not one request: comparing them would mix models, revisions or calls. */
type MismatchReason = 'model-changed' | 'revision-changed' | 'would-compact' | 'sections-disagree'

/** What one sample is evidence of. `measured` is the only shape that carries a number. */
export type Verdict =
  | {
      readonly _tag: 'measured'
      readonly estimated: number
      readonly actual: number
      /** `|estimate - actual| / actual`, in percent: the provider's count is the denominator, never the estimate. */
      readonly errorPercent: number
      /** What the provider counted per estimated token (1.25 means it billed a quarter more than estimated). */
      readonly ratio: number
      readonly withinBound: boolean
    }
  | { readonly _tag: 'unknown'; readonly reason: UnknownReason }
  | { readonly _tag: 'mismatch'; readonly reason: MismatchReason }

const round = (value: number, places: number) => {
  const scale = 10 ** places
  return Math.round(value * scale) / scale
}

/** The sections are the estimate: a breakdown that does not add up to `estimatedTokens` is not the number CX3 asks about. */
const sectionsAgree = (estimate: ContextEstimate) => {
  const seen = new Set<ContextSection>()
  let total = 0
  for (const { section, tokens } of estimate.sections) {
    if (seen.has(section) || !contextSections.includes(section)) return false
    seen.add(section)
    total += tokens
  }
  return total === estimate.estimatedTokens && seen.size === contextSections.length
}

/**
 * One sample's verdict. The checks run in the order that loses the least information: first whether the record
 * describes one request at all (mismatch), then whether the call reported anything to divide by (unknown), and only
 * then the arithmetic. A record that fails a check is never also given a number.
 */
export const compare = (sample: Sample, boundPercent: number = CONTEXT_ERROR_BOUND_PERCENT): Verdict => {
  const { estimate, usage } = sample
  if (!sectionsAgree(estimate)) return { _tag: 'mismatch', reason: 'sections-disagree' }
  if (estimate.wouldCompact) return { _tag: 'mismatch', reason: 'would-compact' }
  if (usage === null) return { _tag: 'unknown', reason: 'no-first-call' }
  if (usage.model !== estimate.model) return { _tag: 'mismatch', reason: 'model-changed' }
  if (usage.through !== estimate.through || usage.prefixHash !== estimate.prefixHash) return { _tag: 'mismatch', reason: 'revision-changed' }
  if (usage.calls !== 1) return { _tag: 'unknown', reason: 'not-one-call' }
  if (usage.estimatedCalls !== 0) return { _tag: 'unknown', reason: 'estimated-calls' }
  if (usage.attempts !== 1) return { _tag: 'unknown', reason: 'retried' }
  if (!usage.measured) return { _tag: 'unknown', reason: 'unmeasured-usage' }
  if (usage.inputTokens === 0) return { _tag: 'unknown', reason: 'zero-actual' }
  const actual = usage.inputTokens
  const errorPercent = round((Math.abs(estimate.estimatedTokens - actual) / actual) * 100, 2)
  return {
    _tag: 'measured',
    estimated: estimate.estimatedTokens,
    actual,
    errorPercent,
    // A prompt the estimate calls zero tokens cannot make the provider's ratio any thinner than all of it.
    ratio: estimate.estimatedTokens === 0 ? Infinity : round(actual / estimate.estimatedTokens, 3),
    withinBound: errorPercent <= boundPercent,
  }
}

/** Where a sample's estimated tokens sat, totalled over the samples whose sections agreed with their own estimate. */
interface SectionTotal {
  readonly section: ContextSection
  readonly tokens: number
  readonly samples: number
  /** Share of every estimated token in the capture, in percent. */
  readonly sharePercent: number
}

type Conclusion = 'within-bound' | 'outside-bound' | 'incomplete' | 'unmeasured'

export interface Report {
  readonly rows: ReadonlyArray<{ readonly label: string; readonly verdict: Verdict }>
  readonly measured: number
  readonly unknown: number
  readonly mismatch: number
  readonly withinBound: number
  readonly outsideBound: number
  /** The widest error among the comparable samples, or null when none compared. */
  readonly worstErrorPercent: number | null
  readonly sections: ReadonlyArray<SectionTotal>
  /**
   * `within-bound` needs every sample comparable: a capture whose other halves are missing or mismatched is
   * `incomplete`, and one that compared nothing is `unmeasured`. Neither is a pass.
   */
  readonly conclusion: Conclusion
}

export const compareCapture = (capture: Capture, boundPercent: number = CONTEXT_ERROR_BOUND_PERCENT): Report => {
  const rows = capture.samples.map(sample => ({ label: sample.label, verdict: compare(sample, boundPercent) }))
  const measured = rows.flatMap(row => (row.verdict._tag === 'measured' ? [row.verdict] : []))
  const totals = new Map<ContextSection, { tokens: number; samples: number }>(contextSections.map(section => [section, { tokens: 0, samples: 0 }]))
  const agreeing = capture.samples.filter(sample => sectionsAgree(sample.estimate))
  for (const sample of agreeing)
    for (const { section, tokens } of sample.estimate.sections) {
      const total = totals.get(section)
      if (total !== undefined) totals.set(section, { tokens: total.tokens + tokens, samples: total.samples + 1 })
    }
  const estimatedTotal = agreeing.reduce((sum, sample) => sum + sample.estimate.estimatedTokens, 0)
  const sections = contextSections.map(section => {
    const total = totals.get(section) ?? { tokens: 0, samples: 0 }
    return { section, tokens: total.tokens, samples: total.samples, sharePercent: estimatedTotal === 0 ? 0 : round((total.tokens / estimatedTotal) * 100, 1) }
  })
  const outsideBound = measured.filter(each => !each.withinBound).length
  const unknown = rows.filter(row => row.verdict._tag === 'unknown').length
  const mismatch = rows.filter(row => row.verdict._tag === 'mismatch').length
  const worstErrorPercent = measured.length === 0 ? null : measured.reduce((worst, each) => Math.max(worst, each.errorPercent), 0)
  return {
    rows,
    measured: measured.length,
    unknown,
    mismatch,
    withinBound: measured.length - outsideBound,
    outsideBound,
    worstErrorPercent,
    sections,
    conclusion: outsideBound > 0 ? 'outside-bound' : measured.length === 0 ? 'unmeasured' : unknown > 0 || mismatch > 0 ? 'incomplete' : 'within-bound',
  }
}

const column = (text: string, width: number, align: 'left' | 'right' = 'left') => (align === 'right' ? text.padStart(width) : text.padEnd(width))

const verdictCell = (verdict: Verdict, boundPercent: number) => {
  switch (verdict._tag) {
    case 'measured':
      return `${verdict.withinBound ? 'within' : 'OUTSIDE'} ±${boundPercent}%`
    case 'unknown':
      return `unknown: ${verdict.reason}`
    case 'mismatch':
      return `mismatch: ${verdict.reason}`
  }
}

/** The report the terminal reads: one row per sample, then the section totals and the conclusion. */
export const renderReport = (report: Report, boundPercent: number = CONTEXT_ERROR_BOUND_PERCENT): string => {
  const header = ['label', 'estimate', 'actual', 'error %', 'ratio', 'verdict']
  const rows = report.rows.map(row => {
    const verdict = row.verdict
    return [
      row.label,
      verdict._tag === 'measured' ? String(verdict.estimated) : '—',
      verdict._tag === 'measured' ? String(verdict.actual) : '—',
      verdict._tag === 'measured' ? `${verdict.errorPercent.toFixed(2)}%` : '—',
      verdict._tag === 'measured' ? (verdict.ratio === Infinity ? '∞' : verdict.ratio.toFixed(3)) : '—',
      verdictCell(verdict, boundPercent),
    ]
  })
  const width = (index: number) => Math.max(header[index]?.length ?? 0, ...rows.map(row => row[index]?.length ?? 0))
  const line = (cells: ReadonlyArray<string>) =>
    cells.map((cell, index) => (index === 0 ? column(cell, width(index)) : column(cell, width(index), 'right'))).join('  ')
  const sections = report.sections.map(entry => `${entry.section} ${entry.tokens} (${entry.sharePercent}%, ${entry.samples} samples)`)
  const conclusion = `${report.conclusion}: ${report.measured} measured (${report.withinBound} within ±${boundPercent}%, ${report.outsideBound} outside), ${report.unknown} unknown, ${report.mismatch} mismatched${
    report.worstErrorPercent === null ? '' : `, widest error ${report.worstErrorPercent.toFixed(2)}%`
  }`
  return [line(header), ...rows.map(line), '', `sections  ${sections.join(' · ')}`, conclusion].join('\n')
}

/** The one capture path that needs a provider: printed by `--recipe` and repeated in `context-token-error.md`. */
const recipe = `# An opt-in capture: one request, one model, one call. Needs an authorized low-cost model.
# The 15 % bound is asked of that model's tokenizer; it is not inferred from 4 characters per token.
export NOTRECODE_HOME=$(mktemp -d)                       # a scratch home: nothing here touches your own
export NOTRECODE_SHARED_SERVER=off
MODEL=<provider/low-cost-model>                        # a model you are allowed to spend on, cheapest that answers

T=$(mao threads new --json)                            # a fresh thread: no history to estimate
mao threads send "$T" "<one short message>"            # the request, posted without starting a turn
mao ops run agent.context "{\\"threadId\\":\\"$T\\"}" --json > estimate.json
node -e 'const r=require("./estimate.json");if(r.compaction.wouldRun)throw new Error("compaction would rewrite the prompt: use a smaller one")'
mao ops run agent.run "{\\"threadId\\":\\"$T\\",\\"model\\":\\"$MODEL\\",\\"wait\\":true}" --json > run.json
mao ops run usage.report "{\\"groupBy\\":\\"thread\\",\\"thread\\":\\"$T\\",\\"model\\":\\"$MODEL\\"}" --json > usage.json
# Then write one sample: estimate { model, estimatedTokens, sections[{section,tokens}], through, prefixHash, wouldCompact }
# from estimate.json, and usage { model, inputTokens, measured, attempts, calls, estimatedCalls, runId, through,
# prefixHash } from usage.json (calls must be 1, estimatedCalls 0, attempts 1) and the run id run.json returned.
# A turn that answered in one tool-free call is one call; a second call means the window counted its follow-up too.
# Feed the file to this bench: node apps/cli/bench/context-token-error.ts capture.json`

const readCapture = (text: string) => Schema.decodeUnknownEffect(Schema.fromJsonString(Capture))(text)

const parseArgs = (argv: ReadonlyArray<string>) => {
  const wantsRecipe = argv.includes('--recipe')
  const json = argv.includes('--json')
  const boundAt = argv.indexOf('--bound')
  const bound = boundAt === -1 ? CONTEXT_ERROR_BOUND_PERCENT : Number(argv[boundAt + 1])
  // The value after `--bound` is the bound, not the capture: no other argument carries a value.
  const valueAt = boundAt === -1 ? -1 : boundAt + 1
  const pathAt = argv.findIndex((arg, index) => !arg.startsWith('--') && index !== valueAt)
  return { recipe: wantsRecipe, json, bound: Number.isFinite(bound) ? bound : CONTEXT_ERROR_BOUND_PERCENT, path: pathAt === -1 ? undefined : argv[pathAt] }
}

const program = Effect.gen(function* () {
  const argv = yield* (yield* Stdio.Stdio).args
  const plan = parseArgs(argv)
  if (plan.recipe) return yield* Console.log(recipe)
  if (plan.path === undefined)
    return yield* Effect.fail(
      new Error('no capture file: pass the JSON a capture wrote, or --recipe for the commands that produce one (apps/cli/bench/context-token-error.md).'),
    )
  const text = yield* (yield* FileSystem.FileSystem)
    .readFileString(plan.path)
    .pipe(Effect.mapError(cause => new Error(`could not read ${plan.path}: ${cause.message}. Next: check the path, or run --recipe to make a capture.`)))
  const capture = yield* readCapture(text).pipe(
    Effect.mapError(
      cause =>
        new Error(
          `this is not a context capture: ${cause.message}. Next: each sample needs one estimate and the usage of the call that sent it; --recipe prints the shape.`,
        ),
    ),
  )
  if (capture.note !== undefined) yield* Console.log(`capture  ${capture.note}`)
  const report = compareCapture(capture, plan.bound)
  yield* Console.log(plan.json ? JSON.stringify(report, null, 2) : renderReport(report, plan.bound))
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
