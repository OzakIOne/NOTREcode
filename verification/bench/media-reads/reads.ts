/**
 * What the Media panel costs on a long thread: opened for the first time, opened again after a restart, and after five
 * new messages.
 *
 *   node verification/bench/media-reads/reads.ts [--messages 70000]    without it: 1,000, 10,000 and 70,000
 *
 * Fills a scratch SQLite file (a temp directory, removed at the end) with one thread, one message in fifty naming a
 * picture, and asks `artifacts.media` the way the open panel does: `partial`, again 250 ms later until all is read. One
 * JSON line per opening: message rows read, calls, whole time, the time of the first answer, the longest single
 * database statement and the longest time nothing else in the process ran. The last line is SQLite's plan for each statement of a reading. No assertion: numbers only.
 */
import { makeKernelWithBus } from '../../../packages/events-bus/src/testing.ts'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { contribute } from '@notrecode/kernel/contribution'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { withInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Console, Effect, Layer, Tracer } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { SqlClient } from 'effect/sql'
import { temporaryDatabaseFile } from '../../../packages/storage/test/database.ts'
import { human } from '../../../packages/kernel/test/invocation.ts'
import { artifactsMedia } from '../../../plugins/artifacts/src/contracts.ts'
import { artifactsPlugin } from '../../../plugins/artifacts/src/index.ts'
import { messagesList, messagesSend, threadsCreate } from '../../../plugins/threads/src/contracts.ts'
import { makeThreadsPlugin } from '../../../plugins/threads/src/index.ts'

const asked = Number(globalThis.process.argv[globalThis.process.argv.indexOf('--messages') + 1])
const sizes = globalThis.process.argv.includes('--messages') && Number.isInteger(asked) && asked > 0 ? [asked] : [1000, 10_000, 70_000]

/** One message in eight carries a 2 KB tool result, one in fifty names a picture, the rest a line of text. */
const fill = Effect.fn('bench fill')(function* (thread: string, messages: number) {
  const sql = yield* SqlClient.SqlClient
  const long = 'x'.repeat(2_000)
  yield* sql`WITH RECURSIVE n(seq) AS (SELECT 1 UNION ALL SELECT seq + 1 FROM n WHERE seq < ${messages})
    INSERT INTO messages (id, thread_id, seq, parts, author, on_behalf_of, correlation_id, at)
    SELECT ${thread} || ':' || seq, ${thread}, seq,
      CASE WHEN seq % 50 = 0
        THEN '[{"_tag":"Text","text":"see out/shot-' || seq || '.png"}]'
        WHEN seq % 8 = 0
        THEN '[{"_tag":"ToolResult","callId":"c' || seq || '","output":"' || ${long} || '","isError":false}]'
        ELSE '[{"_tag":"Text","text":"message ' || seq || ' of a long thread"}]' END,
      json_object('id', 'alice', 'kind', CASE WHEN seq % 10 = 1 THEN 'human' ELSE 'agent' END, 'installation', NULL), NULL, 'c' || seq, 1700000000000 + seq FROM n`
})

let rows = 0
const counter = definePlugin({
  id: 'row-counter',
  version: '1',
  setup: Effect.succeed([
    contribute(messagesList).around({
      name: 'row-counter',
      band: 'innermost',
      wrap: next => input =>
        Effect.tap(next(input), page =>
          Effect.sync(() => {
            rows += page.messages.length
          }),
        ),
    }),
  ]),
})

const round = (ms: number) => Math.round(ms * 10) / 10

/** Every statement leaves a span with its text; the driver runs it synchronously, so its length is how long it holds the server. */
const spans: Array<Tracer.NativeSpan> = []
const tracer = Tracer.make({
  span: options => {
    const span = new Tracer.NativeSpan(options)
    spans.push(span)
    return span
  },
})
const statementTimes = () =>
  spans
    .splice(0)
    .filter(({ attributes }) => attributes.has('db.query.text'))
    .map(({ status }) => (status._tag === 'Ended' ? Number(status.endTime - status.startTime) / 1e6 : 0))

/** The longest time in which nothing else in the process ran, seen by a timer that wants to run every millisecond. */
const watchStandstill = () => {
  let last = performance.now()
  let longest = 0
  const look = () => {
    const now = performance.now()
    longest = Math.max(longest, now - last)
    last = now
  }
  const timer = setInterval(look, 1)

  return () => {
    clearInterval(timer)
    look()

    return longest
  }
}

const open = Effect.fn('bench open')(function* (kernel: KernelShape, opening: string, thread: string, messages: number) {
  rows = 0
  spans.length = 0
  const standstill = watchStandstill()
  const started = performance.now()
  let page = yield* kernel.invoke(artifactsMedia, { thread, limit: 24 })
  const firstAnswer = performance.now() - started
  let calls = 1
  const firstPage = { firstRows: rows, firstAnswerMs: round(firstAnswer) }
  while (page.next !== null) {
    page = yield* kernel.invoke(artifactsMedia, { thread, limit: 24, cursor: page.next })
    calls += 1
  }
  const wholeMs = performance.now() - started
  const longestStandstill = standstill()
  const times = statementTimes()
  yield* Console.log(
    JSON.stringify({
      opening,
      thread: messages,
      rowsRead: rows,
      ...firstPage,
      calls,
      wholeMs: round(wholeMs),
      statements: times.length,
      longestStatementMs: round(Math.max(0, ...times)),
      longestStandstillMs: round(longestStandstill),
      items: page.items.length,
    }),
  )
})

const run = Effect.fn('bench run')(
  function* (messages: number) {
    const layer = Layer.mergeAll(NodeServices.layer, SqlitePlatform.node({ filename: yield* temporaryDatabaseFile('bench.db') }), FetchHttpClient.layer)
    const plugins = [makeThreadsPlugin(), artifactsPlugin({ expose: false, localParticipant: human('alice').participant }), counter]
    /** Each start opens the database and its plugins again, as a restarted server does. */
    const started = <A, E, R>(use: (kernel: KernelShape) => Effect.Effect<A, E, R>) =>
      Effect.scoped(Effect.flatMap(makeKernelWithBus(plugins), use)).pipe(Effect.provide(layer))

    const thread = yield* started(kernel =>
      Effect.gen(function* () {
        const { id } = yield* kernel.invoke(threadsCreate, { title: 'long' })
        yield* fill(id, messages)
        yield* open(kernel, 'first', id, messages)
        yield* open(kernel, 'second', id, messages)

        return id
      }),
    )
    yield* started(kernel =>
      Effect.gen(function* () {
        yield* open(kernel, 'after a restart', thread, messages)
        yield* Effect.forEach([1, 2, 3, 4, 5], n => kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text: `new ${n}` }] }))
        yield* open(kernel, 'after five new messages', thread, messages)
        const sql = yield* SqlClient.SqlClient
        const plans = yield* Effect.forEach(
          [
            sql`EXPLAIN QUERY PLAN SELECT * FROM messages WHERE thread_id = ${thread} AND seq > 10 ORDER BY seq LIMIT 50`,
            sql`EXPLAIN QUERY PLAN SELECT * FROM artifact_media_reads WHERE thread = ${thread} AND reader = 'r'`,
            sql`EXPLAIN QUERY PLAN SELECT found FROM artifact_media_found WHERE read_id = 1 ORDER BY seq`,
          ],
          Effect.map(steps => steps.map(step => String(step['detail'])).join('; ')),
        )
        yield* Console.log(JSON.stringify({ plans }))
      }),
    )
  },
  withInvocation(human('alice')),
  Effect.scoped,
)

await Effect.runPromise(Effect.forEach(sizes, run, { discard: true }).pipe(Effect.withTracer(tracer)))
