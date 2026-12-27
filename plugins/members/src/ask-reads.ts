import { contributeEach, type EachContribution, Verdict } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, Schema } from 'effect'
import { isNoAsk } from './thread-guards.ts'
import { narrowed, rest, type ThreadReadsOptions } from './thread-rows.ts'

const Linked = Schema.StructWithRest(Schema.Struct({ id: Schema.String }), rest)
const BoardRow = Schema.StructWithRest(
  Schema.Struct({
    key: Schema.String,
    id: Schema.String,
    kind: Schema.String,
    path: Schema.String,
    stage: Schema.String,
    attention: Schema.Unknown,
    threads: Schema.Array(Linked),
  }),
  rest,
)
type BoardRow = typeof BoardRow.Type
const Group = Schema.StructWithRest(Schema.Struct({ rows: Schema.Array(BoardRow) }), rest)
const Board = Schema.StructWithRest(Schema.Struct({ rows: Schema.Array(BoardRow), groups: Schema.Array(Group), threads: Schema.Array(Linked) }), rest)
const BoardInput = Schema.StructWithRest(Schema.Struct({ limit: Schema.optionalKey(Schema.Number), threadId: Schema.optionalKey(Schema.String) }), rest)
const Placed = Schema.Struct({ path: Schema.String, threads: Schema.Array(Schema.String) })
type Placed = typeof Placed.Type
const Listed = Schema.Struct({
  rows: Schema.Array(Schema.Struct({ id: Schema.String, path: Schema.String, threads: Schema.Array(Schema.Struct({ id: Schema.String })) })),
})
const InRoot = Schema.StructWithRest(Schema.Struct({ root: Schema.optionalKey(Schema.String) }), rest)
const Named = Schema.Struct({ id: Schema.String, root: Schema.optionalKey(Schema.String) })
const Nodes = Schema.StructWithRest(
  Schema.Struct({ nodes: Schema.Array(Schema.StructWithRest(Schema.Struct({ id: Schema.String, path: Schema.String }), rest)) }),
  rest,
)
const Recap = Schema.StructWithRest(
  Schema.Struct({ items: Schema.Array(Schema.StructWithRest(Schema.Struct({ id: Schema.String, kind: Schema.String, state: Schema.String }), rest)) }),
  rest,
)
const Stale = Schema.StructWithRest(
  Schema.Struct({
    flags: Schema.Array(Linked),
    agentLines: Schema.Array(Linked),
    nudges: Schema.Array(Linked),
    expired: Schema.Array(Linked),
    medianCloseMs: Schema.NullOr(Schema.Number),
  }),
  rest,
)
const History = Schema.StructWithRest(
  Schema.Struct({
    entries: Schema.Array(Schema.StructWithRest(Schema.Struct({ item: Schema.String, source: Schema.String }), rest)),
    total: Schema.Number,
    more: Schema.Number,
  }),
  rest,
)
/** The most entries `workstream.history` gives in one answer, and how many when nothing asks for more. */
const historyLimit = { most: 500, usual: 15, whole: 500 }
const HistoryInput = Schema.StructWithRest(
  Schema.Struct({ root: Schema.optionalKey(Schema.String), limit: Schema.optionalKey(Schema.Number), all: Schema.optionalKey(Schema.Boolean) }),
  rest,
)

/** An ask captured from a thread is kept outside the project's files, so its path is absolute; one in a plan is a line of the project. */
const isCaptured = ({ path }: Pick<Placed, 'path'>) => path.startsWith('/')

/** The numbers of a board, over the rows it shows. */
const countsOf = (rows: ReadonlyArray<BoardRow>) => {
  const at = (stage: string) => rows.filter(row => row.stage === stage).length
  return {
    queued: at('queued'),
    inProgress: at('in-progress'),
    built: at('built'),
    landed: at('landed'),
    closed: at('closed'),
    needsYou: rows.filter(row => row.attention !== null).length,
  }
}

/**
 * A captured ask is a person's message in full, so reading it follows the right to read every thread it is linked to, on
 * each read that shows its words; the numbers beside them count the rows shown. One linked to no thread, or to a deleted
 * one, is its owner's. An ask written in a plan is a line of the project's files and stays as it is. Operations are
 * selected by id: members does not depend on the workstream plugin.
 */
export const makeAskReads = (options: ThreadReadsOptions): ReadonlyArray<EachContribution> => {
  const lookedUp = <A>(operation: string, input: Schema.Json, answer: Schema.Codec<A, unknown>) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel

      return yield* kernel.invokeEncoded(operation, input).pipe(options.asLookup, Effect.flatMap(Schema.decodeUnknownEffect(answer)))
    })
  const readableAmong = (asks: ReadonlyArray<Placed>) =>
    Effect.map(options.readableIds([...new Set(asks.flatMap(({ threads }) => threads))]), known => ({
      known,
      shows: (ask: Placed) => !isCaptured(ask) || (ask.threads.length > 0 && ask.threads.every(thread => known.has(thread))),
    }))

  /** Whether the caller reads each of these lines, by id, and `whole`: whether they read every line there is (`all` asks for it without ids). */
  const placesOf = (ids: ReadonlyArray<string>, root: string | undefined, { all: every = false } = {}) =>
    Effect.gen(function* () {
      const wanted = new Set(ids)
      if (wanted.size === 0 && !every) return { shown: new Map<string, boolean>(), whole: true }
      const board = yield* lookedUp('workstream.board', { changelog: false, ...(root === undefined ? {} : { roots: [root] }) }, Listed)
      const rows = board.rows.map(row => ({ id: row.id, path: row.path, threads: row.threads.map(thread => thread.id) }))
      const placed = new Set(rows.map(row => row.id))
      // A duplicate has no row on the board, and an answer about another project's file is read there.
      const others = yield* Effect.forEach(
        [...wanted].filter(id => !placed.has(id)),
        id =>
          lookedUp('workstream.asks.get', { id, ...(root === undefined ? {} : { root }) }, Placed).pipe(
            Effect.map(ask => [{ ...ask, id }]),
            Effect.orElseSucceed(() => []),
          ),
        { concurrency: 4 },
      )
      const all = [...rows, ...others.flat()]
      const { shows } = yield* readableAmong(all)

      return { shown: new Map(all.map(ask => [ask.id, shows(ask)])), whole: all.every(shows) }
    })

  const board = (operation: string) =>
    narrowed(
      options,
      operation,
      BoardInput,
      Board,
      (answer, { limit, threadId }) =>
        Effect.gen(function* () {
          // The work of a thread the caller does not read is answered like that of one that works on nothing.
          if (threadId !== undefined && !(yield* options.readableIds([threadId])).has(threadId))
            return { ...answer, projects: [], threads: [], rows: [], groups: [], changelog: [], counts: countsOf([]) }
          const placed = (row: BoardRow) => ({ path: row.path, threads: row.threads.map(thread => thread.id) })
          const linked = answer.threads.map(thread => ({ path: '', threads: [thread.id] }))
          const { known, shows } = yield* readableAmong([...answer.rows.map(placed), ...linked])
          const rows = answer.rows
            .filter(row => row.kind !== 'ask' || shows(placed(row)))
            .slice(0, limit)
            .map(row => ({ ...row, threads: row.threads.filter(thread => known.has(thread.id)) }))
          const kept = new Map(rows.map(row => [row.key, row]))
          const groups = answer.groups.map(group => ({ ...group, rows: group.rows.flatMap(row => kept.get(row.key) ?? []) }))

          return {
            ...answer,
            rows,
            groups: groups.filter(group => group.rows.length > 0),
            threads: answer.threads.filter(thread => known.has(thread.id)),
            counts: countsOf(rows),
          }
        }),
      // The limit counts the rows shown, so it is taken after the others are left out.
      ({ limit: _limit, ...asked }) => asked,
    )

  const threadWork = (operation: string) =>
    narrowed(options, operation, InRoot, Nodes, (answer, { root }) =>
      Effect.map(
        placesOf(
          answer.nodes.filter(isCaptured).map(node => node.id),
          root,
        ),
        ({ shown }) => ({ ...answer, nodes: answer.nodes.filter(node => !isCaptured(node) || shown.get(node.id) === true) }),
      ),
    )

  return [
    ...['workstream.board', 'workstream.asks.list'].map(board),
    ...['workstream.thread', 'workstream.link', 'workstream.start', 'workstream.unlink'].map(threadWork),
    contributeEach({
      select: operation => operation.id === 'workstream.asks.get',
      build: () => ({
        phase: 'admit',
        name: 'admit-workstream.asks.get',
        guard: input =>
          Effect.gen(function* () {
            if (yield* options.readsAll(yield* CurrentInvocation)) return Verdict.allow
            const { id, root } = yield* Schema.decodeUnknownEffect(Named)(input)
            const found = yield* lookedUp('workstream.asks.get', { id, ...(root === undefined ? {} : { root }) }, Placed)
            const { shows } = yield* readableAmong([found])

            return shows(found) ? Verdict.allow : undefined
          }).pipe(
            // An id no file holds goes on to the operation, which says so itself.
            Effect.catch(error => Effect.succeed(isNoAsk(error) ? Verdict.allow : undefined)),
            Effect.map(verdict => verdict ?? Verdict.deny('there is no such ask you may read; `notre workstream asks list` shows the ones you do')),
          ),
      }),
    }),
    narrowed(options, 'workstream.recap', InRoot, Recap, (answer, { root }) => {
      // Captured asks read the same at both ends of a window, so one that was removed stood in a plan.
      const asks = answer.items.filter(({ kind, state }) => kind === 'ask' && state !== 'removed')

      return Effect.map(
        placesOf(
          asks.map(({ id }) => id),
          root,
        ),
        ({ shown }) => ({ ...answer, items: answer.items.filter(item => !asks.includes(item) || shown.get(item.id) === true) }),
      )
    }),
    narrowed(options, 'workstream.asks.stale', InRoot, Stale, (answer, { root }) =>
      Effect.gen(function* () {
        const { shown, whole } = yield* placesOf(
          [...answer.flags, ...answer.expired].map(({ id }) => id),
          root,
          { all: true },
        )
        const read = (rows: typeof answer.flags) => rows.filter(({ id }) => shown.get(id) === true)

        return {
          ...answer,
          flags: read(answer.flags),
          agentLines: read(answer.agentLines),
          nudges: read(answer.nudges),
          expired: read(answer.expired),
          // The median is over every ask, so it is said only to who reads them all.
          medianCloseMs: whole ? answer.medianCloseMs : null,
        }
      }),
    ),
    narrowed(
      options,
      'workstream.history',
      HistoryInput,
      History,
      (answer, { root, limit, all }) =>
        Effect.gen(function* () {
          // What a commit shows is in the project's files; what an operation recorded may be the words of a captured ask.
          const recorded = answer.entries.filter(entry => entry.source === 'operation')
          const { shown } = yield* placesOf(
            recorded.map(entry => entry.item),
            root,
          )
          const kept = answer.entries.filter(entry => entry.source !== 'operation' || shown.get(entry.item) === true)
          const entries = kept.slice(0, limit ?? (all === true ? historyLimit.whole : historyLimit.usual))

          return { ...answer, entries, total: kept.length, more: kept.length - entries.length }
        }),
      asked => ({ ...asked, limit: historyLimit.most }),
    ),
  ]
}
