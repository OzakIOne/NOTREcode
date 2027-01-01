import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Deferred, Effect, Fiber, type Tracer } from 'effect'
import { PageTurns } from '../src/page-turns.ts'
import { agent, recordingTracer } from './harness.ts'

/** The spans the reads under it opened for their wait: one per read that had to stand in line. */
const waits = (spans: ReadonlyArray<Tracer.NativeSpan>) => spans.filter(span => span.name === 'messages.list waits')

const states = (spans: ReadonlyArray<Tracer.NativeSpan>) => waits(spans).map(span => span.status._tag)

describe('page turns say when a read waits', () => {
  it.effect('a read that has to wait leaves one span of the wait, with the line it found and who asked', () =>
    Effect.gen(function* () {
      const { spans, tracer } = recordingTracer()
      const turns = PageTurns.make({ places: 1 })
      // Reads that end when the case says so: the one holding the place, and the one that ran once it had it.
      const holding = yield* Deferred.make<void>()
      const reading = yield* Deferred.make<void>()
      const started = yield* Deferred.make<void>()

      yield* Effect.gen(function* () {
        const walk = yield* Effect.forkChild(turns.read('walk')(Deferred.await(holding)), { startImmediately: true })
        const page = yield* Effect.forkChild(
          turns.read('page')(
            Effect.gen(function* () {
              yield* Deferred.succeed(started, undefined)
              yield* Deferred.await(reading)
            }),
          ),
          { startImmediately: true },
        )

        // One read waits: one span, named for the wait, saying the thread, the read ahead, the threads in line and the
        // caller. The wait does not say the thread was read: the read keeps its own span.
        assert.deepStrictEqual(
          waits(spans).map(span => Object.fromEntries(span.attributes)),
          [{ thread: 'page', ahead: 1, threads: 1, caller: 'claude', callerKind: 'agent' }],
        )
        // Still open while the read stands in line, so it covers the wait and nothing else.
        assert.deepStrictEqual(states(spans), ['Started'])

        yield* Deferred.succeed(holding, undefined)
        yield* Deferred.await(started)
        assert.deepStrictEqual(states(spans), ['Ended'])

        yield* Deferred.succeed(reading, undefined)
        yield* Fiber.join(page)
        yield* Fiber.join(walk)
        // The read that held the place, and the one that went on, add no span of their own.
        assert.lengthOf(waits(spans), 1)
      }).pipe(withInvocation(agent), Effect.withTracer(tracer))
    }),
  )

  it.effect('a read that gets a place at once leaves none', () =>
    Effect.gen(function* () {
      const { spans, tracer } = recordingTracer()
      const turns = PageTurns.make({ places: 1 })

      yield* Effect.forEach([1, 2, 3], at => turns.read(`thread ${at}`)(Effect.void)).pipe(withInvocation(agent), Effect.withTracer(tracer))

      assert.lengthOf(waits(spans), 0)
    }),
  )

  it.effect('a second read in line counts the reads before it, on another thread too', () =>
    Effect.gen(function* () {
      const { spans, tracer } = recordingTracer()
      const turns = PageTurns.make({ places: 1 })
      const holding = yield* Deferred.make<void>()

      yield* Effect.gen(function* () {
        const walk = yield* Effect.forkChild(turns.read('walk')(Deferred.await(holding)), { startImmediately: true })
        const page = yield* Effect.forkChild(turns.read('page')(Effect.void), { startImmediately: true })
        const other = yield* Effect.forkChild(turns.read('other')(Effect.void), { startImmediately: true })

        assert.deepStrictEqual(
          waits(spans).map(span => Object.fromEntries(span.attributes)),
          [
            // The read being served is ahead of the first in line; the second waits behind both, on a thread of its own.
            { thread: 'page', ahead: 1, threads: 1, caller: 'claude', callerKind: 'agent' },
            { thread: 'other', ahead: 2, threads: 2, caller: 'claude', callerKind: 'agent' },
          ],
        )

        yield* Deferred.succeed(holding, undefined)
        yield* Fiber.join(walk)
        yield* Fiber.join(page)
        yield* Fiber.join(other)
        assert.lengthOf(waits(spans), 2)
      }).pipe(withInvocation(agent), Effect.withTracer(tracer))
    }),
  )
})
