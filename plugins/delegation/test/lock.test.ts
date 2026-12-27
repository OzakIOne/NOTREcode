import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Fiber, Ref } from 'effect'
import { keyedLock } from '../src/lock.ts'

/**
 * The lock `agent.delegate` holds around its counts. Two delegation calls at once would both read the same count before
 * either wrote a row, and both pass a limit the other was about to fill; one call interrupted while it waits on the other
 * must not hand out a permit it never held, which would let two later calls run together.
 */

interface Marks {
  /** Signalled once the call is inside the lock, so a test never reads the log before it can be filled. */
  readonly reached?: Deferred.Deferred<void>
  /** Held open until the test releases it, so another call has to wait. */
  readonly gate?: Deferred.Deferred<void>
}

/** A call that says when it enters and when it leaves, so the log shows whether two ever overlapped. */
const body = (log: Ref.Ref<ReadonlyArray<string>>, name: string, marks: Marks = {}) =>
  Effect.gen(function* () {
    yield* Ref.update(log, entries => [...entries, `${name}-in`])
    if (marks.reached !== undefined) yield* Deferred.succeed(marks.reached, undefined)
    if (marks.gate !== undefined) yield* Deferred.await(marks.gate)
    yield* Ref.update(log, entries => [...entries, `${name}-out`])
  })

describe('the coordinator lock', () => {
  it.effect('two calls for one key run one after the other, two keys side by side', () =>
    Effect.gen(function* () {
      const lock = keyedLock()
      const log = yield* Ref.make<ReadonlyArray<string>>([])
      const gate = yield* Deferred.make<void>()
      const reached = yield* Deferred.make<void>()

      const first = yield* Effect.forkChild(lock.hold('coordinator', body(log, 'first', { gate, reached })))
      yield* Deferred.await(reached)
      yield* lock.hold('other-coordinator', body(log, 'beside'))
      const queued = yield* Effect.forkChild(lock.hold('coordinator', body(log, 'queued')))
      yield* Effect.yieldNow

      // The other coordinator never waited for the held one; the same key did.
      assert.deepEqual(yield* Ref.get(log), ['first-in', 'beside-in', 'beside-out'])

      yield* Deferred.succeed(gate, undefined)
      yield* Fiber.join(first)
      yield* Fiber.join(queued)
      assert.deepEqual(yield* Ref.get(log), ['first-in', 'beside-in', 'beside-out', 'first-out', 'queued-in', 'queued-out'])
      assert.strictEqual(lock.keys(), 0, 'no entry stays behind once nobody holds the key')
    }),
  )

  it.effect('a call interrupted while it waits leaves no permit behind, so two later ones never overlap', () =>
    Effect.gen(function* () {
      const lock = keyedLock()
      const log = yield* Ref.make<ReadonlyArray<string>>([])
      const gate = yield* Deferred.make<void>()
      const reached = yield* Deferred.make<void>()

      const first = yield* Effect.forkChild(lock.hold('coordinator', body(log, 'first', { gate, reached })))
      yield* Deferred.await(reached)
      // The marker is signalled in the fiber that then waits, so the interrupt below lands on a call that is already
      // parked on the permit and not on one that has yet to ask for it.
      const arrived = yield* Deferred.make<void>()
      const waiting = yield* Effect.forkChild(Effect.andThen(Deferred.succeed(arrived, undefined), lock.hold('coordinator', body(log, 'waiting', { gate }))))
      yield* Deferred.await(arrived)
      yield* Effect.yieldNow

      // Interrupted while it waits for the permit the first call holds: releasing a permit it never took here is what
      // left two free for every call that came later.
      yield* Fiber.interrupt(waiting)
      yield* Deferred.succeed(gate, undefined)
      yield* Fiber.join(first)
      assert.deepEqual(yield* Ref.get(log), ['first-in', 'first-out'], 'the interrupted call never ran')
      assert.strictEqual(lock.keys(), 0)

      // Every call after the interruption still waits its turn: none of them finds a permit it may take twice.
      const inside = yield* Ref.make(0)
      const most = yield* Ref.make(0)
      const guarded = Effect.gen(function* () {
        const now = yield* Ref.updateAndGet(inside, count => count + 1)
        yield* Ref.update(most, seen => Math.max(seen, now))
        yield* Effect.yieldNow
        yield* Ref.update(inside, count => count - 1)
      })
      yield* Effect.all([lock.hold('coordinator', guarded), lock.hold('coordinator', guarded)], { concurrency: 'unbounded' })
      assert.strictEqual(yield* Ref.get(most), 1, 'two calls for this coordinator ran together')
    }),
  )
})
