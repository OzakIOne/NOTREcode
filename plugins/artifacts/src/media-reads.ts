import type { Migration } from '@notrecode/storage'
import type { Message, Thread } from '@notrecode/threads/contracts'
import { MessagePages, type ReadPage } from '@notrecode/threads/message-pages'
import { Array, Clock, Effect, RcMap, Schema, Semaphore } from 'effect'
import { SqlClient } from 'effect/sql'
import { ArtifactStorageFailure } from './contracts.ts'
import { MediaFound, MediaIndex } from './media.ts'

/**
 * How far the media of a thread was read, and what was found up to there, kept across restarts. Messages are only ever
 * added after a thread's newest (an edit forks the thread, and a fork has its own id), so what was read once is not read
 * again. A reading is one reader's: each reads through `messages.list` as itself, with its redaction applied.
 */
export const mediaReadsMigration: Migration = {
  id: '003-artifact-media-reads',
  run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
    Effect.asVoid(
      Effect.all([
        // AUTOINCREMENT: a reading that starts over gets a new id, so a step of the one before it can never add to it.
        sql`CREATE TABLE artifact_media_reads (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          thread TEXT NOT NULL,
          reader TEXT NOT NULL,
          mark TEXT NOT NULL,
          read_to INTEGER NOT NULL,
          messages INTEGER NOT NULL,
          turn INTEGER NOT NULL,
          used_at INTEGER NOT NULL,
          UNIQUE (thread, reader)
        )`,
        sql`CREATE INDEX artifact_media_reads_by_use ON artifact_media_reads (used_at)`,
        sql`CREATE TABLE artifact_media_found (
          read_id INTEGER NOT NULL,
          seq INTEGER NOT NULL,
          found TEXT NOT NULL,
          PRIMARY KEY (read_id, seq)
        ) WITHOUT ROWID`,
      ]),
    ),
  ),
}

const stepBytes = 1_000_000

/** A reading nobody opened for this long is dropped, and starts over if someone does. Its use is noted once a day. */
const day = 86_400_000
const keptUnused = 30 * day

const ReadRow = Schema.Struct({
  id: Schema.Int,
  mark: Schema.String,
  read_to: Schema.Int,
  windows: Schema.fromJsonString(Schema.Array(Schema.Tuple([Schema.Int, Schema.Int]))),
  turn: Schema.Int,
  used_at: Schema.Int,
})
type ReadRow = typeof ReadRow.Type

const decodeReads = Schema.decodeUnknownEffect(Schema.Array(ReadRow))
const decodeIds = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: Schema.Int })))
const FoundJson = Schema.fromJsonString(MediaFound)
const decodeFound = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ found: FoundJson })))
const encodeFound = Schema.encodeEffect(FoundJson)

const storageFailure = (cause: { readonly message: string }) =>
  new ArtifactStorageFailure({
    message: `what was read of a thread's media could not be read or kept: ${cause.message}`,
    hint: 'check that the SQLite database file is writable and not locked by another process, then retry',
  })

/** One reading asked for: whose, of which thread, and where it stops when the thread goes on. */
export interface MediaReading<E, R> {
  readonly thread: Thread
  readonly reader: string
  /** What the kept rows depend on beside the messages: when it differs, the thread is read from its start. */
  readonly mark: string
  readonly page: ReadPage<Message, E, R>
  readonly before?: number | undefined
  readonly size: number
}

export const makeMediaReads = Effect.fnUntraced(function* (sql: SqlClient.SqlClient) {
  // One step at a time per thread and reader: two open views wait for the same step and go on from it, neither repeats it.
  const locks = yield* RcMap.make({ lookup: (_key: string) => Semaphore.make(1) })

  const readOf = (asked: { readonly thread: Thread; readonly reader: string }) =>
    Effect.flatMap(
      sql`SELECT id, mark, read_to, windows, turn, used_at FROM artifact_media_reads WHERE thread = ${asked.thread.id} AND reader = ${asked.reader}`,
      decodeReads,
    ).pipe(
      Effect.map(rows => rows[0]),
      Effect.mapError(storageFailure),
    )

  const dropRead = (id: number) =>
    Effect.andThen(sql`DELETE FROM artifact_media_found WHERE read_id = ${id}`, sql`DELETE FROM artifact_media_reads WHERE id = ${id}`)

  // Inclusive sequence ranges, newest first. A burst can leave a gap between the latest page and
  // an older cached window. Only a scroll to that gap reads it. Before migration all reads began at zero.
  const ranges = (row: ReadRow) => (row.windows.length ? row.windows : [[0, row.read_to] as const])
  const covering = (row: ReadRow, before: number) => ranges(row).find(([low, high]) => low < before && high >= Math.min(before - 1, row.read_to))
  const merged = (from: ReadRow | undefined, low: number, high: number) => {
    const all = [...(from ? ranges(from) : []), [low, high] as const].sort((a, b) => b[1] - a[1])
    const result: Array<[number, number]> = []
    for (const [start, end] of all) {
      const last = result.at(-1)
      if (last && last[0] <= end + 1) last[0] = Math.min(last[0], start)
      else result.push([start, end])
    }
    return result
  }

  const keep = (input: {
    readonly asked: { readonly thread: Thread; readonly reader: string; readonly mark: string }
    readonly from: ReadRow | undefined
    readonly oldest: number
    readonly high: number
    readonly messages: ReadonlyArray<Message>
  }) =>
    Effect.gen(function* () {
      const { asked, from, high, oldest, messages } = input
      const now = yield* Clock.currentTimeMillis
      const live = from?.mark === asked.mark ? from : undefined
      const readTo = Math.max(high, live?.read_to ?? 0)
      const windows = JSON.stringify(merged(live, oldest, high))
      const { found, turn } = MediaIndex.foundIn({ messages, turn: live?.turn ?? 0 })
      if (from !== undefined && live === undefined) yield* dropRead(from.id)
      const moved = yield* Effect.flatMap(
        live === undefined
          ? sql`INSERT INTO artifact_media_reads (thread, reader, mark, read_to, windows, messages, turn, used_at)
              VALUES (${asked.thread.id}, ${asked.reader}, ${asked.mark}, ${readTo}, ${windows}, ${messages.length}, ${turn}, ${now})
              ON CONFLICT (thread, reader) DO NOTHING RETURNING id`
          : sql`UPDATE artifact_media_reads SET read_to = ${readTo}, windows = ${windows}, messages = messages + ${messages.length}, turn = ${turn}, used_at = ${now}
              WHERE id = ${live.id} AND read_to = ${live.read_to} AND windows = ${JSON.stringify(live.windows)} RETURNING id`,
        decodeIds,
      )
      const id = moved[0]?.id
      if (id === undefined || !Array.isReadonlyArrayNonEmpty(found)) return
      // Only a read starting at the beginning knows absolute turn numbers.
      const follows = live !== undefined && oldest === live.read_to + 1 && covering(live, Number.MAX_SAFE_INTEGER)?.[0] === 0
      const rows = yield* Effect.forEach(found, entry =>
        Effect.map(encodeFound({ ...entry, turn: oldest === 0 ? entry.turn - (live?.turn ?? 0) : follows ? entry.turn : 0 }), json => ({
          read_id: id,
          seq: entry.seq,
          found: json,
        })),
      )
      yield* sql`INSERT OR IGNORE INTO artifact_media_found ${sql.insert(rows)}`
    }).pipe(sql.withTransaction, Effect.mapError(storageFailure))

  const readWindow = Effect.fnUntraced(function* <E, R>(asked: MediaReading<E, R>) {
    const from = yield* readOf(asked)
    const live = from?.mark === asked.mark ? from : undefined
    const page = (order: 'asc' | 'desc', after: number | undefined, size = asked.size) =>
      MessagePages.upTo(asked.page, {
        query: { thread: asked.thread.id, order, maxBytes: stepBytes },
        atMost: size,
        after,
        enough: () => true,
      })
    const before = asked.before ?? Number.MAX_SAFE_INTEGER
    // A cached read must still pass the caller's current messages.list guards. On reopening, this
    // also finds new messages without reading old rows. A burst larger than a page starts at its tip.
    if (live !== undefined && covering(live, before)) {
      const fresh = yield* page('asc', live.read_to)
      if (fresh.next === null || asked.before !== undefined) {
        const readTo = fresh.messages.at(-1)?.seq ?? live.read_to
        if (fresh.next === null && readTo > live.read_to) yield* keep({ asked, from, oldest: live.read_to + 1, high: readTo, messages: fresh.messages })
        return
      }
    }
    const previous = live ? ranges(live).find(([, high]) => high < before) : undefined
    const size = previous ? Math.min(asked.size, before - previous[1] - 1) : asked.size
    const older = yield* page('desc', asked.before, size)
    const high = live && before <= live.read_to ? before - 1 : older.messages[0]?.seq
    if (high !== undefined) yield* keep({ asked, from, oldest: older.next ?? 0, high, messages: older.messages.toReversed() })
  })

  const read = Effect.fn('artifacts media read')(function* <E, R>(asked: MediaReading<E, R>) {
    const lock = RcMap.get(locks, JSON.stringify([asked.thread.id, asked.reader]))
    return yield* Effect.scoped(
      Effect.flatMap(lock, each =>
        each.withPermit(
          Effect.gen(function* () {
            yield* readWindow(asked)
            const kept = yield* readOf(asked)
            if (kept?.mark !== asked.mark) return { found: [], next: null }
            const now = yield* Clock.currentTimeMillis
            if (now - kept.used_at > day) yield* Effect.mapError(sql`UPDATE artifact_media_reads SET used_at = ${now} WHERE id = ${kept.id}`, storageFailure)
            const oldest = covering(kept, asked.before ?? Number.MAX_SAFE_INTEGER)?.[0] ?? 0
            const rows = yield* sql`SELECT found FROM artifact_media_found WHERE read_id = ${kept.id}
          AND seq >= ${oldest} AND seq < ${asked.before ?? Number.MAX_SAFE_INTEGER} ORDER BY seq DESC LIMIT ${asked.size + 1}`.pipe(
              Effect.flatMap(decodeFound),
              Effect.mapError(storageFailure),
            )
            const found = rows.slice(0, asked.size).map(row => row.found)
            const next = rows.length > asked.size ? (found.at(-1)?.seq ?? null) : oldest || null

            return { found, next }
          }),
        ),
      ),
    )
  })

  /** Drops what was kept of these threads, for every reader: they were deleted. */
  const forget = (threads: ReadonlyArray<string>) =>
    Effect.forEach(
      threads,
      thread =>
        Effect.andThen(
          sql`DELETE FROM artifact_media_found WHERE read_id IN (SELECT id FROM artifact_media_reads WHERE thread = ${thread})`,
          sql`DELETE FROM artifact_media_reads WHERE thread = ${thread}`,
        ).pipe(sql.withTransaction),
      { discard: true },
    ).pipe(Effect.mapError(storageFailure))

  /** Drops the readings nobody opened for a month, a few at a time. */
  const dropUnused = Effect.gen(function* () {
    const before = (yield* Clock.currentTimeMillis) - keptUnused
    const unused = yield* Effect.flatMap(sql`SELECT id FROM artifact_media_reads WHERE used_at < ${before} ORDER BY used_at LIMIT 200`, decodeIds)
    yield* Effect.forEach(unused, row => dropRead(row.id).pipe(sql.withTransaction), { discard: true })
  }).pipe(Effect.mapError(storageFailure))

  return { read, forget, dropUnused }
})
