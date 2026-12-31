import { type Migration, migrate } from '@notrecode/storage'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import type { SqlError } from 'effect/sql/SqlError'
import { CachedThreadRun, FederationStorageFailure, SignedCapability, SignedHostRecord } from './contracts.ts'
import type { Json } from './redaction.ts'
import { KeyIdentities, type KeyIdentity } from '@notrecode/runtime-contracts/key-identity'
const tables = [
  'CREATE TABLE IF NOT EXISTS identities (name TEXT PRIMARY KEY, did TEXT NOT NULL UNIQUE, seed BLOB NOT NULL)',
  'CREATE TABLE IF NOT EXISTS host_records (resource TEXT PRIMARY KEY, version INTEGER NOT NULL, signed TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS held_capabilities (resource TEXT NOT NULL, grantee TEXT NOT NULL, signed TEXT NOT NULL, PRIMARY KEY (resource, grantee))',
  'CREATE TABLE IF NOT EXISTS revocations (capability_id TEXT PRIMARY KEY, resource TEXT NOT NULL)',
]

const remoteThreadTables = [
  'CREATE TABLE federation_remote_threads (resource TEXT PRIMARY KEY, grantee TEXT NOT NULL, thread TEXT NOT NULL, fetched_at INTEGER NOT NULL)',
]

/**
 * What a feed adds to a cached thread: the run a teammate reported and the team whose feed listed it. Both stay `NULL` for
 * a row `threads.get` cached, so one cache answers both a shared thread and a feed.
 */
const remoteThreadFeedColumns = ['ALTER TABLE federation_remote_threads ADD COLUMN run TEXT', 'ALTER TABLE federation_remote_threads ADD COLUMN team TEXT']

const sharingTables = [
  'CREATE TABLE IF NOT EXISTS issued_capabilities (id TEXT PRIMARY KEY, resource TEXT NOT NULL, grantee TEXT NOT NULL, operations TEXT NOT NULL, granted_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, signed TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS share_audit (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, resource TEXT NOT NULL, participant TEXT NOT NULL, operation TEXT NOT NULL, outcome TEXT NOT NULL, detail TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS shared_runs (run_id TEXT PRIMARY KEY, resource TEXT NOT NULL, capability_id TEXT NOT NULL)',
]

/** This plugin's own tables. Threads and messages belong to `@notrecode/threads`; federation never owns thread rows. */
export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-federation',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.forEach(tables, statement => sql.unsafe(statement), { discard: true, concurrency: 1 }),
    ),
  },
  {
    id: '002-federation-sharing',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.forEach(sharingTables, statement => sql.unsafe(statement), { discard: true, concurrency: 1 }),
    ),
  },
  {
    id: '003-federation-remote-threads',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.forEach(remoteThreadTables, statement => sql.unsafe(statement), { discard: true, concurrency: 1 }),
    ),
  },
  {
    id: '004-federation-remote-thread-feed',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.forEach(remoteThreadFeedColumns, statement => sql.unsafe(statement), { discard: true, concurrency: 1 }),
    ),
  },
]

const SeedRow = Schema.Struct({ seed: Schema.Uint8Array })
const SignedRow = Schema.Struct({ signed: Schema.String })
const IdRow = Schema.Struct({ capability_id: Schema.String })
const NameRow = Schema.Struct({ name: Schema.String })
const IssuedRow = Schema.Struct({ signed: Schema.String, granted_at: Schema.Number, revoked: Schema.Number })
const AuditRow = Schema.Struct({
  at: Schema.Number,
  resource: Schema.String,
  participant: Schema.String,
  operation: Schema.String,
  outcome: Schema.Literals(['granted', 'revoked', 'allowed', 'denied']),
  detail: Schema.String,
})
const SharedRunRow = Schema.Struct({ resource: Schema.String, capability_id: Schema.String })
const RemoteThreadRow = Schema.Struct({
  resource: Schema.String,
  thread: Schema.String,
  fetched_at: Schema.Number,
  run: Schema.NullOr(Schema.String),
  team: Schema.NullOr(Schema.String),
})

export interface IssuedRecord {
  readonly signed: SignedCapability
  readonly grantedAt: number
  readonly revoked: boolean
}

export type AuditRecord = typeof AuditRow.Type

/**
 * One cached thread: a `threads.get` answer from the installation hosting `resource`, or a row a team feed listed here.
 * The grantee is the did the row was written for, so a teammate's rows never become another participant's.
 */
export interface CachedRemoteThread {
  readonly resource: string
  readonly thread: Json
  readonly fetchedAt: number
  /** The run a teammate reported for it, and nothing of its input or output; `null` for a shared thread. */
  readonly run: CachedThreadRun | null
  /** The team whose feed listed the row; `null` when it came from `threads.get` instead. */
  readonly team: string | null
}

/** One row a feed reports: the thread it shows, and the run going on there when it was listed. */
export interface FeedRowRecord {
  readonly resource: string
  readonly title: string
  readonly run: CachedThreadRun | null
}

import { rowFailure, storageFailure } from './storage-errors.ts'

const signedFailure = (error: Schema.SchemaError) =>
  new FederationStorageFailure({
    message: `a stored federation record does not decode: ${error.message}`,
    hint: 'the database was written by another version of this plugin; restart on the matching version or restore a backup',
  })

const failStorage = <A>(effect: Effect.Effect<A, SqlError>) => effect.pipe(Effect.mapError(storageFailure))

const first = <A>(rows: ReadonlyArray<A>): A | undefined => rows[0]

const decodeSeed = Effect.fn('seed decode')(function* (rows: ReadonlyArray<unknown>) {
  const row = first(rows)
  if (row === undefined) return undefined
  return (yield* Schema.decodeUnknownEffect(SeedRow)(row).pipe(Effect.mapError(rowFailure))).seed
})

const decodeSignedHostRecord = Effect.fn('signed host record decode')(function* (rows: ReadonlyArray<unknown>) {
  const row = first(rows)
  if (row === undefined) return undefined
  const signed = (yield* Schema.decodeUnknownEffect(SignedRow)(row).pipe(Effect.mapError(rowFailure))).signed
  return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(SignedHostRecord))(signed).pipe(Effect.mapError(signedFailure))
})

const decodeSignedCapability = Effect.fn('signed capability decode')(function* (rows: ReadonlyArray<unknown>) {
  const row = first(rows)
  if (row === undefined) return undefined
  return yield* decodeCapabilityRow(row)
})

// oxlint-disable-next-line antislop/no-unknown-parameters -- the decoder entry: a SQL row arrives untyped and is decoded here
const decodeCapabilityRow = Effect.fn('capability row decode')(function* (row: unknown) {
  const signed = (yield* Schema.decodeUnknownEffect(SignedRow)(row).pipe(Effect.mapError(rowFailure))).signed
  return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(SignedCapability))(signed).pipe(Effect.mapError(signedFailure))
})

const encodeHostRecord = Schema.encodeSync(Schema.fromJsonString(SignedHostRecord))
const encodeCapability = Schema.encodeSync(Schema.fromJsonString(SignedCapability))
const decodeNameRows = Schema.decodeUnknownEffect(Schema.Array(NameRow))
const decodeIdRows = Schema.decodeUnknownEffect(Schema.Array(IdRow))
const decodeResourceIds = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: Schema.String })))
const decodeAuditRows = Schema.decodeUnknownEffect(Schema.Array(AuditRow))
const decodeSharedRunRows = Schema.decodeUnknownEffect(Schema.Array(SharedRunRow))
const decodeRemoteThreadRows = Schema.decodeUnknownEffect(Schema.Array(RemoteThreadRow))

/** Federation state on one installation's own sqlite file: its keys, capability grants it holds, host records, revocations. */
export const makeFederationStore = (options: { readonly sql: SqlClient.SqlClient; readonly identities: KeyIdentities['Service'] }) => {
  const sql = options.sql
  const identities = options.identities

  return {
    /** Create a key on first use, then always restore the same one: the did is stable for the life of the database. */
    identity: (name: string) =>
      Effect.gen(function* () {
        const known = yield* decodeSeed(yield* failStorage(sql`SELECT seed FROM identities WHERE name = ${name}`))
        if (known !== undefined) return yield* identities.restore(known)
        const created = yield* identities.generate
        yield* failStorage(sql`INSERT OR IGNORE INTO identities (name, did, seed) VALUES (${name}, ${created.did}, ${created.seed})`)
        // A concurrent call may have won the insert; the stored seed is the identity everyone will use.
        const stored = yield* decodeSeed(yield* failStorage(sql`SELECT seed FROM identities WHERE name = ${name}`))
        return yield* identities.restore(stored ?? created.seed)
      }),
    /** An existing key by name; never creates one. */
    identityNamed: (name: string) =>
      Effect.gen(function* () {
        const seed = yield* decodeSeed(yield* failStorage(sql`SELECT seed FROM identities WHERE name = ${name}`))

        return seed === undefined ? undefined : yield* identities.restore(seed)
      }),
    /** The key name a did was created under here (`participant:agent:default`), if any. */
    nameByDid: (did: string) =>
      failStorage(sql`SELECT name FROM identities WHERE did = ${did}`).pipe(
        Effect.flatMap(rows => decodeNameRows(rows).pipe(Effect.mapError(rowFailure))),
        Effect.map(rows => rows[0]?.name),
      ),
    identityByDid: (did: string) =>
      Effect.gen(function* () {
        const seed = yield* decodeSeed(yield* failStorage(sql`SELECT seed FROM identities WHERE did = ${did}`))

        return seed === undefined ? undefined : yield* identities.restore(seed)
      }),
    hostRecord: (resource: string) =>
      Effect.gen(function* () {
        const rows = yield* failStorage(sql`SELECT signed FROM host_records WHERE resource = ${resource}`)
        return yield* decodeSignedHostRecord(rows)
      }),
    saveHostRecord: (signed: SignedHostRecord) =>
      failStorage(
        sql`INSERT OR REPLACE INTO host_records (resource, version, signed) VALUES (${signed.record.resource}, ${signed.record.version}, ${encodeHostRecord(signed)})`,
      ).pipe(Effect.asVoid),
    clearHostRecord: (resource: string) => failStorage(sql`DELETE FROM host_records WHERE resource = ${resource}`).pipe(Effect.asVoid),
    revoke: (options: { readonly resource: string; readonly capabilityId: string }) =>
      failStorage(sql`INSERT OR IGNORE INTO revocations (capability_id, resource) VALUES (${options.capabilityId}, ${options.resource})`).pipe(Effect.asVoid),
    isRevoked: (capabilityId: string) =>
      failStorage(sql`SELECT 1 FROM revocations WHERE capability_id = ${capabilityId}`).pipe(Effect.map(rows => rows.length > 0)),
    revokedFor: (resource: string) =>
      failStorage(sql`SELECT capability_id FROM revocations WHERE resource = ${resource}`).pipe(
        Effect.flatMap(rows => decodeIdRows(rows).pipe(Effect.mapError(rowFailure))),
        Effect.map(rows => rows.map(row => row.capability_id)),
      ),
    holdCapability: (signed: SignedCapability) =>
      failStorage(
        sql`INSERT OR REPLACE INTO held_capabilities (resource, grantee, signed) VALUES (${signed.capability.resource}, ${signed.capability.grantee}, ${encodeCapability(signed)})`,
      ).pipe(Effect.asVoid),
    heldCapability: (options: { readonly resource: string; readonly grantee: string }): Effect.Effect<SignedCapability | undefined, FederationStorageFailure> =>
      Effect.gen(function* () {
        const rows = yield* failStorage(sql`SELECT signed FROM held_capabilities WHERE resource = ${options.resource} AND grantee = ${options.grantee}`)
        return yield* decodeSignedCapability(rows)
      }),
    recordIssued: (options: { readonly signed: SignedCapability; readonly grantedAt: number }) =>
      failStorage(
        sql`INSERT OR REPLACE INTO issued_capabilities (id, resource, grantee, operations, granted_at, expires_at, signed) VALUES (${options.signed.capability.id}, ${options.signed.capability.resource}, ${options.signed.capability.grantee}, ${JSON.stringify(options.signed.capability.operations)}, ${options.grantedAt}, ${options.signed.capability.expiresAt}, ${encodeCapability(options.signed)})`,
      ).pipe(Effect.asVoid),
    /** The capability ids granted here that start with `prefix`, newest first: what a copied share id is resolved against. */
    matchingIssued: (prefix: string): Effect.Effect<ReadonlyArray<string>, FederationStorageFailure> =>
      failStorage(
        sql<{ readonly id: string }>`SELECT id FROM issued_capabilities WHERE id >= ${prefix} AND id < ${`${prefix}\uffff`}
          ORDER BY granted_at DESC, id LIMIT 10`,
      ).pipe(
        Effect.flatMap(rows => decodeResourceIds(rows).pipe(Effect.mapError(rowFailure))),
        Effect.map(rows => rows.map(row => row.id)),
      ),
    /** Grants this installation issued, newest first, with whether each was revoked. */
    issued: (filter: {
      readonly capabilityId?: string | undefined
      readonly grantee?: string | undefined
    }): Effect.Effect<ReadonlyArray<IssuedRecord>, FederationStorageFailure> =>
      Effect.gen(function* () {
        const rows = yield* failStorage(
          sql`SELECT i.signed, i.granted_at, CASE WHEN r.capability_id IS NULL THEN 0 ELSE 1 END AS revoked FROM issued_capabilities i LEFT JOIN revocations r ON r.capability_id = i.id WHERE (${filter.capabilityId ?? null} IS NULL OR i.id = ${filter.capabilityId ?? null}) AND (${filter.grantee ?? null} IS NULL OR i.grantee = ${filter.grantee ?? null}) ORDER BY i.granted_at DESC, i.id`,
        )
        return yield* Effect.forEach(rows, row =>
          Effect.gen(function* () {
            const decoded = yield* Schema.decodeUnknownEffect(IssuedRow)(row).pipe(Effect.mapError(rowFailure))
            const signed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(SignedCapability))(decoded.signed).pipe(Effect.mapError(signedFailure))

            return { signed, grantedAt: decoded.granted_at, revoked: decoded.revoked === 1 }
          }),
        )
      }),
    audit: (entry: AuditRecord) =>
      failStorage(
        sql`INSERT INTO share_audit (at, resource, participant, operation, outcome, detail) VALUES (${entry.at}, ${entry.resource}, ${entry.participant}, ${entry.operation}, ${entry.outcome}, ${entry.detail.slice(0, 500)})`,
      ).pipe(Effect.asVoid),
    auditTrail: (filter: {
      readonly resource?: string | undefined
      readonly limit: number
    }): Effect.Effect<ReadonlyArray<AuditRecord>, FederationStorageFailure> =>
      failStorage(
        sql`SELECT at, resource, participant, operation, outcome, detail FROM share_audit WHERE (${filter.resource ?? null} IS NULL OR resource = ${filter.resource ?? null}) ORDER BY seq DESC LIMIT ${filter.limit}`,
      ).pipe(Effect.flatMap(rows => decodeAuditRows(rows).pipe(Effect.mapError(rowFailure)))),
    recordSharedRun: (options: { readonly runId: string; readonly resource: string; readonly capabilityId: string }) =>
      failStorage(
        sql`INSERT OR IGNORE INTO shared_runs (run_id, resource, capability_id) VALUES (${options.runId}, ${options.resource}, ${options.capabilityId})`,
      ).pipe(Effect.asVoid),
    sharedRun: (runId: string) =>
      failStorage(sql`SELECT resource, capability_id FROM shared_runs WHERE run_id = ${runId}`).pipe(
        Effect.flatMap(rows => decodeSharedRunRows(rows).pipe(Effect.mapError(rowFailure))),
        Effect.map(rows => rows[0]),
      ),
    /** Cached remote threads for one grantee did, in resource order; a stale row stays until a refresh replaces it. */
    remoteThreads: (grantee: string): Effect.Effect<ReadonlyArray<CachedRemoteThread>, FederationStorageFailure> =>
      failStorage(sql`SELECT resource, thread, fetched_at, run, team FROM federation_remote_threads WHERE grantee = ${grantee} ORDER BY resource`).pipe(
        Effect.flatMap(rows => decodeRemoteThreadRows(rows).pipe(Effect.mapError(rowFailure))),
        Effect.flatMap(rows =>
          Effect.forEach(rows, row =>
            Effect.gen(function* () {
              const thread = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(row.thread).pipe(Effect.mapError(rowFailure))
              const run =
                row.run === null ? null : yield* Schema.decodeUnknownEffect(Schema.fromJsonString(CachedThreadRun))(row.run).pipe(Effect.mapError(rowFailure))

              return { resource: row.resource, thread, fetchedAt: row.fetched_at, run, team: row.team } satisfies CachedRemoteThread
            }),
          ),
        ),
      ),
    saveRemoteThread: (options: { readonly resource: string; readonly grantee: string; readonly thread: Json; readonly fetchedAt: number }) =>
      failStorage(
        sql`INSERT INTO federation_remote_threads (resource, grantee, thread, fetched_at) VALUES (${options.resource}, ${options.grantee}, ${JSON.stringify(options.thread)}, ${options.fetchedAt}) ON CONFLICT(resource) DO UPDATE SET grantee = excluded.grantee, thread = excluded.thread, fetched_at = excluded.fetched_at`,
      ).pipe(Effect.asVoid),
    /**
     * Replaces one team's rows whole for one grantee: a feed is the truth for the threads it lists now, so a thread it no
     * longer shows leaves the cache with it. A row that already holds a `threads.get` answer keeps it — the feed only adds
     * the run and the team — so one cache answers `threads.list` and the feed both.
     */
    recordFeedRows: (options: {
      readonly grantee: string
      readonly team: string
      readonly rows: ReadonlyArray<FeedRowRecord>
      readonly fetchedAt: number
    }): Effect.Effect<number, FederationStorageFailure> =>
      Effect.gen(function* () {
        yield* Effect.forEach(
          options.rows,
          row =>
            failStorage(
              sql`INSERT INTO federation_remote_threads (resource, grantee, thread, fetched_at, run, team) VALUES (${row.resource}, ${options.grantee}, ${JSON.stringify({ title: row.title })}, ${options.fetchedAt}, ${row.run === null ? null : JSON.stringify(row.run)}, ${options.team}) ON CONFLICT(resource) DO UPDATE SET run = excluded.run, team = excluded.team`,
            ),
          { discard: true, concurrency: 1 },
        )
        const kept = options.rows.map(row => row.resource)
        yield* failStorage(
          kept.length === 0
            ? sql`DELETE FROM federation_remote_threads WHERE grantee = ${options.grantee} AND team = ${options.team}`
            : sql`DELETE FROM federation_remote_threads WHERE grantee = ${options.grantee} AND team = ${options.team} AND NOT (${sql.in('resource', kept)})`,
        )

        return kept.length
      }),
    /** Every capability granted to a participant whose key lives here, in resource order. */
    heldCapabilities: (): Effect.Effect<ReadonlyArray<SignedCapability>, FederationStorageFailure> =>
      failStorage(sql`SELECT signed FROM held_capabilities ORDER BY resource`).pipe(Effect.flatMap(rows => Effect.forEach(rows, decodeCapabilityRow))),
  }
}

export type FederationStore = ReturnType<typeof makeFederationStore>

/** Restores the installation key, creating it on first start. Its did is the installation id and the first half of every resource id. */
export const installationIdentity = (store: FederationStore): Effect.Effect<KeyIdentity, FederationStorageFailure> => store.identity('installation')

/**
 * The installation key on this installation's own sqlite file, for plugins that sign as the installation without loading
 * federation (the relay host). Applies federation's migrations first, so the key is the same one federation uses.
 */
export const loadInstallationIdentity: Effect.Effect<KeyIdentity, FederationStorageFailure | SqlError, SqlClient.SqlClient | KeyIdentities> = Effect.gen(
  function* () {
    yield* migrate({ plugin: 'federation', migrations })
    return yield* installationIdentity(makeFederationStore({ sql: yield* SqlClient.SqlClient, identities: yield* KeyIdentities }))
  },
)
