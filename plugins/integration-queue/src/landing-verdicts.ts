import { Array, Effect, Option } from 'effect'
import type { makeLandingGuard } from './landing-guard.ts'
import { LaneRules } from './landing-lanes.ts'
import type { makeLandingLedger } from './landing-ledger.ts'

/**
 * Verdict recording (integration-queue-step2 S6a): what one lander output means for each line of its batch, decision for
 * decision as `landq.sh record_verdicts`, `host_failed` and `timed_out`. The last `VERDICT agent-imp-<branch>` line of
 * the output decides: PUSHED is pushed, NO_TIP is already on main, READY is requeued when the push failed (the reason is
 * known) and an infrastructure refusal through the guard when it did not, HOST_FAILED and a missing verdict after a
 * budget kill are host failures (requeued twice, then refused; a timeout requeues alone once, then refuses as too big),
 * a missing verdict otherwise is infrastructure, and any other kind is a refusal unless the guard excuses it as main's red.
 */

type Ledger = Effect.Success<ReturnType<typeof makeLandingLedger>>
type Guard = Effect.Success<ReturnType<typeof makeLandingGuard>>

/** The shell's `TOO_BIG`. */
export const tooBig = 'too big for the gate: split it or verify with test:remote and direct-push'

interface Verdict {
  readonly kind: string
  readonly detail: string
}

interface BatchLine {
  readonly seq: number
  readonly branch: string
}

export class VerdictRules {
  /** The last `VERDICT agent-imp-<branch> ` line: awk's third field, and cut's fourth onwards cut to 300 characters. */
  static of(output: string, branch: string): Verdict {
    const prefix = `VERDICT agent-imp-${branch} `
    const line = Array.findLast(output.split('\n'), text => text.startsWith(prefix))
    if (Option.isNone(line)) return { kind: '', detail: '' }

    return { kind: line.value.trim().split(/\s+/u)[2] ?? '', detail: line.value.split(' ').slice(3).join(' ').slice(0, 300) }
  }
}

export const makeLandingVerdicts = (input: {
  readonly ledger: Ledger
  /** None when the guard is off (`GUARD_ON=0`): infrastructure refuses at once, nothing is excused. */
  readonly guard: Option.Option<Guard>
  /** The main the guard keys its requeues on (`guard_main_sha`). */
  readonly main: string
}) => {
  const { ledger } = input

  /** `host_failed`: a host failure requeues twice, then refuses; a gate past its budget goes to `timed_out`. */
  const hostFailed = Effect.fn('landing verdicts host failed')(function* (seq: number, branch: string, why: string) {
    const rows = yield* ledger.rows
    if (why.startsWith('gate over its')) {
      const before = LaneRules.timeouts(rows, seq)
      yield* ledger.append(seq, branch, 'host-failed', why)
      if (before >= 1) return yield* ledger.append(seq, branch, 'refused', `${tooBig} (${why}, twice)`)
      return yield* ledger.append(seq, branch, 'queued', 'requeued alone after a timeout')
    }
    if (Array.filter(rows, row => row.seq === seq && row.state === 'host-failed').length < 2) {
      yield* ledger.append(seq, branch, 'host-failed', why)
      return yield* ledger.append(seq, branch, 'queued', 'requeued after a host failure')
    }

    return yield* ledger.append(seq, branch, 'refused', `host failed three times: ${why}`)
  })

  /** `guard_infra`, with the shell's fallback: a guard that fails or is off records the refusal. */
  const infra = (seq: number, branch: string, why: string, host: string) =>
    Option.match(input.guard, {
      onNone: () => ledger.append(seq, branch, 'refused', why),
      onSome: guard => guard.infra(seq, branch, why, host, input.main).pipe(Effect.catch(() => ledger.append(seq, branch, 'refused', why))),
    })

  /** `guard_excuse`: true when the guard excused the refusal; an off or failing guard excuses nothing. */
  const excuse = (seq: number, branch: string, detail: string) =>
    Option.match(input.guard, {
      onNone: () => Effect.succeed(false),
      onSome: guard => guard.excuse(seq, branch, detail, input.main).pipe(Effect.orElseSucceed(() => false)),
    })

  /** `record_verdicts`: one ledger decision per line of the batch, in batch order. */
  const record = Effect.fn('landing verdicts record')(function* (batch: {
    readonly output: string
    readonly lines: ReadonlyArray<BatchLine>
    /** Why the verified commit was not pushed (`PUSH_WHY`), empty when nothing failed. */
    readonly pushWhy: string
    /** The budget kill (`OVER`), empty when the gate ended on its own. */
    readonly over: string
    readonly lander: string
  }) {
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- ledger order is batch order, and each decision reads the rows the previous one wrote
    for (const { seq, branch } of batch.lines) {
      const { kind, detail } = VerdictRules.of(batch.output, branch)
      if (kind === 'PUSHED') yield* ledger.append(seq, branch, 'pushed', detail)
      else if (kind === 'READY') {
        if (batch.pushWhy !== '') yield* ledger.append(seq, branch, 'queued', `verified commit not pushed: ${batch.pushWhy}; re-gating`)
        else yield* infra(seq, branch, 'READY from the lander with no push', batch.lander)
      } else if (kind === 'HOST_FAILED') yield* hostFailed(seq, branch, detail)
      else if (kind === 'NO_TIP') yield* ledger.append(seq, branch, 'pushed', 'already on main')
      else if (kind === '') {
        if (batch.over !== '') yield* hostFailed(seq, branch, batch.over)
        else yield* infra(seq, branch, 'no verdict from the lander', batch.lander)
      } else if (!(yield* excuse(seq, branch, `${kind} ${detail}`))) yield* ledger.append(seq, branch, 'refused', `${kind} ${detail}`)
    }
  })

  return { record, hostFailed }
}
