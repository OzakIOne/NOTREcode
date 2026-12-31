/**
 * What Find in thread costs in one thread of 100,000 messages: every page read the way the bar did before `messages.find`,
 * then the bar's questions to `messages.find`, each until its first answer and until nothing is left to search.
 *
 *   node verification/bench/thread-search/find.ts
 *
 * The thread is made up in memory. Each question runs three times, and messages are asked again with `asRedacted: true`. One
 * JSON line per question: `ms` per run, `held` the longest stretch in which nothing else ran, `calls` and `bytes` what the
 * page receives. No assertion: numbers only.
 */
import { makeKernelWithBus } from '../../../packages/events-bus/src/testing.ts'
import { SqlitePlatform } from '../../../packages/storage/test/database.ts'
import { withInvocation } from '@notrecode/kernel/invocation'
import { human } from '../../../packages/kernel/test/invocation.ts'
import { Console, Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
import { messagesFind, messagesList } from '../../../plugins/threads/src/contracts.ts'
import { makeThreadsPlugin } from '../../../plugins/threads/src/index.ts'
import { held } from './held.ts'

const total = 100_000
let state = 42
const random = () => (state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0) / 2 ** 32
const syllables = [
  'ba',
  'con',
  'der',
  'est',
  'fi',
  'gra',
  'ho',
  'in',
  'jo',
  'ka',
  'lu',
  'mer',
  'no',
  'or',
  'pla',
  'qui',
  're',
  'sto',
  'ter',
  'un',
  'vi',
  'wo',
  'xe',
  'yl',
  'zo',
]
const common = Array.from({ length: 40_000 }, (_, i) => {
  let n = i + 7
  let word = ''
  do {
    word += syllables[n % 25]
    n = Math.floor(n / 25)
  } while (n > 0)
  return word
})
/** Zipf-like words, and one in 25 an id nobody else says, as in a coding thread. */
const word = () => (random() < 0.04 ? Math.floor(random() * 2 ** 32).toString(16) : (common[Math.floor(common.length * random() ** 5)] ?? ''))
const words = (count: number) => Array.from({ length: count }, word).join(' ')
const size = (median: number, spread: number, most: number) =>
  Math.min(most, Math.max(3, Math.floor(median * Math.exp(spread * Math.sqrt(-2 * Math.log(random() + 1e-12)) * Math.cos(2 * Math.PI * random())))))

const measure = Effect.gen(function* () {
  const kernel = yield* makeKernelWithBus([makeThreadsPlugin()])
  const sql = yield* SqlClient.SqlClient
  const say = (value: Readonly<Record<string, string | number | null | ReadonlyArray<number>>>) => Console.log(`FIND ${JSON.stringify(value)}`)
  const person = JSON.stringify({ id: 'alice', kind: 'human', installation: null })
  const agent = JSON.stringify({ id: 'agent:a', kind: 'agent', installation: null })
  yield* sql`INSERT INTO threads (id, title, project, created_by, created_at, updated_at, archived_at) VALUES ('long', 'long', 'p', ${person}, 1000, 1000, NULL)`
  const fillStart = performance.now()
  for (let from = 0; from < total; from += 2_000)
    yield* Effect.gen(function* () {
      const rows = Array.from({ length: 2_000 }, (_, i) => {
        const seq = from + i + 1
        const kind = seq % 5
        const marker = seq === 50 ? ' oldestneedle' : seq % 1_000 === 0 ? ' midneedle' : ''
        const text = kind < 2 ? words(size(40, 1.1, 4_000)) + marker : ''
        const parts =
          kind < 2
            ? [{ _tag: 'Text', text, ...(seq % 2_500 === 500 ? { redacted: text } : {}) }]
            : kind < 4
              ? [{ _tag: 'ToolCall', callId: `c${seq}`, tool: 'shell.run', input: { command: words(20) } }]
              : [{ _tag: 'ToolResult', callId: `c${seq - 1}`, output: { stdout: words(size(200, 1.2, 20_000)) }, isError: false }]
        return { id: `m${seq}`, seq, text, author: kind === 0 && seq % 50 === 0 ? person : agent, parts: JSON.stringify(parts) }
      })
      const all = JSON.stringify(rows)
      yield* sql`INSERT INTO messages (id, thread_id, seq, parts, author, on_behalf_of, correlation_id, at)
        SELECT value->>'id', 'long', value->>'seq', value->>'parts', value->>'author', NULL, value->>'id', 1000 FROM json_each(${all})`
      yield* sql`INSERT INTO thread_search_entries (id, thread_id, kind, text)
        SELECT value->>'id', 'long', 'message', value->>'text' FROM json_each(${all}) WHERE value->>'text' != ''`
    }).pipe(sql.withTransaction)
  yield* say({ step: 'filled', ms: Math.round(performance.now() - fillStart) })

  // Before `messages.find`: every page before the newest, one after the other.
  const pages = yield* held(
    Effect.gen(function* () {
      let cursor: number | undefined
      let calls = 0
      let bytes = 0
      for (;;) {
        const page = yield* kernel.invoke(messagesList, {
          thread: 'long',
          order: 'desc',
          limit: 80,
          view: 'page',
          ...(cursor === undefined ? {} : { cursor }),
        })
        calls += 1
        bytes += JSON.stringify(page).length
        if (page.next === null) return { calls, bytes }
        cursor = page.next
      }
    }).pipe(withInvocation(human('alice'))),
  )
  yield* say({ step: 'every page read', ...pages.answer, ms: Math.round(pages.ms), held: Math.round(pages.longest) })

  /** One part of the bar's question: `slices` answers at most, as the bar goes on by itself or waits for a press. */
  const ask = (input: {
    readonly query: string
    readonly kinds: typeof messagesFind.input.Type.kinds
    readonly slices: number
    readonly asRedacted?: boolean | undefined
  }) =>
    Effect.gen(function* () {
      let before: number | undefined
      let calls = 0
      let bytes = 0
      let count = 0
      let largest = 0
      for (;;) {
        const answer = yield* kernel.invoke(messagesFind, {
          thread: 'long',
          query: input.query,
          kinds: input.kinds,
          ...(before === undefined ? {} : { before }),
          ...(input.asRedacted === true ? { asRedacted: true } : {}),
        })
        const size = JSON.stringify(answer).length
        calls += 1
        bytes += size
        largest = Math.max(largest, size)
        count += answer.found.reduce((sum, hit) => sum + hit.count, 0)
        if (answer.searchedTo === null || count >= 500 || calls >= input.slices) return { calls, bytes, largest, count, searchedTo: answer.searchedTo }
        before = answer.searchedTo
      }
    }).pipe(withInvocation(human('alice')))
  const report = (step: string, input: Parameters<typeof ask>[0]) =>
    Effect.gen(function* () {
      const runs = [yield* held(ask(input)), yield* held(ask(input)), yield* held(ask(input))]
      const ms = runs.map(run => Math.round(run.ms))
      yield* say({ step, query: input.query, ...runs[0]?.answer, ms, held: Math.round(Math.max(...runs.map(run => run.longest))) })
    })
  const queries = ['oldestneedle', 'destneed', 'midneedle', 'conder', 'ba', 'é', 'never-written-x', '=>']
  for (const query of queries) {
    yield* report('messages, first answer', { query, kinds: ['user', 'agent'], slices: 1 })
    yield* report('messages, to the end', { query, kinds: ['user', 'agent'], slices: Infinity })
    yield* report('tool calls, first answer', { query, kinds: ['tools'], slices: 1 })
    yield* report('tool calls, to the end', { query, kinds: ['tools'], slices: Infinity })
  }
  for (const query of queries) {
    yield* report('messages, first answer, asRedacted', { query, kinds: ['user', 'agent'], slices: 1, asRedacted: true })
    yield* report('messages, to the end, asRedacted', { query, kinds: ['user', 'agent'], slices: Infinity, asRedacted: true })
  }
})

await Effect.runPromise(measure.pipe(Effect.scoped, Effect.provide(Layer.fresh(SqlitePlatform.node({ filename: ':memory:' })))))
