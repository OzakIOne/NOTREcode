import type { Migration } from '@notrecode/storage'
import { Clock, Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import {
  DailyCount,
  type FrictionEvent,
  ImproveStorageFailure,
  PatternKind,
  type PatternKind as PatternKindType,
  Proposal,
  type ProposalStatus,
  Retro,
  type RetroOutcome,
  type SessionPattern,
  type Signal,
  SignalKind,
} from './contracts.ts'
import { Friction, type Thresholds } from './signals.ts'

export const dayMillis = 86_400_000
export const utcDayStart = (now: number) => Math.floor(now / dayMillis) * dayMillis
const firstDay = (now: number) => utcDayStart(now) - 13 * dayMillis

export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-self-improve',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`CREATE TABLE self_improve_events (
            id TEXT PRIMARY KEY,
            key TEXT NOT NULL,
            kind TEXT NOT NULL,
            operation_id TEXT,
            thread TEXT,
            participant_kind TEXT NOT NULL,
            excerpt TEXT NOT NULL,
            duration_ms INTEGER,
            at INTEGER NOT NULL
          )`,
          sql`CREATE INDEX self_improve_events_by_key ON self_improve_events (key, at)`,
          sql`CREATE INDEX self_improve_events_by_at ON self_improve_events (at DESC)`,
          sql`CREATE TABLE self_improve_proposals (
            id TEXT PRIMARY KEY,
            key TEXT NOT NULL,
            status TEXT NOT NULL,
            body TEXT NOT NULL,
            updated_at INTEGER NOT NULL
          )`,
          sql`CREATE INDEX self_improve_proposals_by_key ON self_improve_proposals (key, updated_at DESC)`,
        ]),
      ),
    ),
  },
  {
    id: '002-session-patterns',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`CREATE TABLE self_improve_patterns (id TEXT PRIMARY KEY, key TEXT NOT NULL, kind TEXT NOT NULL, thread TEXT, run_id TEXT, detail TEXT NOT NULL, at INTEGER NOT NULL)`,
          sql`CREATE INDEX self_improve_patterns_by_key ON self_improve_patterns (key, at)`,
          sql`CREATE INDEX self_improve_patterns_by_at ON self_improve_patterns (at DESC)`,
        ]),
      ),
    ),
  },
  {
    id: '003-retros',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`CREATE TABLE self_improve_retros (id TEXT PRIMARY KEY, at INTEGER NOT NULL, outcome TEXT NOT NULL, reason TEXT, proposals INTEGER NOT NULL, model TEXT)`,
          sql`CREATE INDEX self_improve_retros_by_at ON self_improve_retros (at DESC)`,
        ]),
      ),
    ),
  },
  {
    id: '004-daily-friction',
    run: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      // Only evicted events need a separate count. The trigger moves them atomically with the existing prune.
      yield* sql`CREATE TABLE self_improve_daily (
        day INTEGER NOT NULL, operation_id TEXT, kind TEXT NOT NULL, hits INTEGER NOT NULL)`
      yield* sql`CREATE UNIQUE INDEX self_improve_daily_key ON self_improve_daily
        (day, COALESCE(operation_id, ''), operation_id IS NULL, kind)`
      yield* sql`CREATE TRIGGER self_improve_count_evicted AFTER DELETE ON self_improve_events BEGIN
        INSERT INTO self_improve_daily (day, operation_id, kind, hits)
        VALUES (OLD.at - OLD.at % 86400000, OLD.operation_id, OLD.kind, 1)
        ON CONFLICT DO UPDATE SET hits = hits + 1;
      END`
    }),
  },
]

const SignalRow = Schema.Struct({
  key: Schema.String,
  kind: SignalKind,
  operation_id: Schema.NullOr(Schema.String),
  hits: Schema.Number,
  threads: Schema.Number,
  first_at: Schema.Number,
  last_at: Schema.Number,
})

const decodeSignalRows = Schema.decodeUnknownEffect(Schema.Array(SignalRow))
const decodeDaily = Schema.decodeUnknownEffect(Schema.Array(DailyCount))
const decodePatternRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ key: Schema.String, kind: Schema.String, hits: Schema.Number, threads: Schema.Number })),
)
const decodePatternKind = Schema.decodeUnknownEffect(PatternKind)
const decodeExcerpts = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: Schema.String, excerpt: Schema.String })))
const decodeCount = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ total: Schema.Number })))
const decodeWindow = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ total: Schema.Number, oldest: Schema.NullOr(Schema.Number) })))
/** Stored proposals decode through the contract, so a hand-edited row cannot enter the domain. */
const ProposalJson = Schema.fromJsonString(Proposal)
const decodeProposalBodies = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ body: ProposalJson })))
const encodeProposal = Schema.encodeEffect(ProposalJson)
const decodeRetros = Schema.decodeUnknownEffect(Schema.Array(Retro))

const storageFailure = (error: unknown): ImproveStorageFailure =>
  error instanceof ImproveStorageFailure
    ? error
    : new ImproveStorageFailure({
        message: `self-improve storage failed: ${String(error)}`,
        hint: 'check that the database file is writable and not held by another process, then retry; recorded signals are unchanged',
      })

export interface SignalQuery {
  readonly kind?: string | undefined
  readonly since?: number | undefined
  readonly recurringOnly: boolean
  readonly limit: number
  readonly thresholds: Thresholds
}

/**
 * SQL for the self-improve plugin. Every failure is the contract's `ImproveStorageFailure`. `tablesReady` runs the
 * migrations once, on the first statement: the plugin is on by default, so a boot that records nothing never touches its
 * tables.
 */
export const makeStore = (options: { readonly sql: SqlClient.SqlClient; readonly maxEvents: number; readonly tablesReady: Effect.Effect<void, unknown> }) => {
  const sql = options.sql
  // Ranking every row costs more than an insert, so a large ledger is pruned once per hundredth of its size.
  const pruneEvery = Math.ceil(options.maxEvents / 100)
  let untilPrune = 0
  const fail = <A, E>(effect: Effect.Effect<A, E>) => Effect.mapError(Effect.andThen(options.tablesReady, effect), storageFailure)

  const filters = (query: { readonly kind?: string | undefined; readonly since?: number | undefined }) =>
    sql.and([...(query.kind === undefined ? [] : [sql`kind = ${query.kind}`]), ...(query.since === undefined ? [] : [sql`at >= ${query.since}`])])

  return {
    /**
     * Inserts one event and keeps the table near `maxEvents` (at most a hundredth over). Beyond it the signal with the
     * most events loses its oldest first: one failure repeated thousands of times must not push the rare ones out.
     */
    insertEvent: (event: FrictionEvent) =>
      fail(
        Effect.gen(function* () {
          yield* sql`INSERT INTO self_improve_events (id, key, kind, operation_id, thread, participant_kind, excerpt, duration_ms, at)
            VALUES (${event.id}, ${event.key}, ${event.kind}, ${event.operationId}, ${event.thread}, ${event.participantKind}, ${event.excerpt}, ${event.durationMs}, ${event.at})`
          if (untilPrune > 0) {
            untilPrune -= 1
            return
          }
          untilPrune = pruneEvery - 1
          yield* sql`DELETE FROM self_improve_events WHERE id IN (
            SELECT id FROM (
              SELECT id, at, ROW_NUMBER() OVER (PARTITION BY key ORDER BY at DESC, id DESC) AS place FROM self_improve_events)
            ORDER BY place ASC, at DESC, id DESC LIMIT -1 OFFSET ${options.maxEvents})`
          yield* sql`DELETE FROM self_improve_daily WHERE day < ${firstDay(event.at)}`
        }),
      ),

    putPattern: (input: { readonly event: FrictionEvent; readonly kind: PatternKindType; readonly runId: string | null }) =>
      fail(
        sql.withTransaction(
          Effect.gen(function* () {
            const event = input.event
            yield* sql`INSERT INTO self_improve_patterns (id, key, kind, thread, run_id, detail, at)
              VALUES (${event.id}, ${event.key}, ${input.kind}, ${event.thread}, ${input.runId}, ${event.excerpt}, ${event.at})`
            yield* sql`DELETE FROM self_improve_patterns WHERE id IN (
              SELECT id FROM self_improve_patterns ORDER BY at DESC, rowid DESC LIMIT -1 OFFSET ${options.maxEvents})`
          }),
        ),
      ),

    patterns: (query: { readonly kind?: PatternKindType | undefined; readonly since?: number | undefined; readonly limit: number }) =>
      fail(
        Effect.gen(function* () {
          const rows = yield* decodePatternRows(
            yield* sql`SELECT key, kind, COUNT(*) AS hits, COUNT(DISTINCT COALESCE(thread, '')) AS threads
              FROM self_improve_patterns WHERE ${filters(query)}
              GROUP BY key, kind ORDER BY hits DESC, MAX(at) DESC, key, kind LIMIT ${query.limit}`,
          )
          return yield* Effect.forEach(rows, row =>
            Effect.gen(function* () {
              const kind = yield* decodePatternKind(row.kind)
              const samples = yield* decodeExcerpts(
                yield* sql`SELECT id, detail AS excerpt FROM self_improve_patterns
                  WHERE key = ${row.key} AND ${filters({ kind, since: query.since })} ORDER BY at DESC, rowid DESC LIMIT 3`,
              )

              return {
                key: row.key,
                kind,
                hits: row.hits,
                threads: row.threads,
                samples: samples.map(sample => Friction.excerptOf(sample.excerpt)),
              } satisfies SessionPattern
            }),
          )
        }),
      ),

    daily: (query: Pick<SignalQuery, 'kind' | 'since'>) =>
      fail(
        Effect.gen(function* () {
          const today = utcDayStart(yield* Clock.currentTimeMillis)
          const start = Math.max(firstDay(today), utcDayStart(query.since ?? 0))
          const kind = query.kind === undefined ? sql`` : sql`AND kind = ${query.kind}`
          return yield* decodeDaily(yield* sql`
            SELECT day, operation_id AS "operationId", kind AS outcome, SUM(hits) AS count FROM (
              SELECT day, operation_id, kind, hits FROM self_improve_daily WHERE day BETWEEN ${start} AND ${today} ${kind}
              UNION ALL
              SELECT at - at % 86400000 AS day, operation_id, kind, 1 AS hits FROM self_improve_events
              WHERE at >= ${start} AND at < ${today + dayMillis} ${kind}
            ) GROUP BY day, operation_id, kind ORDER BY day, operation_id, kind`)
        }),
      ),

    signals: (query: SignalQuery) =>
      fail(
        Effect.gen(function* () {
          const having = query.recurringOnly
            ? sql`HAVING COUNT(DISTINCT COALESCE(thread, '')) >= ${query.thresholds.threads} OR COUNT(*) >= ${query.thresholds.hits}`
            : sql``
          const rows = yield* decodeSignalRows(
            yield* sql`SELECT key, kind, MAX(operation_id) AS operation_id, COUNT(*) AS hits,
                COUNT(DISTINCT COALESCE(thread, '')) AS threads, MIN(at) AS first_at, MAX(at) AS last_at
              FROM self_improve_events WHERE ${filters(query)}
              GROUP BY key, kind ${having}
              ORDER BY hits DESC, last_at DESC LIMIT ${query.limit}`,
          )
          const signals = yield* Effect.forEach(rows, row =>
            Effect.map(
              Effect.flatMap(
                sql`SELECT id, excerpt FROM self_improve_events WHERE key = ${row.key} AND ${filters(query)} ORDER BY at DESC LIMIT 3`,
                decodeExcerpts,
              ),
              (samples): Signal => ({
                key: row.key,
                kind: row.kind,
                operationId: row.operation_id,
                hits: row.hits,
                threads: row.threads,
                firstAt: row.first_at,
                lastAt: row.last_at,
                recurring: Friction.isRecurring(row, query.thresholds),
                samples: samples.map(sample => sample.excerpt),
                evidence: samples.map(sample => sample.id),
              }),
            ),
          )
          const [window] = yield* decodeWindow(
            yield* sql`SELECT COUNT(*) AS total, MIN(at) AS oldest FROM self_improve_events WHERE ${filters(query)}`,
          )

          return { signals, events: window?.total ?? 0, oldestEventAt: window?.oldest ?? null }
        }),
      ),

    countSince: (input: { readonly key: string; readonly at: number }) =>
      fail(
        Effect.map(
          Effect.flatMap(sql`SELECT COUNT(*) AS total FROM self_improve_events WHERE key = ${input.key} AND at > ${input.at}`, decodeCount),
          rows => rows[0]?.total ?? 0,
        ),
      ),

    proposals: (input: { readonly status: ProposalStatus | 'all'; readonly limit: number }) =>
      fail(
        Effect.map(
          Effect.flatMap(
            input.status === 'all'
              ? sql`SELECT body FROM self_improve_proposals ORDER BY updated_at DESC, id DESC LIMIT ${input.limit}`
              : sql`SELECT body FROM self_improve_proposals WHERE status = ${input.status} ORDER BY updated_at DESC, id DESC LIMIT ${input.limit}`,
            decodeProposalBodies,
          ),
          rows => rows.map(row => row.body),
        ),
      ),

    proposal: (id: string) =>
      fail(Effect.map(Effect.flatMap(sql`SELECT body FROM self_improve_proposals WHERE id = ${id}`, decodeProposalBodies), rows => rows[0]?.body)),

    /** The newest proposal for a key, whatever its status: an open one is updated, a dismissed one gates re-proposing. */
    latestForKey: (key: string) =>
      fail(
        Effect.map(
          Effect.flatMap(sql`SELECT body FROM self_improve_proposals WHERE key = ${key} ORDER BY updated_at DESC, id DESC LIMIT 1`, decodeProposalBodies),
          rows => rows[0]?.body,
        ),
      ),

    putProposal: (proposal: Proposal) =>
      fail(
        Effect.flatMap(
          encodeProposal(proposal),
          body =>
            sql`INSERT INTO self_improve_proposals (id, key, status, body, updated_at)
              VALUES (${proposal.id}, ${proposal.key}, ${proposal.status}, ${body}, ${proposal.updatedAt})
              ON CONFLICT (id) DO UPDATE SET status = excluded.status, body = excluded.body, updated_at = excluded.updated_at`,
        ),
      ),

    /** One row per fire and per skip: the loop's own ledger, kept apart from the friction it reads. */
    putRetro: (retro: Retro) =>
      fail(
        sql`INSERT INTO self_improve_retros (id, at, outcome, reason, proposals, model)
          VALUES (${retro.id}, ${retro.at}, ${retro.outcome}, ${retro.reason}, ${retro.proposals}, ${retro.model})`,
      ),

    retros: (query: { readonly limit: number }) =>
      fail(
        Effect.flatMap(
          sql`SELECT id, at, outcome, reason, proposals, model FROM self_improve_retros ORDER BY at DESC, rowid DESC LIMIT ${query.limit}`,
          decodeRetros,
        ),
      ),

    /** The newest fire, whatever its outcome: the cooldown and the `minEvents` baseline are both read from it. */
    newestRetro: (outcome: RetroOutcome | 'all') =>
      fail(
        Effect.map(
          Effect.flatMap(
            outcome === 'all'
              ? sql`SELECT id, at, outcome, reason, proposals, model FROM self_improve_retros ORDER BY at DESC, rowid DESC LIMIT 1`
              : sql`SELECT id, at, outcome, reason, proposals, model FROM self_improve_retros WHERE outcome = ${outcome} ORDER BY at DESC, rowid DESC LIMIT 1`,
            decodeRetros,
          ),
          rows => rows[0],
        ),
      ),
  }
}

export type Store = ReturnType<typeof makeStore>
