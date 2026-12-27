import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import {
  type PlacementFacts,
  type ThreadFacts,
  threadsCounts,
  threadsCountsChanges,
  threadsFacts,
  threadsPersonWaits,
  threadsPlacementFacts,
} from '@notrecode/threads/facts'
import { Effect, Schema, Stream } from 'effect'

/** The threads that wait for the owner now, and a word at each change. */
interface Waits {
  readonly waiting: () => ReadonlyArray<string>
  readonly changes: Stream.Stream<unknown>
}

/** After the agent loop, which reads the turn that asks as one that works. */
const last = { band: 'resilience' } as const

const Asked = Schema.Struct({
  questions: Schema.Array(
    Schema.Struct({ threadId: Schema.optionalKey(Schema.NullOr(Schema.String)), relayThreadId: Schema.optionalKey(Schema.NullOr(Schema.String)) }),
  ),
})

/** The threads that have an open question of another kind: `threads.counts` holds them already. */
const askedElsewhere = Effect.gen(function* () {
  const kernel = yield* Kernel
  const { questions } = yield* Schema.decodeUnknownEffect(Asked)(yield* kernel.invokeEncoded('questions.list', { status: 'open', limit: 200 }))

  return new Set(questions.map(question => question.relayThreadId ?? question.threadId))
}).pipe(Effect.orElseSucceed(() => new Set<string | null | undefined>()))

/**
 * A thread whose agent waits for the owner's word on their Chrome is one that needs them, wherever they are: under "Needs
 * you" in the thread list, in the counts, and at once on an open page. The turn itself goes on running, so nothing else says it.
 */
export const attentionContributions = ({ waiting, changes }: Waits) => {
  const placed = <A extends ThreadFacts | PlacementFacts>(facts: ReadonlyArray<A>, more: Partial<A>): ReadonlyArray<A> => {
    const waits = new Set(waiting())

    return waits.size === 0
      ? facts
      : facts.map(fact => (waits.has(fact.thread) ? { ...fact, state: 'waiting' as const, waitingOn: 'chrome', inLine: false, empty: false, ...more } : fact))
  }

  return [
    whenLoaded(
      contribute(threadsFacts).finalize({
        name: 'chrome-waits',
        ...last,
        map: ({ facts }) => Effect.sync(() => ({ facts: placed<ThreadFacts>(facts, { activity: 'Waiting for you' }) })),
      }),
    ),
    whenLoaded(
      contribute(threadsPlacementFacts).finalize({
        name: 'chrome-waits',
        ...last,
        map: ({ facts }) => Effect.sync(() => ({ facts: placed<PlacementFacts>(facts, {}) })),
      }),
    ),
    whenLoaded(
      contribute(threadsCounts).finalize({
        name: 'chrome-waits',
        ...last,
        map: (counts, { project, startedBy }) =>
          Effect.gen(function* () {
            const threads = waiting()
            if (threads.length === 0) return counts
            const { facts } = yield* (yield* Kernel).invoke(threadsPlacementFacts, {
              threads,
              ...(project === undefined ? {} : { project }),
              ...(startedBy === undefined ? {} : { startedBy }),
            })
            const counted = yield* askedElsewhere

            return { ...counts, attention: counts.attention + facts.filter(({ thread }) => !counted.has(thread)).length }
          }).pipe(Effect.orElseSucceed(() => counts)),
      }),
    ),
    whenLoaded(
      contribute(threadsCountsChanges).around({
        name: 'chrome-waits',
        wrap: next => input => Stream.merge(next(input), Stream.as(changes, {})),
      }),
    ),
    whenLoaded(
      contribute(threadsPersonWaits).around({
        name: 'chrome-waits',
        wrap: next => input => Stream.merge(next(input), moved({ waiting, changes })),
      }),
    ),
  ]
}

/** The threads that wait already, then each one that starts or stops. */
const moved = ({ waiting, changes }: Waits) =>
  Stream.suspend(() => {
    let before: ReadonlySet<string> = new Set()

    return changes.pipe(
      Stream.flatMap(() => {
        const now = new Set(waiting())
        const steps = [
          ...[...now].filter(threadId => !before.has(threadId)).map(threadId => ({ threadId, waits: true })),
          ...[...before].filter(threadId => !now.has(threadId)).map(threadId => ({ threadId, waits: false })),
        ]
        before = now

        return Stream.fromIterable(steps)
      }),
    )
  })
