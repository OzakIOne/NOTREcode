import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { callerRootedAtOwner } from '@notrecode/kernel/invocation'
import { CurrentDecisionReview, type DecisionReview } from '@notrecode/runtime-contracts/decision-advice'
import { Clock, Effect, Exit } from 'effect'
import { decideAsk, decideStats } from './contracts.ts'

interface Sample {
  readonly caller: string
  readonly at: number
  readonly review: DecisionReview | undefined
  elapsedMs: number
  decidedBy: string | null
  costMicros: number
}

const totals = () => ({
  asked: 0,
  answered: 0,
  elapsedMs: 0,
  costMicros: 0,
  reviewed: 0,
  overruled: 0,
  by: new Map<string, number>(),
})

const capacity = 4096

/** One bounded buffer per generation. No inputs, evidence, reasons or participant identifiers. */
export const statsEntries = (since: number) => {
  const samples: Array<Sample> = []
  let cursor = 0
  let droppedThrough = -1
  return [
    contribute(decideAsk).around({
      name: 'measure',
      band: 'outermost',
      before: ['decide/guard'],
      wrap: next => input =>
        Effect.gen(function* () {
          const at = yield* Clock.currentTimeMillis
          const sample: Sample = {
            caller: input.caller ?? 'unattributed',
            at,
            review: yield* CurrentDecisionReview,
            elapsedMs: 0,
            decidedBy: null,
            costMicros: 0,
          }
          const previous = samples[cursor]
          if (previous !== undefined) droppedThrough = Math.max(droppedThrough, previous.at)
          samples[cursor] = sample
          cursor = (cursor + 1) % capacity

          return yield* next(input).pipe(
            Effect.provideService(CurrentDecisionReview, undefined),
            Effect.onExit(exit =>
              Effect.map(Clock.currentTimeMillis, end => {
                sample.elapsedMs = Math.max(0, end - at)
                if (Exit.isSuccess(exit)) {
                  sample.decidedBy = exit.value.decidedBy
                  sample.costMicros = exit.value.costMicros
                }
              }),
            ),
          )
        }),
    }),
    contribute(decideStats).admit({
      name: 'owner',
      guard: () => Effect.map(callerRootedAtOwner, owner => (owner ? Verdict.allow : Verdict.deny('Ask the installation owner for decision statistics.'))),
    }),
    contribute(decideStats).impl({
      name: 'recent',
      run: ({ from, until }) =>
        Effect.sync(() => {
          const groups = new Map<string, ReturnType<typeof totals>>()
          for (const sample of samples) {
            if (sample.at < from || sample.at >= until) continue
            const row = groups.get(sample.caller) ?? totals()
            groups.set(sample.caller, row)
            row.asked++
            row.elapsedMs += sample.elapsedMs
            if (sample.decidedBy === null) continue
            row.answered++
            const outcome = sample.review?.outcome
            if (outcome === 'accepted' || outcome === 'overruled') row.reviewed++
            if (outcome === 'overruled') row.overruled++
            row.costMicros += sample.costMicros
            row.by.set(sample.decidedBy, (row.by.get(sample.decidedBy) ?? 0) + 1)
          }

          return {
            since,
            truncated: from < since || from <= droppedThrough,
            rows: Array.from(groups, ([caller, row]) => ({
              caller,
              ...row,
              by: Array.from(row.by, ([decidedBy, count]) => ({ decidedBy, count })),
              overruled: row.reviewed === 0 ? null : row.overruled,
            })),
          }
        }),
    }),
  ]
}
