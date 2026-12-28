import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { DecisionAdvice } from '@notrecode/runtime-contracts/decision-advice'
import { Effect, Option, Schema } from 'effect'
import { TextKit } from '@notrecode/runtime-contracts/text'

/**
 * The second opinion the queue may ask about a flake it accepted. A gate that fails is rerun alone on exactly the checks
 * that failed: a rerun that passes is a flake, and the entry lands on it. `decide` puts "flaky or real?" to the
 * `decide.ask` seam — by id, so the queue depends on no judge plugin and a kernel without one still lands — and records
 * the answer on the entry it settles. `off` lands on the rule alone and spends nothing.
 *
 * The gate's verdict stands either way. The advice is a note a person reads when the check fails again, never a second
 * gate: an entry whose flake a judge called real has already landed, and the note says so.
 */

/** What the queue records: a flake the gate accepted, or a real failure the isolated rerun hid. */
const Verdict = Schema.Struct({ verdict: Schema.Literals(['flaky', 'real']), reason: Schema.String })

/** What the judge reads: the checks that failed once and the first line their run printed, which is all the queue knows. */
export interface FlakeEvidence {
  /** The checks that failed in the gate and passed on the rerun. */
  readonly checks: ReadonlyArray<string>
  /** How many entries the failed gate covered: the advice is asked for a single entry's flake only. */
  readonly size: number
  /** The first line the failing check printed, when it printed one. */
  readonly firstLine: string
  /**
   * F1: the exact signature the failure had (`flake-signature.ts`). A judgement is about that signature and nothing
   * wider: a pass on one rerun never exonerates a different assertion under the same test id.
   */
  readonly signature?: string | undefined
}

/** The flake advice's decisions and its one call, in one place: what to ask, when, what to record, and how to ask it. */
export class FlakeAdvice {
  /** How the queue treats a flake the gate accepted: `off` lands quietly, `decide` asks a judge and records its answer. */
  static readonly modes = ['off', 'decide'] as const

  /** What the queue records on the entry, and what `plugin.ts` reads back off the gate's answer. */
  static readonly Verdict = Verdict

  /** The question, fixed so every advice call reads the same rule. */
  static readonly question = 'Is this check that failed once and then passed on its own flaky, or a real failure the isolated rerun hid?'

  /** What a pass and a fail mean: a judge that cannot tell them apart should answer with neither. */
  static readonly criteria = [
    'A pass means a flake: the failure came from the environment (load, timing, a port, a cache, a network read) rather than the change under test, so the same tree would pass again.',
    'A fail means a real failure: the check fails for the change under test, and the rerun passed only because it read different state, retried a broken step or skipped what it should have run.',
  ].join('\n')

  /**
   * Whether this gate's flake is put to a judge: only when the setting asks, and only for one entry. A batch-wide flake
   * is not one entry's failure, so the entry it would be recorded on cannot be named.
   */
  static due(input: { readonly advice: FlakeAdviceMode; readonly size: number; readonly flaky: ReadonlyArray<string> }) {
    return input.advice === 'decide' && input.size === 1 && input.flaky.length > 0
  }

  /** The sentence an entry's note carries after the flake line: the verdict and the judge's words. */
  static text(advice: FlakeAdviceVerdict) {
    return `A judge read the receipt and called it ${advice.verdict === 'flaky' ? 'a flake' : 'a real failure'}: ${advice.reason}`
  }

  /** The evidence as the judge reads it: what failed, how big the gate was, and the failing run's first line. */
  static evidence(evidence: FlakeEvidence) {
    return [
      `${evidence.checks.join(', ')} failed once in a gate over ${TextKit.plural({ count: evidence.size, one: 'entry', many: 'entries' })} and passed on the isolated rerun that followed.`,
      evidence.firstLine === '' ? '' : `The failing run printed: ${evidence.firstLine.slice(0, 500)}`,
      evidence.signature === undefined || evidence.signature === ''
        ? ''
        : `Its signature is ${evidence.signature} (test id, first assertion and frames, and platform): an answer covers that signature only.`,
    ]
      .filter(line => line !== '')
      .join('\n')
  }

  /**
   * Puts the flake to `decide.ask` and reads its verdict. A missing judge, a refusal (a budget, a timeout), an abstain or
   * an answer no verdict can be read from returns `None`: the flake note stands exactly as the rule wrote it.
   */
  static ask(kernel: KernelShape, evidence: FlakeEvidence): Effect.Effect<Option.Option<FlakeAdviceVerdict>> {
    return DecisionAdvice.ask(kernel, {
      caller: 'integration-queue/flake',
      question: FlakeAdvice.question,
      criteria: FlakeAdvice.criteria,
      evidence: FlakeAdvice.evidence(evidence),
    }).pipe(
      Effect.timeoutOption('30 seconds'),
      Effect.map(answer =>
        Option.flatMap(answer, value =>
          Option.map(DecisionAdvice.reasoned(value), (decoded): FlakeAdviceVerdict => ({
            verdict: decoded.verdict === 'pass' ? 'flaky' : 'real',
            reason: decoded.reason,
          })),
        ),
      ),
      Effect.catchCause(cause =>
        Effect.logDebug('integration queue: the flake advice abstained (load a `decide.ask` judge to get one)', cause).pipe(
          Effect.as(Option.none<FlakeAdviceVerdict>()),
        ),
      ),
      Effect.withSpan('integration queue flake advice', { attributes: { checks: evidence.checks.length } }),
    )
  }
}

/** How the queue treats a flake the gate accepted, as the setting reads it. */
export type FlakeAdviceMode = (typeof FlakeAdvice.modes)[number]
export type FlakeAdviceVerdict = typeof Verdict.Type
