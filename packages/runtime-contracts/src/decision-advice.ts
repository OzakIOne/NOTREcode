import { contribute } from '@notrecode/kernel/contribution'
import { type WireError } from '@notrecode/kernel/errors'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { Context, Effect, Schema } from 'effect'

/**
 * One second opinion, asked across a plugin boundary. `decide.ask` answers a yes-or-no question against written
 * criteria and the evidence passed with it; a domain that wants a judge (a weak detection, a stalled goal, a parked
 * call, an accepted flake) asks it by id and reads the answer without depending on the `@notrecode/decide` plugin, so an
 * installation with no judge still runs every one of them.
 *
 * The operation id, the two verdicts a judge may answer and the projections of its answer live here once, so the callers
 * cannot drift apart: `verdictOnly` for a caller that needs a yes or a no, `reasoned` for one that shows the judge's
 * words to a person, `attributed` for one that also records which implementation decided. Each decoder is strict about
 * the fields its caller requires and reads nothing into an answer: a verdict outside `pass`/`fail`, or a shape missing a
 * required field, is `None` — never a silent pass, and never an `abstain` normalized into a `fail`.
 *
 * What stays with each caller: the question and its evidence bound, how many calls it may make, its timeout, and what a
 * fault means there. `ask` adds no timeout and catches nothing, so a caller keeps the failure treatment it needs (a
 * parked call releases, an advisory abstains, a scan keeps the rule's status).
 */

/** The seam's id: reached by id, so no caller imports the judge plugin. */
export const decisionAskId = 'decide.ask'

/** What a judge may answer. Anything else is unreadable to a caller, never a pass. */
export const DecisionVerdict = Schema.Literals(['pass', 'fail'])
export type DecisionVerdict = typeof DecisionVerdict.Type

/** One in-process link per question. Never serialized or supplied by the person or agent reviewing an item. */
export interface DecisionReview {
  outcome: 'accepted' | 'overruled' | null
}

export const CurrentDecisionReview = Context.Reference<DecisionReview | undefined>('notrecode/CurrentDecisionReview', { defaultValue: () => undefined })

/** The three fields one advice call carries: the seam's input, and nothing about the working thread. */
export interface DecisionQuestion {
  readonly caller?: string
  /** What must be decided, in one question a yes or a no answers. */
  readonly question: string
  /** The conditions a pass requires, each concrete and checkable. */
  readonly criteria: string
  /** What to judge, bounded by the caller that wrote it. */
  readonly evidence: string
}

/** What a caller that records provenance keeps: the verdict, its reason and the implementation that decided. */
export interface DecisionAttributedAnswer {
  readonly verdict: DecisionVerdict
  /** Why, in the judge's words: what it read and what decided it. */
  readonly reason: string
  /** The implementation that decided (`decide/judge-turn`, or the adapter a plugin contributed). */
  readonly decidedBy: string
}

/** The seam's answer as a caller reads it: one invocation, and one projection per thing a caller needs to know. */
export class DecisionAdvice {
  /** The seam's id, for a caller that reads the operation registry before it spends a call (`kernel.operation(id)`). */
  static readonly id = decisionAskId

  /** One advice call, encoded: the same input shape for every caller, with no timeout and no error handling added. */
  static readonly ask = (kernel: KernelShape, question: DecisionQuestion): Effect.Effect<unknown, WireError> => kernel.invokeEncoded(decisionAskId, question)

  /** Only the verdict matters here, so an answer that carries just a verdict is enough (`pass`/`fail` still required). */
  static readonly verdictOnly = Schema.decodeUnknownOption(Schema.Struct({ verdict: DecisionVerdict }))

  /** The verdict and the judge's reason: what a caller that shows its answer to a person needs. */
  static readonly reasoned = Schema.decodeUnknownOption(Schema.Struct({ verdict: DecisionVerdict, reason: Schema.String }))

  /** The verdict, its reason and who decided, for a caller that keeps the answer as evidence a reader can trace. */
  static readonly attributed = Schema.decodeUnknownOption(Schema.Struct({ verdict: DecisionVerdict, reason: Schema.String, decidedBy: Schema.String }))
}

/**
 * One place that asks the judge: the plugin and the operation whose run calls `decide.ask`, what it asks, and the
 * setting that turns it on. A caller declares itself with `DecisionCallers.declare`, so Settings › Decide lists every
 * caller the current generation loaded, and a disabled plugin drops out with its contributions.
 */
export const DecisionCaller = Schema.Struct({
  /** Stable within its plugin: `readiness`, `stall`, `gate:messages.send`. */
  id: Schema.NonEmptyString,
  plugin: Schema.NonEmptyString,
  /** The operation whose run asks (`backlog.start`); absent when the ask is not tied to one operation. */
  operation: Schema.optionalKey(Schema.NonEmptyString),
  /** What it asks, as the person reads it: the question itself. */
  question: Schema.NonEmptyString,
  /** The setting that turns this caller on or off (`backlog.readinessAdvice`); absent when nothing switches it. */
  setting: Schema.optionalKey(Schema.NonEmptyString),
  /** Whether it asks with this generation's settings: `false` when its setting keeps it off. */
  active: Schema.Boolean,
})
export type DecisionCaller = typeof DecisionCaller.Type

export const decisionCallersId = 'decide.callers'

export const decisionCallers = defineOperation({
  id: decisionCallersId,
  kind: 'query',
  description:
    'Lists every place that asks the judge (`decide.ask`) in this generation: the plugin, the operation whose run asks, the question, the setting that turns it on and whether it is on. Each caller declares itself; `decide.gates` adds config-declared gates. Read-only.',
  input: Schema.Struct({}),
  output: Schema.Array(DecisionCaller),
})

/** How a plugin that asks the judge says so, for `decide.callers`; inert while no judge plugin is loaded. */
export class DecisionCallers {
  static readonly declare = (options: { readonly plugin: string; readonly callers: ReadonlyArray<Omit<DecisionCaller, 'plugin'>> }) =>
    whenLoaded(
      contribute(decisionCallers).finalize({
        name: `decision-callers-${options.plugin}`,
        map: entries => Effect.succeed([...entries, ...options.callers.map(caller => ({ ...caller, plugin: options.plugin }))]),
      }),
    )
}

/** One model-backed decision with its own response format. Only aggregate fields cross the plugin boundary. */
export interface ModelDecision {
  readonly caller: string
  readonly at: number
  elapsedMs: number
  decidedBy: string | null
  costMicros: number
}

export const CurrentModelDecision = Context.Reference<ModelDecision | undefined>('notrecode/CurrentModelDecision', { defaultValue: () => undefined })
