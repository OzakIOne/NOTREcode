import { assert, describe, it } from '@effect/vitest'
import { EventBuses, memoryTransport } from '@notrecode/events-bus'
import { Effect, PubSub } from 'effect'
import { TestClock } from 'effect/testing'
import { makeRoomHub } from '../src/rooms.ts'

/**
 * Two hubs, as two processes on one home: each has its own bus, and both buses share one transport, which is how the
 * events bus carries records between processes.
 */
const twoHubs = Effect.gen(function* () {
  const shared = yield* memoryTransport()
  const busA = yield* EventBuses.overTransport({ transport: yield* shared.forBus })
  const busB = yield* EventBuses.overTransport({ transport: yield* shared.forBus })

  return { a: yield* makeRoomHub(busA), b: yield* makeRoomHub(busB) }
})

/** Lets each bus's follower read what the other published: a few turns of the scheduler, no timer. */
const settle = Effect.gen(function* () {
  for (let turn = 0; turn < 20; turn++) yield* Effect.yieldNow
})

const alice = { room: 'desk', participant: 'alice', session: 's1' }

describe('presence rooms across two hubs', () => {
  it.effect('a value set on one hub reaches the other hub, and a drop there removes the person', () =>
    Effect.gen(function* () {
      const { a, b } = yield* twoHubs
      const heardOnA = yield* PubSub.subscribe(a.changes)
      const heardOnB = yield* PubSub.subscribe(b.changes)

      yield* a.put({ ...alice, value: { x: 1, y: 2 }, intervalMillis: 100 })
      yield* settle
      assert.deepStrictEqual(yield* b.people(alice.room), [{ participant: 'alice', session: 's1', value: { x: 1, y: 2 } }])
      assert.strictEqual(yield* PubSub.remaining(heardOnB), 1, 'the watchers of the other hub hear the change once')
      assert.strictEqual(yield* PubSub.remaining(heardOnA), 1, 'the hub that sent the change hears it once, not again from the bus')

      assert.isTrue(yield* a.drop(alice))
      yield* settle
      assert.deepStrictEqual(yield* b.people(alice.room), [], 'the drop on one hub removes the person on the other')
      assert.strictEqual(yield* PubSub.remaining(heardOnB), 2, 'the watchers of the other hub hear the drop')
    }).pipe(Effect.scoped),
  )

  it.effect('50 sets in one second on one hub reach the other as at most 10, the last one included', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(0)
      const { a, b } = yield* twoHubs
      // The join is sent at once and read by the other hub before the count starts, as the room join is in the operations.
      yield* a.put({ ...alice, value: { x: 0, y: 0 }, intervalMillis: 100 })
      yield* settle
      const heardOnB = yield* PubSub.subscribe(b.changes)

      // One set every 20 ms for one second: the sends are at most one per 100 ms, and the last value waits for its slot.
      for (let i = 0; i < 50; i++) {
        yield* a.put({ ...alice, value: { x: i, y: 0 }, intervalMillis: 100 })
        yield* TestClock.adjust(20)
      }
      yield* settle
      const sent = yield* PubSub.remaining(heardOnB)
      assert.isAtMost(sent, 10, 'at most ten changes reached the other hub')
      assert.isAtLeast(sent, 1)
      assert.deepStrictEqual(yield* b.people(alice.room), [{ participant: 'alice', session: 's1', value: { x: 49, y: 0 } }], 'the last value went out')
    }).pipe(Effect.scoped),
  )
})
