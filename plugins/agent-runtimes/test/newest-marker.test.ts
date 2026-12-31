import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { type Message, type MessagePart, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path, Tracer } from 'effect'
import { SqlClient } from 'effect/sql'
import { ExternalThreadHistory } from '../src/history.ts'

const alice = { participant: { id: 'alice', kind: 'human' }, scope: {}, correlationId: 'corr-alice' } as const
const kind = 'fixture.mark'
const mark = (name: string): MessagePart => ({ _tag: 'Extension', kind, data: { name } })

const post = (kernel: KernelShape, thread: string, part: MessagePart) => kernel.invoke(messagesSend, { thread, parts: [part] }).pipe(withInvocation(alice))

/** Adds `count` unmarked messages in one statement, copies of the thread's first one: only their number matters here. */
const pad = (thread: string, count: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const columns = yield* sql.unsafe<{ readonly name: string }>('PRAGMA table_info(messages)')
    const values = new Map([
      ['id', "'pad-' || (top.seq + n)"],
      ['seq', 'top.seq + n'],
      ['correlation_id', "'pad-' || (top.seq + n)"],
    ])
    const names = columns.map(column => column.name)
    yield* sql.unsafe(
      `WITH RECURSIVE counter(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM counter WHERE n < ${count}),
         top AS (SELECT MAX(seq) AS seq FROM messages WHERE thread_id = ?)
       INSERT INTO messages (${names.join(', ')})
       SELECT ${names.map(name => values.get(name) ?? `first.${name}`).join(', ')}
       FROM counter, top, (SELECT * FROM messages WHERE thread_id = ? ORDER BY seq LIMIT 1) first`,
      [thread, thread],
    )
  })

const named = (name: string) => (messages: ReadonlyArray<Message>) =>
  messages.some(message => message.parts.some(part => part._tag === 'Extension' && JSON.stringify(part.data) === JSON.stringify({ name }))) ? name : null

/** Runs `body` on a thread whose first message is plain, and says which pages the search for `name` asked SQLite for. */
const withThread = <A, E>(
  body: (thread: {
    readonly mark: (name: string) => Effect.Effect<unknown, unknown>
    readonly pad: (count: number) => Effect.Effect<unknown, unknown, SqlClient.SqlClient>
    readonly find: (name: string) => Effect.Effect<{ readonly found: string | null; readonly bounded: ReadonlyArray<boolean> }, unknown>
  }) => Effect.Effect<A, E, SqlClient.SqlClient>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const filename = path.join(yield* fs.makeTempDirectoryScoped(), 'newest-marker.db')

    return yield* Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* kernel.invoke(threadsCreate, { title: 'Long thread' }).pipe(withInvocation(alice))
      yield* post(kernel, thread.id, { _tag: 'Text', text: 'first' })

      return yield* body({
        mark: name => post(kernel, thread.id, mark(name)),
        pad: count => pad(thread.id, count),
        find: name =>
          Effect.gen(function* () {
            const bounded: Array<boolean> = []
            const recording = Tracer.make({
              span: options => {
                const span = new Tracer.NativeSpan(options)
                const attribute = span.attribute.bind(span)
                span.attribute = (key, value) => {
                  // The kind is a bound parameter now (`message_marks`, 6df06843), so the query text names the table, not the kind.
                  if (key === 'db.query.text' && typeof value === 'string' && value.includes('message_marks')) bounded.push(value.includes('OFFSET'))
                  attribute(key, value)
                }
                return span
              },
            })
            const found = yield* ExternalThreadHistory.newestMarked({ threadId: thread.id, kind, pick: named(name) }).pipe(
              Effect.provideService(Kernel, kernel),
              Effect.provideService(Tracer.Tracer, recording),
              withInvocation(alice),
            )

            return { found, bounded }
          }),
      })
    }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe("a thread's newest marker", () => {
  it.effect('is found among the newest messages without reading a long thread to its start', () =>
    withThread(thread =>
      Effect.gen(function* () {
        yield* thread.pad(5_000)
        yield* thread.mark('near')
        yield* thread.pad(100)
        assert.deepStrictEqual(yield* thread.find('near'), { found: 'near', bounded: [true] })
        yield* thread.pad(1_000)
        assert.deepStrictEqual(yield* thread.find('near'), { found: 'near', bounded: [true, true] })
      }),
    ),
  )

  it.effect('is still found behind the newest messages, past newer ones that are not it', () =>
    withThread(thread =>
      Effect.gen(function* () {
        yield* thread.mark('old')
        yield* thread.pad(4_500)
        yield* Effect.forEach(['other 1', 'other 2', 'other 3'], thread.mark)
        assert.strictEqual((yield* thread.find('old')).found, 'old')
        assert.isNull((yield* thread.find('never written')).found)
      }),
    ),
  )
})
