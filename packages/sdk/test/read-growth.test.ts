import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { afterAll, beforeAll, vi } from 'vitest'
import { connectLocal, type NotrecodeClient } from '../src/index.ts'
import { busiest, multiply, type ReadCost, StatementCounter, wholeTableReads } from './fixtures-read-cost.ts'
import { attempt, scoped, scratch } from './harness.ts'

/**
 * Two homes that differ only in how much history they keep. The small one is already past every page limit, so a read that
 * answers about a page, an end or a count costs the same in both, and one that rereads its history costs four times more.
 */
const small = { threads: 300, turns: 1_100 }
const large = { threads: 1_200, turns: 4_400 }
/** Halfway to the four times the history grew: noise stays far below, a read of everything far above. */
const grown = 2
const suspectTries = 4

const units = ['statements', 'rows', 'characters'] as const
type Unit = (typeof units)[number]
const answerGrows: ReadonlyArray<Unit> = ['rows', 'characters']

/**
 * Reads that are the whole history by what they answer, or are bounded by something this test does not grow, and the units
 * that may grow for it: a read allowed its rows still fails when it takes a statement for each. Keep it short.
 */
const growthAllowed = new Map<string, { readonly units: ReadonlyArray<Unit>; readonly why: string }>([
  ['threads.counts', { units: answerGrows, why: 'counts every open thread by its state: one short row each' }],
  ['threads.placementFacts', { units: answerGrows, why: 'answers a row for each thread asked about, here every open one' }],
  ['runs.statusLines', { units: answerGrows, why: "its number at work is `threads.counts`'" }],
  ['threads.atWork', { units: answerGrows, why: 'its threads are the ones `threads.counts` counts; only those at work are opened, a hundred a read' }],
  [
    'threads.search',
    { units: ['characters'], why: 'the numbers of every entry that holds the word, packed in a few rows, to rank them; the texts it opens do not grow' },
  ],
  ['agentPresets.reach', { units: answerGrows, why: 'counts the threads a preset reaches, once, when a person or an agent asks to change it' }],
  ['delegation.childCounts', { units: answerGrows, why: 'two ids for each child of the threads on a page, to leave out those the caller may not read' }],
  ['threads.facts', { units: ['characters'], why: "its number of subagents is `delegation.childCounts`'" }],
  [
    'usage.threadRoutes',
    { units: answerGrows, why: 'folds the newest 5000 calls, four short cells each, and at most 1000 turns, when a person opens the list of models' },
  ],
  ['threads.export', { units, why: 'answers the whole thread, page by page' }],
  ['threads.replay', { units, why: 'answers the whole thread as markers' }],
  ['threads.turns', { units: answerGrows, why: 'answers every turn, one light row each; a reader that holds some passes `from`' }],
  ['delegation.activity of a thread', { units: answerGrows, why: 'one short row for each child and its run; only the children at work are opened' }],
  ['delegation.unresolved of a thread', { units, why: 'the runs of each child that ever failed, twenty children a statement' }],
  ['delegation.threadSubagents', { units: answerGrows, why: 'a short row for each child, to count the finished ones, and the newest thousand messages' }],
  ['ui.threadBands', { units: answerGrows, why: "its subagents line is `delegation.threadSubagents`'" }],
  ['ui.statusItems', { units: answerGrows, why: "its number of threads is `threads.counts`'" }],
  ['ui.statusItems of a thread', { units: answerGrows, why: "its number of threads is `threads.counts`'" }],
  ['ui.contextCards', { units: answerGrows, why: "its subagents card is `delegation.threadSubagents`'" }],
  ['catchUp.installation of a thread', { units: answerGrows, why: 'a short row for each child, to find the ones at work' }],
  ['goals.brief', { units: answerGrows, why: 'the id of each child, to find the goals set for them' }],
  ['catchUp.recap', { units: answerGrows, why: "starts at the reader's last visit, here the thread's start, and reads digests up to a page budget" }],
  ['handoff.brief', { units, why: 'page by page, counts the tools and files of the whole thread, once, when a person hands it to another agent' }],
])

/** Statements that read a whole table on purpose. */
const scansAllowed: ReadonlyArray<{ readonly table: string; readonly like: RegExp; readonly why: string }> = [
  {
    table: 'threads',
    like: /^(?!.*\bmessages\b.*\bparts\b)/su,
    why: 'one short row a thread, no message body: a thousand of them cost less than a millisecond',
  },
  {
    table: 'artifacts',
    like: /^SELECT SUM\(size\) AS total FROM artifacts$/u,
    why: 'the space all stored files take, to hold them to the limit: 2 ms for 6,560 of them (2026-12-27)',
  },
  { table: 'runs', like: /^SELECT COUNT\(\*\) AS runs/u, why: 'counts the runs `runs.prune` could delete, when a person opens that page' },
  { table: 'runs', like: /WHERE r\.state = 'running'/u, why: 'searches by state where runs are running; no run of this home is' },
]

/** They read the machine, a repository or the network, never the history. */
const outside =
  /^(?:agentBrowser|backup|branchMap|browser|compute|disk|doctor|fleet|fork|fs|host|landing|models|peers|quota|terminal|toolchain|tunnel|updates?|vcs|webmcp|workspaces?)\./u

const InputSchema = Schema.Struct({
  properties: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  required: Schema.optionalKey(Schema.Array(Schema.String)),
})
const Referring = Schema.Struct({ $ref: Schema.String, $defs: Schema.Record(Schema.String, Schema.Json) })
const Contracts = Schema.Struct({
  operations: Schema.Array(Schema.Struct({ id: Schema.String, kind: Schema.String, input: Schema.Json })),
})

/** The object schema an operation's input is, past its `$ref`. */
const inputOf = (schema: Schema.Json) => {
  const referring = Schema.decodeUnknownOption(Referring)(schema)
  const target = Option.match(referring, { onNone: () => schema, onSome: each => each.$defs[each.$ref.split('/').at(-1) ?? ''] ?? schema })

  return Option.getOrElse(Schema.decodeUnknownOption(InputSchema)(target), () => ({ properties: {}, required: [] }))
}

const known = (ids: { readonly thread: string; readonly run: string; readonly message: string }) => ({
  thread: ids.thread,
  threadId: ids.thread,
  parent: ids.thread,
  parentThreadId: ids.thread,
  threads: [ids.thread],
  threadIds: [ids.thread],
  run: ids.run,
  runId: ids.run,
  runIds: [ids.run],
  message: ids.message,
  messageId: ids.message,
  query: 'build',
  participant: { id: 'local', kind: 'human', installation: null },
})

/** Each read with the thread it can be asked about, and once without when it can be asked about all. */
const callsOf = (contracts: typeof Contracts.Type, ids: Parameters<typeof known>[0]) => {
  const values = new Map<string, Schema.Json>(Object.entries(known(ids)))

  return contracts.operations
    .filter(operation => operation.kind === 'query' && !outside.test(operation.id))
    .flatMap(operation => {
      const { properties = {}, required = [] } = inputOf(operation.input)
      if (required.some(name => !values.has(name))) return []
      const pick = (names: ReadonlyArray<string>) => Object.fromEntries(names.map(name => [name, values.get(name) ?? null]))
      const about = ['thread', 'threadId'].filter(name => name in properties && !required.includes(name))

      return [
        { name: operation.id, id: operation.id, input: pick(required) },
        ...(about.length === 0 ? [] : [{ name: `${operation.id} of a thread`, id: operation.id, input: pick([...required, ...about]) }]),
      ]
    })
}

const counter = new StatementCounter()

/** Which units of a read grew with the history. */
const worseOf = (was: ReadCost, cost: ReadCost) => units.filter(unit => cost[unit] > grown * Math.max(was[unit], unit === 'characters' ? 2_000 : 20))

/**
 * The least of a few counts: work of a timer that fell into one of them is not the operation's. A read that seems to have
 * grown past `before` is asked again, up to `suspectTries` times, before anybody blames it.
 */
const costs = Effect.fnUntraced(function* (client: NotrecodeClient, calls: ReturnType<typeof callsOf>, before: ReadonlyMap<string, ReadCost>) {
  const measured = new Map<string, ReadCost>()
  const once = (call: (typeof calls)[number]) =>
    Effect.gen(function* () {
      yield* Effect.sync(() => counter.start())
      const answer = yield* Effect.option(attempt(() => client.call(call.id, call.input)))
      const cost = counter.stop()

      return Option.as(answer, cost)
    })
  // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- one operation at a time: the counter is the process's
  for (const call of calls) {
    const was = before.get(call.name)
    for (let tried = 0; tried < suspectTries; tried++) {
      const cost = Option.getOrUndefined(yield* once(call))
      if (cost === undefined) break
      const least = measured.get(call.name)
      if (least === undefined || cost.characters < least.characters) measured.set(call.name, cost)
      const known = measured.get(call.name) ?? cost
      if (tried > 0 && (was === undefined || worseOf(was, known).length === 0)) break
    }
  }

  return measured
})

const turn = [
  { text: ['The build reads the change and writes one row for it. '.repeat(20)], toolCalls: [{ name: 'memory_search', params: { query: 'build' } }] },
  { text: ['The build wrote one row. '.repeat(20)] },
]

describe('what a read costs does not grow with the history', () => {
  beforeAll(() => counter.install())
  afterAll(() => {
    counter.uninstall()
    vi.unstubAllEnvs()
  })

  it.live(
    'every query, asked on a history and on one four times as long',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        vi.stubEnv('HOME', dirs.home).stubEnv('NOTRECODE_HOME', dirs.home)
        const connect = (home: string) => connectLocal({ home, project: null, config: true, scripted: turn })
        const ids = yield* Effect.scoped(
          Effect.gen(function* () {
            const client = yield* scoped(() => connect(dirs.home))
            const thread = yield* attempt(() => client.threads.create({ title: 'The build' }))
            yield* attempt(() => client.chat(thread.id, 'Why does the build write a row?'))
            yield* attempt(() =>
              client.call('notifications.send', {
                participant: { id: 'local', kind: 'human', installation: null },
                title: 'A notice',
                body: 'One',
                thread: thread.id,
              }),
            )

            return { thread: thread.id }
          }),
        )

        const measure = Effect.fnUntraced(function* (name: string, size: typeof small, earlier: ReadonlyMap<string, ReadCost>) {
          const home = path.join(dirs.home, '..', name)
          yield* fs.copy(dirs.home, home)
          const file = path.join(home, 'data', 'notrecode.sqlite')
          const seeded = yield* Effect.sync(() => multiply({ file, thread: ids.thread, ...size }))
          const client = yield* scoped(() => connect(home))
          const contracts = yield* Effect.flatMap(
            attempt(() => client.call('operations.contracts', {})),
            Schema.decodeUnknownEffect(Contracts),
          )
          const measured = yield* costs(client, callsOf(contracts, { thread: ids.thread, run: seeded.run, message: seeded.message }), earlier)

          return { file, measured, sizes: seeded.sizes }
        })
        const before = yield* Effect.scoped(measure('small', small, new Map()))
        counter.texts.clear()
        const after = yield* measure('large', large, before.measured)

        // The history really grew, and the reads really ran: an empty measurement would pass everything.
        assert.isAbove(after.sizes['messages'] ?? 0, 5_000)
        assert.isAbove(after.measured.size, 100)

        const growing = [...after.measured].flatMap(([name, cost]) => {
          const was = before.measured.get(name)
          if (was === undefined) return []
          const allowed = growthAllowed.get(name)?.units ?? []
          const worse = worseOf(was, cost).filter(unit => !allowed.includes(unit))

          return worse.length === 0
            ? []
            : [`${name}: ${worse.map(unit => `${String(was[unit])} -> ${String(cost[unit])} ${unit}`).join(', ')}`, ...busiest(cost).map(line => `  ${line}`)]
        })
        const largeTables = new Set(Object.entries(after.sizes).flatMap(([table, rows]) => (rows > 1_000 ? [table] : [])))
        const scans = wholeTableReads({ file: after.file, texts: counter.texts, large: largeTables })
          .filter(scan => !scansAllowed.some(allowed => allowed.table === scan.table && allowed.like.test(scan.text)))
          .map(scan => `${scan.table}: ${scan.text.slice(0, 400)}`)

        assert.deepStrictEqual({ growing, scans }, { growing: [], scans: [] })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Two boots of every built-in plugin and each of about 300 reads asked twice on each home.
    { timeout: 400_000 },
  )
})
