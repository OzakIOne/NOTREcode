import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { type ThreadFacts, threadsCountsChanges, threadsFacts, threadsFactsChanges, threadsPlacementFacts } from '@notrecode/threads/facts'
import { reviewWait } from '@notrecode/threads/thread-sections'
import { Effect, Stream } from 'effect'

/** The pending threads a facts read asks about, read in one grouped query by the reviews store. */
export interface ReviewWaits {
  readonly pendingThreads: (threads: ReadonlyArray<string>) => Effect.Effect<ReadonlySet<string>, unknown>
}

type WaitFacts = Pick<ThreadFacts, 'thread' | 'state' | 'waitingOn'>

/**
 * The facts of the threads whose review waits for a person (`status: 'pending'`): one grouped read for the page, never
 * one per row; a failed read leaves the facts as they were. A turn already asking for an approval or a question keeps
 * saying that.
 */
export const reviewFacts = <F extends WaitFacts>(facts: ReadonlyArray<F>, waits: ReviewWaits) =>
  Effect.gen(function* () {
    const candidates = facts.filter(fact => fact.waitingOn === '')
    if (candidates.length === 0) return facts
    const pending = yield* waits.pendingThreads(candidates.map(fact => fact.thread))
    if (pending.size === 0) return facts

    return facts.map((fact): F => (fact.waitingOn === '' && pending.has(fact.thread) ? { ...fact, state: 'waiting', waitingOn: reviewWait } : fact))
  }).pipe(Effect.orElseSucceed(() => facts))

/**
 * The reviews plugin's word on the thread list's facts (`threads.facts`) and its placement facts: a pending review
 * makes its row wait on the person (`waitingOn: 'review'`). Band `resilience` declares the order after the agent
 * loop's own `default` finalize, which fills the runs' state first, without naming a plugin that may be off.
 */
export const reviewWaitContributions = (waits: ReviewWaits) => [
  whenLoaded(
    contribute(threadsFacts).finalize({
      name: 'review-wait',
      band: 'resilience',
      map: output => Effect.map(reviewFacts(output.facts, waits), facts => ({ facts })),
    }),
  ),
  whenLoaded(
    contribute(threadsPlacementFacts).finalize({
      name: 'review-wait',
      band: 'resilience',
      map: output => Effect.map(reviewFacts(output.facts, waits), facts => ({ facts })),
    }),
  ),
  // A review change moves the counts with the rows: the counts read the placement facts again at once.
  whenLoaded(
    contribute(threadsCountsChanges).around({
      name: 'review-wait',
      wrap: next => input =>
        Stream.merge(
          next(input),
          Stream.unwrap(
            Effect.gen(function* () {
              const kernel = yield* Kernel

              return Stream.as(kernel.stream(threadsFactsChanges, {}), {})
            }),
          ),
        ),
    }),
  ),
]
