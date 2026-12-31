import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { temporaryDatabaseFile } from '@notrecode/storage-test/database'
import { agent, human } from '@notrecode/kernel-test/invocation'
import { sqlIdempotencyStore } from '@notrecode/storage/idempotency-store'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
import { type Message, messagesList, messagesSend } from '../src/contracts.ts'
import { threadsPlugin } from '../src/index.ts'
import { alice, createThread, text } from './harness.ts'

/**
 * A person's own message never appears twice: the page keeps one key per message and sends it again after a
 * lost answer, a reload or a restart of the server.
 */
const key = 'intent-0001'

/** One boot of the server over `filename`, its answers kept in the same database, as the runtime wires them. */
const boot = <A, E>(filename: string, use: (kernel: KernelShape) => Effect.Effect<A, E, SqlClient.SqlClient>) =>
  Effect.flatMap(makeKernelWithBus([threadsPlugin]), use).pipe(
    Effect.scoped,
    Effect.provide(sqlIdempotencyStore.pipe(Layer.provideMerge(SqlitePlatform.node({ filename })))),
  )

const sendAs = (kernel: KernelShape, thread: string, as: Invocation, words = 'hello') =>
  kernel.invoke(messagesSend, { thread, parts: [text(words)], idempotencyKey: key }).pipe(withInvocation(as))

const idsIn = (kernel: KernelShape, thread: string) =>
  kernel.invoke(messagesList, { thread }).pipe(
    Effect.map(page => page.messages.map((message: Message) => message.id)),
    withInvocation(alice),
  )

describe('a person sending their message again under the same key', () => {
  it.live('after a restart onto a new build, posts nothing: the answer the old build stored still counts', () =>
    Effect.gen(function* () {
      const filename = yield* temporaryDatabaseFile('threads.db')
      const { thread, first } = yield* boot(filename, kernel =>
        Effect.gen(function* () {
          const created = yield* createThread(kernel)
          const sent = yield* sendAs(kernel, created.id, alice)
          const sql = yield* SqlClient.SqlClient
          // What the build before 2026-12-24 left: its answer under the key it wrote, spelled out, and no name on the message.
          yield* sql`UPDATE idempotency SET key = ${JSON.stringify(['', 'alice', 'messages.send', key])}`
          yield* sql`DELETE FROM message_once`

          return { thread: created.id, first: sent.id }
        }),
      )
      yield* boot(filename, kernel =>
        Effect.gen(function* () {
          assert.strictEqual((yield* sendAs(kernel, thread, alice)).id, first)
          assert.deepStrictEqual(yield* idsIn(kernel, thread), [first])
        }),
      )
    }).pipe(Effect.scoped),
  )

  it.live('from another tab, whose context names the thread, the project or neither, posts nothing', () =>
    Effect.gen(function* () {
      const filename = yield* temporaryDatabaseFile('threads.db')
      yield* boot(filename, kernel =>
        Effect.gen(function* () {
          const thread = (yield* createThread(kernel)).id
          const first = (yield* sendAs(kernel, thread, alice)).id
          const answers = yield* Effect.forEach([{ thread }, { project: 'p' }, { project: 'p', thread }, {}], scope =>
            sendAs(kernel, thread, human('alice', { scope })),
          )
          assert.deepStrictEqual(
            answers.map(message => message.id),
            [first, first, first, first],
          )
          assert.deepStrictEqual(yield* idsIn(kernel, thread), [first])
        }),
      )
    }).pipe(Effect.scoped),
  )

  it.live('posts nothing when the server died before it kept its answer, or the ten minutes it keeps one are over', () =>
    Effect.gen(function* () {
      const filename = yield* temporaryDatabaseFile('threads.db')
      const { thread, first } = yield* boot(filename, kernel =>
        Effect.gen(function* () {
          const created = yield* createThread(kernel)
          const sent = yield* sendAs(kernel, created.id, alice)
          const sql = yield* SqlClient.SqlClient
          // Either way the server that answers the retry finds the message and no answer.
          yield* sql`DELETE FROM idempotency`

          return { thread: created.id, first: sent.id }
        }),
      )
      yield* boot(filename, kernel =>
        Effect.gen(function* () {
          assert.strictEqual((yield* sendAs(kernel, thread, alice)).id, first)
          assert.deepStrictEqual(yield* idsIn(kernel, thread), [first])
          yield* (yield* SqlClient.SqlClient)`DELETE FROM idempotency`
        }),
      )
      yield* boot(filename, kernel =>
        Effect.gen(function* () {
          const edited = yield* sendAs(kernel, thread, alice, 'hello, edited after the send failed')
          assert.deepStrictEqual(yield* idsIn(kernel, thread), [first, edited.id], 'edited words are another message, never dropped')
        }),
      )
    }).pipe(Effect.scoped),
  )

  it.live('keeps another person’s message, and an agent’s that picks its own keys', () =>
    Effect.gen(function* () {
      const filename = yield* temporaryDatabaseFile('threads.db')
      yield* boot(filename, kernel =>
        Effect.gen(function* () {
          const thread = (yield* createThread(kernel)).id
          const other = (yield* createThread(kernel, { title: 'Other' })).id
          const first = yield* sendAs(kernel, thread, alice)
          const bobs = yield* sendAs(kernel, thread, human('bob'))
          const agents = yield* sendAs(kernel, thread, agent('coordinator', { scope: { thread: other } }))
          assert.deepStrictEqual(yield* idsIn(kernel, thread), [first.id, bobs.id, agents.id])
          const sql = yield* SqlClient.SqlClient
          assert.lengthOf(yield* sql`SELECT once FROM message_once`, 2, 'only a person’s key names a message for good')
        }),
      )
    }).pipe(Effect.scoped),
  )
})
