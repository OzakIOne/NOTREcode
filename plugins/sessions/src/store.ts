import { type Migration, transaction } from '@notrecode/storage'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { type SessionRole, type SessionSource, sessionSources, SessionsStorageFailure, type SessionSummary } from './contracts.ts'

export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-sessions-index',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          // One row per archived session. `path` + `fingerprint` (mtime and size) decide whether a file is read again.
          sql`CREATE TABLE sessions_index (
            key TEXT PRIMARY KEY,
            source TEXT NOT NULL,
            path TEXT NOT NULL,
            fingerprint TEXT NOT NULL,
            title TEXT NOT NULL,
            cwd TEXT,
            started_at INTEGER,
            updated_at INTEGER NOT NULL,
            messages INTEGER NOT NULL,
            indexed_at INTEGER NOT NULL
          )`,
          sql`CREATE INDEX sessions_index_path ON sessions_index (path)`,
          sql`CREATE INDEX sessions_index_source ON sessions_index (source, updated_at DESC)`,
          // The searchable text, one row per message, clipped: derived data the raw files can always rebuild.
          sql`CREATE TABLE sessions_chunks (key TEXT NOT NULL, seq INTEGER NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY (key, seq))`,
          // The user's choice per source; another tool's directory is read only once its row says enabled.
          sql`CREATE TABLE sessions_sources (source TEXT PRIMARY KEY, enabled INTEGER NOT NULL, last_indexed_at INTEGER)`,
        ]),
      ),
    ),
  },
  {
    id: '002-sessions-imports',
    // Which archived session became which thread; kept apart from the index, which a re-index rewrites.
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(sql`CREATE TABLE sessions_imports (key TEXT PRIMARY KEY, thread TEXT NOT NULL, imported_at INTEGER NOT NULL)`),
    ),
  },
  {
    id: '003-sessions-known-sources',
    // A database from an earlier version of the archive can hold a source id the current list no longer knows: decoding
    // the source list failed on the unknown value. Derived rows of a source this archive no longer knows go.
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.gen(function* () {
          const unknown = sql`SELECT key FROM sessions_index WHERE source NOT IN ('claude', 'codex', 'opencode', 'pi', 'dsh', 'notrecode')`
          yield* sql`DELETE FROM sessions_chunks WHERE key IN (${unknown})`
          // The FTS table is created on setup after migrations: a fresh database has none to delete from yet.
          const fts = yield* sql`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions_fts' LIMIT 1`
          if (fts.length > 0) yield* sql`DELETE FROM sessions_fts WHERE key IN (${unknown})`
          yield* sql`DELETE FROM sessions_index WHERE source NOT IN ('claude', 'codex', 'opencode', 'pi', 'dsh', 'notrecode')`
          yield* sql`DELETE FROM sessions_sources WHERE source NOT IN ('claude', 'codex', 'opencode', 'pi', 'dsh', 'notrecode')`
        }),
      ),
    ),
  },
  {
    id: '004-sessions-thread-position',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(sql`ALTER TABLE sessions_index ADD COLUMN last_seq INTEGER`),
    ),
  },
]

/** Longest text kept per message in the index: enough to find a session; `sessions.show` reads the whole raw file. */
const maxChunkChars = 8_000
const maxQueryWords = 24
/** Matched rows one query reads at most: bounds a pathological query, never a normal one. */
const maxMatchedRows = 2_000

const storageFailure = (cause: { readonly message: string }) =>
  new SessionsStorageFailure({
    message: `the session index failed: ${cause.message}`,
    hint: 'Check that the installation database is writable, then rebuild the index with `notre sessions index --rebuild`.',
  })

const SummaryRow = Schema.Struct({
  key: Schema.String,
  source: Schema.Literals(sessionSources),
  path: Schema.String,
  title: Schema.String,
  cwd: Schema.NullOr(Schema.String),
  started_at: Schema.NullOr(Schema.Number),
  updated_at: Schema.Number,
  messages: Schema.Number,
})
const FileRow = Schema.Struct({ key: Schema.String, path: Schema.String, fingerprint: Schema.String })
const SourceRow = Schema.Struct({ source: Schema.Literals(sessionSources), enabled: Schema.Number, last_indexed_at: Schema.NullOr(Schema.Number) })
const CountRow = Schema.Struct({ source: Schema.String, total: Schema.Number })
const ImportRow = Schema.Struct({ thread: Schema.String })
const ImportedKeyRow = Schema.Struct({ key: Schema.String })
const MatchRow = Schema.Struct({ key: Schema.String, seq: Schema.Number, text: Schema.String, rank: Schema.Number })

const StoredChunkRow = Schema.Struct({ role: Schema.String, text: Schema.String })

const decodePosition = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ last_seq: Schema.NullOr(Schema.Number), messages: Schema.Number })))
const decodeStoredChunks = Schema.decodeUnknownEffect(Schema.Array(StoredChunkRow))
const decodeSummaries = Schema.decodeUnknownEffect(Schema.Array(SummaryRow))
const decodeFiles = Schema.decodeUnknownEffect(Schema.Array(FileRow))
const decodeSources = Schema.decodeUnknownEffect(Schema.Array(SourceRow))
const decodeCounts = Schema.decodeUnknownEffect(Schema.Array(CountRow))
const decodeImportRows = Schema.decodeUnknownEffect(Schema.Array(ImportRow))
const decodeImportedKeys = Schema.decodeUnknownEffect(Schema.Array(ImportedKeyRow))
const decodeMatches = Schema.decodeUnknownEffect(Schema.Array(MatchRow))

const summaryColumns = 'key, source, path, title, cwd, started_at, updated_at, messages'

const toSummary = (row: typeof SummaryRow.Type): SessionSummary => ({
  id: row.key,
  source: row.source,
  title: row.title,
  cwd: row.cwd,
  startedAt: row.started_at,
  updatedAt: row.updated_at,
  messages: row.messages,
  path: row.source === 'notrecode' ? null : row.path,
})

const wordPattern = /[\p{L}\p{N}]+(?:[._:/-][\p{L}\p{N}]+)*/gu
export const queryWords = (query: string): ReadonlyArray<string> => [...new Set(query.toLowerCase().match(wordPattern) ?? [])].slice(0, maxQueryWords)

/** What one session indexes: its summary row and its messages. */
export interface IndexedSession {
  readonly threadRange?: { readonly after: number | null; readonly last: number | null } | undefined
  readonly key: string
  readonly source: SessionSource
  readonly path: string
  readonly fingerprint: string
  readonly title: string
  readonly cwd: string | null
  readonly startedAt: number | null
  readonly updatedAt: number
  readonly messages: ReadonlyArray<{ readonly role: SessionRole; readonly text: string }>
}

export interface Match {
  readonly key: string
  readonly seq: number
  readonly text: string
  /** BM25 (lower is better); 0 on the LIKE fallback. */
  readonly rank: number
}

/** No rows, typed: a query with nothing to look up returns one of these. */
const noSummaries: ReadonlyArray<SessionSummary> = []
const noMatches: ReadonlyArray<Match> = []

/** SQL for the archive. Every failure is the contract's `SessionsStorageFailure`. */
export const makeStore = (sql: SqlClient.SqlClient) => {
  // One message can produce zero, one or two chunks. Only its source sequence resumes messages.list.
  const threadPosition = (key: string) =>
    Effect.map(Effect.flatMap(sql`SELECT last_seq, messages FROM sessions_index WHERE key = ${key}`, decodePosition), rows => rows[0])
  const run = <A, E extends { readonly message: string }>(effect: Effect.Effect<A, E>) => Effect.mapError(effect, storageFailure)
  const atomically = <A, E extends { readonly message: string }>(effect: Effect.Effect<A, E>) =>
    transaction(effect).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.mapError(storageFailure))

  /** Created at setup when the build has FTS5; `false` means search uses LIKE over the same chunks. */
  const prepareFts = Effect.gen(function* () {
    yield* sql`CREATE VIRTUAL TABLE IF NOT EXISTS sessions_fts USING fts5(key UNINDEXED, seq UNINDEXED, text)`
    // Read first: a DELETE takes the write lock even when it removes nothing, which stalls a boot behind another writer.
    const orphaned = yield* sql`SELECT 1 FROM sessions_fts WHERE key NOT IN (SELECT key FROM sessions_index) LIMIT 1`
    if (orphaned.length > 0) yield* sql`DELETE FROM sessions_fts WHERE key NOT IN (SELECT key FROM sessions_index)`

    return true
  }).pipe(Effect.catchTag('SqlError', () => Effect.succeed(false)))

  /**
   * The full-text table indexes words, not session keys: finding the rows of any key reads the text of every session, so
   * all the keys go in one statement, never one each.
   */
  const removeKeys = (keys: ReadonlyArray<string>, fts: boolean) =>
    Effect.gen(function* () {
      if (keys.length === 0) return
      const chosen = sql`(SELECT value FROM json_each(${JSON.stringify(keys)}))`
      yield* sql`DELETE FROM sessions_chunks WHERE key IN ${chosen}`
      if (fts) yield* sql`DELETE FROM sessions_fts WHERE key IN ${chosen}`
      yield* sql`DELETE FROM sessions_index WHERE key IN ${chosen}`
    })

  /**
   * How many of a session's first messages the index already holds as they are, or undefined when what it holds is not
   * the start of this session (a file rewritten in place, a cleared conversation).
   */
  const indexedStart = (key: string, messages: ReadonlyArray<{ readonly role: SessionRole; readonly text: string }>) =>
    Effect.gen(function* () {
      const stored = yield* Effect.flatMap(sql`SELECT role, text FROM sessions_chunks WHERE key = ${key} ORDER BY seq`, decodeStoredChunks)
      const unchanged = stored.every((chunk, seq) => chunk.role === messages[seq]?.role && chunk.text === messages[seq]?.text)

      return unchanged ? stored.length : undefined
    })

  return {
    prepareFts,

    sources: run(Effect.flatMap(sql`SELECT source, enabled, last_indexed_at FROM sessions_sources`, decodeSources)),

    setEnabled: (source: SessionSource, enabled: boolean) =>
      run(sql`INSERT INTO sessions_sources (source, enabled, last_indexed_at) VALUES (${source}, ${enabled ? 1 : 0}, NULL)
        ON CONFLICT (source) DO UPDATE SET enabled = excluded.enabled`),

    markIndexed: (source: SessionSource, at: number, enabledByDefault: boolean) =>
      run(sql`INSERT INTO sessions_sources (source, enabled, last_indexed_at) VALUES (${source}, ${enabledByDefault ? 1 : 0}, ${at})
        ON CONFLICT (source) DO UPDATE SET last_indexed_at = excluded.last_indexed_at`),

    recordImport: (key: string, thread: string, at: number) =>
      run(sql`INSERT INTO sessions_imports (key, thread, imported_at) VALUES (${key}, ${thread}, ${at})
        ON CONFLICT (key) DO UPDATE SET thread = excluded.thread, imported_at = excluded.imported_at`),

    /** The thread an earlier import made for a session, so importing it again returns it instead of a second copy. */
    importOf: (key: string) =>
      run(Effect.map(Effect.flatMap(sql`SELECT thread FROM sessions_imports WHERE key = ${key}`, decodeImportRows), rows => rows[0]?.thread)),

    importedCount: run(
      Effect.map(Effect.flatMap(sql`SELECT 'all' AS source, COUNT(*) AS total FROM sessions_imports`, decodeCounts), rows => rows[0]?.total ?? 0),
    ),

    /** Every session already imported as a thread: a newest-first pick skips them without reading their files. */
    importedKeys: run(Effect.map(Effect.flatMap(sql`SELECT key FROM sessions_imports`, decodeImportedKeys), rows => rows.map(row => row.key))),

    counts: run(Effect.flatMap(sql`SELECT source, COUNT(*) AS total FROM sessions_index GROUP BY source`, decodeCounts)),

    /** Every indexed file of a source, to compare with what is on disk. */
    files: (source: SessionSource) => run(Effect.flatMap(sql`SELECT key, path, fingerprint FROM sessions_index WHERE source = ${source}`, decodeFiles)),

    threadPosition: (key: string) => run(threadPosition(key)),

    write: (session: IndexedSession, fts: boolean, at: number) =>
      atomically(
        Effect.gen(function* () {
          // The same path may have named another session before (a file rewritten in place).
          const previous = yield* Effect.flatMap(
            sql`SELECT key, path, fingerprint FROM sessions_index WHERE path = ${session.path} OR key = ${session.key}`,
            decodeFiles,
          )
          const messages = session.messages.map(message => ({
            role: message.role,
            text: message.text.length <= maxChunkChars ? message.text : message.text.slice(0, maxChunkChars),
          }))
          // A session mostly grows: its earlier messages stay as they are and only the new ones are written.
          const sameSession = previous.every(row => row.key === session.key)
          const range = session.threadRange
          const position = range ? yield* threadPosition(session.key) : undefined
          // A concurrent pass or rebuild invalidates a suffix read against an older cursor.
          if (range && (position?.last_seq ?? null) !== range.after) return
          const append = range?.after != null
          const kept = append ? position?.messages : sameSession ? yield* indexedStart(session.key, messages) : undefined
          if (kept === undefined)
            yield* removeKeys(
              previous.map(row => row.key),
              fts,
            )
          const from = kept ?? 0
          yield* sql`INSERT INTO sessions_index (key, source, path, fingerprint, title, cwd, started_at, updated_at, messages, indexed_at, last_seq)
            VALUES (${session.key}, ${session.source}, ${session.path}, ${session.fingerprint}, ${session.title}, ${session.cwd}, ${session.startedAt},
              ${session.updatedAt}, ${messages.length + (append ? from : 0)}, ${at}, ${range?.last ?? null})
            ON CONFLICT (key) DO UPDATE SET source = excluded.source, path = excluded.path, fingerprint = excluded.fingerprint, title = excluded.title,
              cwd = excluded.cwd, started_at = excluded.started_at, updated_at = excluded.updated_at, messages = excluded.messages,
              indexed_at = excluded.indexed_at, last_seq = excluded.last_seq`
          yield* Effect.forEach(
            append ? messages : messages.slice(from),
            (message, index) =>
              Effect.gen(function* () {
                yield* sql`INSERT INTO sessions_chunks (key, seq, role, text) VALUES (${session.key}, ${from + index}, ${message.role}, ${message.text})`
                if (fts) yield* sql`INSERT INTO sessions_fts (key, seq, text) VALUES (${session.key}, ${from + index}, ${message.text})`
              }),
            { discard: true },
          )
        }),
      ),

    /**
     * A thread's row the first time the archive sees it: its title is searchable before its first message, and the
     * fingerprint says no pass computed it, so the next `sessions.index` reads the conversation in rather than trusting
     * a title-only row.
     */
    setThread: (
      session: {
        readonly key: string
        readonly path: string
        readonly fingerprint: string
        readonly title: string
        readonly cwd: string | null
        readonly startedAt: number | null
        readonly updatedAt: number
      },
      at: number,
    ) =>
      run(
        Effect.asVoid(sql`INSERT INTO sessions_index (key, source, path, fingerprint, title, cwd, started_at, updated_at, messages, indexed_at)
          VALUES (${session.key}, 'notrecode', ${session.path}, ${session.fingerprint}, ${session.title}, ${session.cwd}, ${session.startedAt}, ${session.updatedAt}, 0, ${at})
          ON CONFLICT (key) DO NOTHING`),
      ),

    /** A renamed thread's title, its indexed conversation kept: what a person reads in the hit list. */
    renameThread: (input: { readonly key: string; readonly title: string; readonly fingerprint: string; readonly updatedAt: number }, at: number) =>
      run(
        Effect.asVoid(sql`UPDATE sessions_index SET title = ${input.title}, fingerprint = ${input.fingerprint}, updated_at = ${input.updatedAt}, indexed_at = ${at}
          WHERE key = ${input.key}`),
      ),

    remove: (keys: ReadonlyArray<string>, fts: boolean) => atomically(removeKeys(keys, fts)),

    /** Drops a source's rows, or everything: the next index pass reads the raw files again. */
    clear: (source: SessionSource | undefined, fts: boolean) =>
      atomically(
        Effect.gen(function* () {
          const keys = yield* Effect.flatMap(
            source === undefined
              ? sql`SELECT key, path, fingerprint FROM sessions_index`
              : sql`SELECT key, path, fingerprint FROM sessions_index WHERE source = ${source}`,
            decodeFiles,
          )
          yield* removeKeys(
            keys.map(row => row.key),
            fts,
          )
        }),
      ),

    summary: (key: string) =>
      run(
        Effect.map(
          Effect.flatMap(sql`SELECT ${sql.literal(summaryColumns)} FROM sessions_index WHERE key = ${key}`, decodeSummaries),
          rows => rows.map(toSummary)[0],
        ),
      ),

    summaries: (keys: ReadonlyArray<string>) =>
      keys.length === 0
        ? Effect.succeed(noSummaries)
        : run(
            Effect.map(Effect.flatMap(sql`SELECT ${sql.literal(summaryColumns)} FROM sessions_index WHERE ${sql.in('key', keys)}`, decodeSummaries), rows =>
              rows.map(toSummary),
            ),
          ),

    /** Indexed sessions matching any query word: their title or their messages, best first. */
    match: (input: { readonly words: ReadonlyArray<string>; readonly source: SessionSource | undefined; readonly fts: boolean }) =>
      run(
        Effect.gen(function* () {
          if (input.words.length === 0) return noMatches
          const bySource = input.source === undefined ? sql`1 = 1` : sql`i.source = ${input.source}`
          // A thread is in the archive before its first message (creation), so its title is part of the searchable text:
          // `notre sessions search "sticky scroll"` finds a thread a person created a moment ago. Rank 0 keeps a title
          // match behind a message that matched, which is what a reader expects to read first.
          const titleLikes = input.words.map(word => sql`lower(i.title) LIKE ${`%${word.replace(/[\\%_]/g, match => `\\${match}`)}%`} ESCAPE '\\'`)
          const titled = yield* sql`SELECT i.key AS key, -1 AS seq, i.title AS text, 0 AS rank
            FROM sessions_index i
            WHERE (${sql.or(titleLikes)}) AND ${bySource}
            LIMIT ${maxMatchedRows}`
          const byTitle = yield* decodeMatches(titled)
          if (input.fts) {
            const expression = input.words.map(word => `"${word.replaceAll('"', '""')}"`).join(' OR ')
            const rows = yield* sql`SELECT f.key AS key, f.seq AS seq, f.text AS text, bm25(sessions_fts) AS rank
              FROM sessions_fts f JOIN sessions_index i ON i.key = f.key
              WHERE sessions_fts MATCH ${expression} AND ${bySource}
              ORDER BY rank LIMIT ${maxMatchedRows}`
            return [...(yield* decodeMatches(rows)), ...byTitle]
          }
          const likes = input.words.map(word => sql`lower(c.text) LIKE ${`%${word.replace(/[\\%_]/g, match => `\\${match}`)}%`} ESCAPE '\\'`)
          const rows = yield* sql`SELECT c.key AS key, c.seq AS seq, c.text AS text, 0 AS rank
            FROM sessions_chunks c JOIN sessions_index i ON i.key = c.key
            WHERE (${sql.or(likes)}) AND ${bySource}
            LIMIT ${maxMatchedRows}`

          return [...(yield* decodeMatches(rows)), ...byTitle]
        }),
      ),
  }
}
