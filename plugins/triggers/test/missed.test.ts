import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { Clock, Effect, Layer, type Schema, Stream } from 'effect'
import { expandWake, type SourceEvent, triggersPlugin, triggersSource } from '../src/index.ts'

const database = temporaryDatabase('notrecode.sqlite')

const withKernel = <A, E>(body: (kernel: KernelShape) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const kernel = yield* makeKernel([triggersPlugin({ reconcileInterval: '1 day', restartDelay: '1 day' })])
    return yield* body(kernel)
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database)))

/** The first `count` events of one timer or cron source, as the supervisor reads them. */
const eventsOf = (
  kernel: KernelShape,
  input: {
    readonly type: string
    readonly config: typeof Schema.Json.Type
    readonly cursor: typeof Schema.Json.Type
    readonly createdAt: number
    readonly onMissed?: 'latest' | 'skip'
  },
  count: number,
) =>
  kernel.stream(triggersSource, { triggerId: 'probe', ...input }).pipe(
    Stream.take(count),
    Stream.runCollect,
    Effect.map(events => [...events]),
    Effect.orDie,
  )

const dueOf = (event: SourceEvent) => (typeof event.data === 'object' && event.data !== null && 'due' in event.data ? Number(event.data.due) : NaN)
const cursorLast = (event: SourceEvent) =>
  typeof event.cursor === 'object' && event.cursor !== null && 'last' in event.cursor ? Number(event.cursor.last) : null

describe('a repeating source that missed instants while nothing ran', () => {
  it.live('timer onMissed latest fires one catch-up run for the latest missed instant, then keeps its cadence', () =>
    withKernel(kernel =>
      Effect.gen(function* () {
        const start = yield* Clock.currentTimeMillis
        const last = start - 1_000
        const events = yield* eventsOf(kernel, { type: 'timer', config: { every: '20 millis' }, cursor: { last }, createdAt: start - 2_000 }, 2)
        const [first, second] = events
        assert.isDefined(first)
        assert.isDefined(second)
        assert.isNotTrue(first.checkpoint === true, 'the catch-up run fires, it is not a checkpoint')
        const firstDue = dueOf(first)
        assert.isAtLeast(firstDue - last, 900, 'it fires for the latest missed instant, not for the first one missed')
        assert.isAtMost(firstDue, (yield* Clock.currentTimeMillis) + 20)
        assert.strictEqual(cursorLast(first), firstDue)
        assert.strictEqual(dueOf(second), firstDue + 20, 'the next run is the next instant, never a replay of the backlog')
      }),
    ),
  )

  it.live('timer onMissed skip moves the saved position to now without firing the missed instants', () =>
    withKernel(kernel =>
      Effect.gen(function* () {
        const start = yield* Clock.currentTimeMillis
        const last = start - 1_000
        const events = yield* eventsOf(
          kernel,
          { type: 'timer', config: { every: '20 millis' }, cursor: { last }, createdAt: start - 2_000, onMissed: 'skip' },
          2,
        )
        const [skipped, next] = events
        assert.isDefined(skipped)
        assert.isDefined(next)
        assert.isTrue(skipped.checkpoint === true, 'a skipped backlog is a checkpoint, never a fire')
        const movedTo = dueOf(skipped)
        assert.isAtLeast(movedTo - last, 900, 'the position advances to the latest missed instant, not one step')
        assert.strictEqual(cursorLast(skipped), movedTo)
        assert.isNotTrue(next.checkpoint === true, 'the schedule runs again from the new position')
        assert.strictEqual(dueOf(next), movedTo + 20)
      }),
    ),
  )

  it.live('cron onMissed latest fires once for the latest missed minute; skip advances past it', () =>
    withKernel(kernel =>
      Effect.gen(function* () {
        const start = yield* Clock.currentTimeMillis
        const last = start - 10 * 60_000
        const latest = yield* eventsOf(kernel, { type: 'cron', config: { expression: '* * * * *' }, cursor: { last }, createdAt: start - 20 * 60_000 }, 1)
        const fired = latest[0]
        assert.isDefined(fired)
        assert.isNotTrue(fired.checkpoint === true)
        assert.isAtLeast(dueOf(fired), start - 60_000, 'the latest missed occurrence, not the first')
        const skipped = yield* eventsOf(
          kernel,
          { type: 'cron', config: { expression: '* * * * *' }, cursor: { last }, createdAt: start - 20 * 60_000, onMissed: 'skip' },
          1,
        )
        const checkpoint = skipped[0]
        assert.isDefined(checkpoint)
        assert.isTrue(checkpoint.checkpoint === true)
        assert.strictEqual(cursorLast(checkpoint), dueOf(checkpoint))
        assert.isAtLeast(dueOf(checkpoint), start - 60_000)
      }),
    ),
  )

  it.live('a one-shot timer still fires when it is already due, whatever onMissed says', () =>
    withKernel(kernel =>
      Effect.gen(function* () {
        const start = yield* Clock.currentTimeMillis
        const events = yield* eventsOf(kernel, { type: 'timer', config: { after: '1 second' }, cursor: null, createdAt: start - 5_000, onMissed: 'skip' }, 1)
        const fired = events[0]
        assert.isDefined(fired)
        assert.isNotTrue(fired.checkpoint === true)
        assert.strictEqual(dueOf(fired), start - 4_000)
      }),
    ),
  )

  it('wake carries onMissed into the trigger spec', () => {
    const expanded = expandWake({ on: 'timer', every: '1h', onMissed: 'skip' }, 't1')
    assert.strictEqual(expanded._tag, 'Spec')
    if (expanded._tag !== 'Spec') return
    assert.strictEqual(expanded.spec.onMissed, 'skip')
    assert.deepStrictEqual(expanded.spec.action, { _tag: 'Wake', threadId: 't1' })
  })
})
