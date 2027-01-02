import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Deferred, Effect, Fiber, type Tracer } from 'effect'
import { SqlClient } from 'effect/sql'
import { messagesList } from '../src/contracts.ts'
import { makeThreadsPlugin } from '../src/index.ts'
import { PageTurns } from '../src/page-turns.ts'
import { alice, createThread, database, recordingTracer, statements } from './harness.ts'

/** A thread that already holds `count` messages, as another process would have left it: written by one statement. */
const filled = Effect.fn('test filled thread')(function* (kernel: KernelShape, count: number) {
  const sql = yield* SqlClient.SqlClient
  const thread = yield* createThread(kernel)
  yield* sql`WITH RECURSIVE n(seq) AS (SELECT 1 UNION ALL SELECT seq + 1 FROM n WHERE seq < ${count})
    INSERT INTO messages (id, thread_id, seq, parts, author, on_behalf_of, correlation_id, at)
    SELECT ${thread.id} || ':' || seq, ${thread.id}, seq, '[{"_tag":"Text","text":"m' || seq || '"}]',
      json_object('id', 'alice', 'kind', 'human', 'installation', NULL), NULL, 'c' || seq, 1700000000000 + seq FROM n`

  return thread.id
})

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, n) => from + n)

/** The page this case asks for: the oldest page of a thread, five messages and the one that says another page follows. */
const oldPage = /FROM messages WHERE thread_id = \? AND seq > \? AND seq < \? ORDER BY seq ASC/u

/** One span per read that had to stand in line for a place in the page queue. */
const waits = (spans: ReadonlyArray<Tracer.NativeSpan>) => spans.filter(span => span.name === 'messages.list waits')

/** The statements that read a page of messages, in the order the server sent them. */
const pageReads = (spans: ReadonlyArray<Tracer.NativeSpan>) => statements(spans).filter(statement => oldPage.test(statement))

describe('a page read in flight', () => {
  it.live('a burst of views asking for one page reads it once, and none of them stands in line', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([makeThreadsPlugin()])
      // Three long pages of three threads hold every place but one while the burst arrives, the way a slow walk and a
      // few open tabs do on the server.
      const long = yield* Effect.forEach(range(1, 3), () => filled(kernel, 1_200))
      const shared = yield* filled(kernel, 40)
      const read = (input: typeof messagesList.input.Type) => kernel.invoke(messagesList, input).pipe(withInvocation(alice))
      // What every caller of the burst must still be handed, read before anything else runs and outside the counting.
      const alone = yield* read({ thread: shared, limit: 5 })

      const { spans, tracer } = recordingTracer()
      const burst = Effect.gen(function* () {
        const holding = yield* Effect.forEach(long, thread => Effect.forkChild(read({ thread, order: 'desc', limit: 500 }), { startImmediately: true }))
        const asked = yield* Effect.forEach(range(1, 20), () => Effect.forkChild(read({ thread: shared, limit: 5 }), { startImmediately: true }))
        const answers = yield* Effect.forEach(asked, fiber => Fiber.join(fiber))
        yield* Effect.forEach(holding, fiber => Fiber.join(fiber))

        return answers
      }).pipe(Effect.withTracer(tracer))

      const answers = yield* burst
      // One read of the page is under way, so the other nineteen take its answer instead of a place of their own.
      assert.lengthOf(waits(spans), 0)
      // And the page is read once, not once per caller: the two statements one read of it sends, five messages and the
      // one that says another page follows.
      assert.lengthOf(pageReads(spans), 2)
      for (const page of answers) assert.deepStrictEqual(page, alone)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('one read of a page answers every caller that asks for it while it is read', () =>
    Effect.gen(function* () {
      const turns = PageTurns.make({ places: 4 })
      const started = yield* Deferred.make<void>()
      const holding = yield* Deferred.make<void>()
      let reads = 0
      const read = turns.share(
        'page',
        Effect.gen(function* () {
          reads += 1
          yield* Deferred.succeed(started, undefined)
          yield* Deferred.await(holding)

          return 'the page'
        }),
      )
      const ahead = yield* Effect.forkChild(read, { startImmediately: true })
      yield* Deferred.await(started)
      // Four callers ask while the page is being read: none of them reads it.
      const behind = yield* Effect.forEach(range(1, 4), () => Effect.forkChild(read, { startImmediately: true }))

      yield* Deferred.succeed(holding, undefined)
      assert.strictEqual(yield* Fiber.join(ahead), 'the page')
      assert.deepStrictEqual(yield* Effect.forEach(behind, fiber => Fiber.join(fiber)), ['the page', 'the page', 'the page', 'the page'])
      assert.strictEqual(reads, 1)
    }),
  )

  it.effect('a read whose read ahead is interrupted takes the page itself, so nobody waits for a read that ended', () =>
    Effect.gen(function* () {
      const turns = PageTurns.make({ places: 1 })
      const holding = yield* Deferred.make<void>()
      const ahead = yield* Effect.forkChild(turns.share('page', Deferred.await(holding)), { startImmediately: true })
      const behind = yield* Effect.forkChild(turns.share('page', Effect.succeed('read by the one behind')), { startImmediately: true })

      yield* Fiber.interrupt(ahead)
      assert.strictEqual(yield* Fiber.join(behind), 'read by the one behind')
    }),
  )

  it.effect('a page read again afterwards is read anew: what one read hands on is not kept', () =>
    Effect.gen(function* () {
      const turns = PageTurns.make({ places: 2 })
      let reads = 0
      const read = turns.share(
        'page',
        Effect.sync(() => (reads += 1)),
      )

      assert.deepStrictEqual([yield* read, yield* read], [1, 2])
      assert.strictEqual(reads, 2)
    }),
  )
})
