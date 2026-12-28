import { Clock, Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import type { Migration } from '@notrecode/storage'
import type { BoardRevision } from './board.ts'
import { type UnmovedJj, WorkstreamRepo } from './repo.ts'

/**
 * The board's revision rows, kept per repository and work roots: one `jj log` of every `Work-` commit on trunk is the board's whole cost
 * and it grew with the repository's life (31 KB on a 160-commit fixture, more on the owner's checkout), while the board
 * only changes when a commit lands. A read remembers the trunk commit it was up to date at and the rows it read there;
 * the next read asks jj only for the parts that follow the call (the window's `Changelog:` commits, the work commits off
 * trunk, the revisions an ask names) and answers the rest from the cache.
 *
 * It is a rebuildable projection, never the source of truth: a cache that cannot be read or written costs the next read
 * its walk and nothing else, and a cache from another version reads as empty.
 */

/** The migration that creates the two tables, applied by the workstream plugin's own migrate call. */
export const boardCacheMigration: Migration = {
  id: '005-workstream-board-revisions',
  run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
    Effect.asVoid(
      sql`CREATE TABLE workstream_board_revisions (
        roots TEXT NOT NULL,
        commit_id TEXT NOT NULL,
        change_id TEXT NOT NULL,
        on_trunk INTEGER NOT NULL,
        at INTEGER NOT NULL,
        description TEXT NOT NULL,
        read_at INTEGER NOT NULL,
        PRIMARY KEY (roots, commit_id)
      )`.pipe(
        Effect.andThen(
          sql`CREATE TABLE workstream_board_heads (
            roots TEXT NOT NULL PRIMARY KEY,
            head TEXT NOT NULL,
            read_at INTEGER NOT NULL
          )`,
        ),
      ),
    ),
  ),
}

const revisionRow = Schema.Struct({
  commit: Schema.String,
  change: Schema.String,
  on_trunk: Schema.Number,
  at: Schema.Number,
  description: Schema.String,
})
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(revisionRow))
const decodeHead = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ head: Schema.String })))

const cacheFailure = (cause: { readonly message: string }) => new Error(`the workstream board cache: ${cause.message}`)

export interface BoardCacheStore {
  readonly rows: (input: { readonly roots: string }) => Effect.Effect<ReadonlyArray<BoardRevision>, Error>
  readonly head: (input: { readonly roots: string }) => Effect.Effect<string | undefined, Error>
  readonly remember: (input: { readonly roots: string; readonly rows: ReadonlyArray<BoardRevision> }) => Effect.Effect<void, Error>
  /** Keeps exactly these commits and this head: a row a rewrite dropped leaves, and nothing else does. */
  readonly settle: (input: { readonly roots: string; readonly head: string; readonly commits: ReadonlyArray<string> }) => Effect.Effect<void, Error>
}

export const makeBoardCacheStore = (sql: SqlClient.SqlClient): BoardCacheStore => ({
  rows: input =>
    sql`SELECT commit_id AS "commit", change_id AS "change", on_trunk, at, description
        FROM workstream_board_revisions WHERE roots = ${input.roots}`.pipe(
      Effect.flatMap(decodeRows),
      Effect.map(rows => rows.map(row => ({ commit: row.commit, change: row.change, onTrunk: row.on_trunk === 1, at: row.at, description: row.description }))),
      Effect.mapError(cacheFailure),
    ),
  head: input =>
    sql`SELECT head FROM workstream_board_heads WHERE roots = ${input.roots}`.pipe(
      Effect.flatMap(decodeHead),
      Effect.map(rows => rows[0]?.head),
      Effect.mapError(cacheFailure),
    ),
  remember: input =>
    input.rows.length === 0
      ? Effect.void
      : Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis
          yield* sql.withTransaction(
            Effect.forEach(
              input.rows,
              row =>
                // A commit never changes, so a landing writes its own rows and leaves the thousands before it alone.
                sql`INSERT OR IGNORE INTO workstream_board_revisions (roots, commit_id, change_id, on_trunk, at, description, read_at)
                    VALUES (${input.roots}, ${row.commit}, ${row.change}, ${row.onTrunk ? 1 : 0}, ${row.at}, ${row.description}, ${now})`,
              { discard: true },
            ),
          )
        }).pipe(Effect.mapError(cacheFailure)),
  settle: input =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      yield* sql.withTransaction(
        Effect.gen(function* () {
          if (input.commits.length === 0) {
            yield* sql`DELETE FROM workstream_board_revisions WHERE roots = ${input.roots}`.pipe(Effect.asVoid)
          } else {
            yield* sql`DELETE FROM workstream_board_revisions
                        WHERE roots = ${input.roots} AND NOT ${sql.in('commit_id', input.commits)}`.pipe(Effect.asVoid)
          }
          yield* sql`INSERT OR REPLACE INTO workstream_board_heads (roots, head, read_at) VALUES (${input.roots}, ${input.head}, ${now})`
        }),
      )
    }).pipe(Effect.mapError(cacheFailure)),
})

/**
 * One board read over the cache: the full read when there is no usable cache (a first read, a trunk the cache was not
 * read at, any failure at all), the cached one otherwise. "Usable" is the trunk commit the rows were read at: `trunk()`
 * is append-only, so the same head means the same trunk `Work-` commits, and only the rows that follow this call are read
 * again.
 */
export const readCachedBoardRevisions = Effect.fn('workstream board revisions read')(function* (input: {
  readonly store: BoardCacheStore
  readonly unmoved: UnmovedJj
  readonly root: string
  readonly roots: ReadonlyArray<string>
  readonly revs: ReadonlyArray<string>
  readonly since: number | null
}) {
  // The board reads every project, and most keep their plans in the same folder: without the repository in the key each
  // project emptied the other's rows, so no read was ever answered from the cache and each one wrote it whole again.
  const key = JSON.stringify([input.root, ...input.roots])
  const head = yield* Effect.option(WorkstreamRepo.boardTrunkHead({ root: input.root, unmoved: input.unmoved })).pipe(
    Effect.map(found => (found._tag === 'Some' ? found.value : undefined)),
  )
  if (head === undefined) return yield* WorkstreamRepo.boardRevisions({ root: input.root, revs: input.revs, since: input.since })
  const cachedHead = yield* Effect.option(input.store.head({ roots: key })).pipe(Effect.map(found => (found._tag === 'Some' ? found.value : undefined)))
  // The head moved (a landing) or there is nothing to answer from: the full read pays once and starts the cache.
  if (cachedHead !== head) return yield* rememberFull({ store: input.store, root: input.root, revs: input.revs, since: input.since, head, key })
  // The head is kept after its rows, so no rows at this head means a trunk without `Work-` commits: an answer, not a miss.
  const cachedRows = yield* Effect.option(input.store.rows({ roots: key }))
  if (cachedRows._tag === 'None') return yield* rememberFull({ store: input.store, root: input.root, revs: input.revs, since: input.since, head, key })
  // The answer is the same either way; the cache only decides whether jj walks the trunk's whole life or not.
  const bounded = yield* Effect.option(WorkstreamRepo.boardBounded({ root: input.root, unmoved: input.unmoved, revs: input.revs, since: input.since }))
  if (bounded._tag === 'None') return yield* rememberFull({ store: input.store, root: input.root, revs: input.revs, since: input.since, head, key })

  const merged = new Map<string, BoardRevision>(cachedRows.value.map(row => [row.commit, row]))
  for (const row of bounded.value) merged.set(row.commit, row)
  return [...merged.values()]
})

/** The full read, followed by keeping what it read: a cache that cannot be written never fails the board. */
const rememberFull = Effect.fn('workstream board cache fill')(function* (input: {
  readonly store: BoardCacheStore
  readonly root: string
  readonly revs: ReadonlyArray<string>
  readonly since: number | null
  readonly head: string
  readonly key: string
}) {
  const rows = yield* WorkstreamRepo.boardRevisions({ root: input.root, revs: input.revs, since: input.since })
  const trunkRows = rows.filter(row => row.onTrunk)
  yield* Effect.ignore(
    Effect.andThen(
      input.store.remember({ roots: input.key, rows: trunkRows }),
      input.store.settle({ roots: input.key, head: input.head, commits: trunkRows.map(row => row.commit) }),
    ),
  )

  return rows
})
