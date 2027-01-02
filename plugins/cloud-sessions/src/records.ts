import type { Migration } from '@notrecode/storage'
import { Clock, Duration, Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { CloudSession, CloudSessionRefused } from './contracts.ts'
import { type CloudSessionEvent, cloudStep } from './session-machine.ts'

export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-cloud-sessions',
    run: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* sql`CREATE TABLE cloud_sessions (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        remote TEXT,
        record TEXT NOT NULL,
        revision INTEGER NOT NULL,
        followed_until INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE (provider, remote)
      )`
      yield* sql`CREATE INDEX cloud_sessions_created ON cloud_sessions (created_at DESC, id)`
    }),
  },
  {
    id: '002-cloud-setup',
    run: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      // One Codex setup per repository and account: the environment that decides the repository and the clone it was checked from.
      yield* sql`CREATE TABLE cloud_setups (
        origin TEXT NOT NULL,
        account TEXT NOT NULL,
        environment TEXT NOT NULL,
        clone TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (origin, account)
      )`
    }),
  },
]

/** What a person set once for a Codex start: the environment id and the clone path it was checked from. */
export const CloudSetup = Schema.Struct({ environment: Schema.String, clone: Schema.String })
export type CloudSetup = typeof CloudSetup.Type
const setupRows = Schema.decodeUnknownEffect(Schema.Array(CloudSetup))

/** How long a session counts as followed after its follower last said so, and how often a follower says so. */
const lease = Duration.toMillis('60 seconds')
export const leaseRenewal = Duration.seconds(20)

const Row = Schema.Struct({ record: Schema.fromJsonString(CloudSession), revision: Schema.Int, followed_until: Schema.Int })
type Row = typeof Row.Type
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row))
const encodeRecord = Schema.encodeEffect(Schema.fromJsonString(CloudSession))

/** What a session starts from; the rest of its record is learned from the CLI. */
export type CloudSessionStart = Pick<CloudSession, 'id' | 'provider' | 'account' | 'environment' | 'origin' | 'branch' | 'commit' | 'thread' | 'run'>

/** A session a person started elsewhere: its provider's id and link, and the code it was added with. */
export type CloudSessionAdd = Pick<CloudSession, 'id' | 'provider' | 'account' | 'url' | 'origin' | 'branch' | 'commit' | 'thread' | 'run'> & {
  readonly remote: string
}

export interface CloudSessionChange extends Partial<Pick<CloudSession, 'remote' | 'url' | 'message' | 'detail' | 'usage' | 'answer'>> {
  readonly event?: CloudSessionEvent
}

/** How often one fact is written again because someone else wrote first: two processes write a session at most. */
const learnTries = 5

const lostWords = 'The process that followed this session ended before the turn did.'

const storageFailure = (cause: { readonly message: string }) =>
  new CloudSessionRefused({
    message: `The record of cloud sessions could not be read or written: ${cause.message}`,
    hint: 'Check that the database file is writable and not locked by another process, then try again.',
  })

/**
 * The stored record. Several processes share the database (the server, a `notre` command), so a start-up never decides
 * that a session was lost: a follower keeps a lease, and a session whose lease ran out reads as `unsure` or
 * `unfollowed`. Every write names the revision it read, so two callers can never both send the next message.
 */
export const makeCloudRecords = (sql: SqlClient.SqlClient) => {
  const settled = ({ record, followed_until }: Row, now: number): CloudSession => {
    const state = followed_until < now ? cloudStep(record.state, 'lost', record.provider) : null
    return state === null ? record : { ...record, state, detail: record.detail ?? lostWords }
  }

  const row = (id: string) =>
    sql`SELECT record, revision, followed_until FROM cloud_sessions WHERE id = ${id}`.pipe(
      Effect.flatMap(decodeRows),
      Effect.mapError(storageFailure),
      Effect.flatMap(rows =>
        rows[0] === undefined
          ? Effect.fail(new CloudSessionRefused({ message: `No cloud session has the id ${id}.`, hint: '`notre cloud sessions` lists them.' }))
          : Effect.succeed(rows[0]),
      ),
    )

  /** Whether the write happened: false when someone else wrote since `revision` was read. */
  const write = (record: CloudSession, revision: number, followedUntil: number) =>
    Effect.flatMap(
      encodeRecord(record),
      json =>
        sql`UPDATE cloud_sessions SET record = ${json}, remote = ${record.remote}, revision = ${revision + 1}, followed_until = ${followedUntil}
          WHERE id = ${record.id} AND revision = ${revision} RETURNING id`,
    ).pipe(
      Effect.map(rows => rows.length === 1),
      Effect.mapError(storageFailure),
    )

  const list = (limit: number) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      // whole-table-read: it walks the index of the creation time and stops at the limit.
      const rows = yield* sql`SELECT record, revision, followed_until FROM cloud_sessions ORDER BY created_at DESC, id LIMIT ${limit}`.pipe(
        Effect.flatMap(decodeRows),
        Effect.mapError(storageFailure),
      )

      return rows.map(row => settled(row, now))
    })

  /**
   * Records a session a person started, which nothing here has sent to yet: unfollowed, no message, and no lease held. A
   * session already recorded under the same provider and remote id is returned as it is.
   */
  const add = (start: CloudSessionAdd) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const record: CloudSession = {
        ...start,
        message: null,
        environment: null,
        state: 'unfollowed',
        detail: null,
        answer: null,
        usage: null,
        turn: 0,
        createdAt: now,
        updatedAt: now,
      }
      const json = yield* Effect.mapError(encodeRecord(record), storageFailure)
      const inserted = yield* sql`INSERT INTO cloud_sessions (id, provider, remote, record, revision, followed_until, created_at)
        VALUES (${record.id}, ${record.provider}, ${record.remote}, ${json}, 1, ${now}, ${now}) ON CONFLICT DO NOTHING RETURNING id`.pipe(
        Effect.mapError(storageFailure),
      )
      if (inserted.length === 1) return record

      const existing =
        yield* sql`SELECT record, revision, followed_until FROM cloud_sessions WHERE provider = ${record.provider} AND remote = ${record.remote}`.pipe(
          Effect.flatMap(decodeRows),
          Effect.mapError(storageFailure),
        )
      if (existing[0] === undefined)
        return yield* new CloudSessionRefused({
          message: `The record of ${record.remote} could not be read after it was refused as a duplicate.`,
          hint: '`notre cloud sessions` lists what is recorded.',
        })

      return settled(existing[0], now)
    })

  /** Saves the session before its CLI starts. The same id twice is one session: the second call is refused. */
  const begin = (start: CloudSessionStart) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const record: CloudSession = {
        ...start,
        remote: null,
        message: null,
        url: null,
        state: 'sending',
        detail: null,
        answer: null,
        usage: null,
        turn: 1,
        createdAt: now,
        updatedAt: now,
      }
      const json = yield* Effect.mapError(encodeRecord(record), storageFailure)
      const rows = yield* sql`INSERT INTO cloud_sessions (id, provider, remote, record, revision, followed_until, created_at)
        VALUES (${record.id}, ${record.provider}, NULL, ${json}, 1, ${now + lease}, ${now}) ON CONFLICT (id) DO NOTHING RETURNING id`.pipe(
        Effect.mapError(storageFailure),
      )
      if (rows.length === 0)
        return yield* new CloudSessionRefused({
          message: `The cloud session ${start.id} was already started.`,
          hint: '`notre cloud sessions` shows where it stands.',
        })

      return record
    })

  /** Claims the next message of a session whose last turn is proven over. Of two callers, one gets it. */
  const claimNext = (id: string) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const stored = yield* row(id)
      const current = settled(stored, now)
      const state = cloudStep(current.state, 'send', current.provider)
      const next: CloudSession = {
        ...current,
        state: state ?? current.state,
        turn: current.turn + 1,
        message: null,
        detail: null,
        answer: null,
        updatedAt: now,
      }
      if (state === null || !(yield* write(next, stored.revision, now + lease)))
        return yield* new CloudSessionRefused({
          message: `The last message of ${id} is not known to be over, so no other one is sent.`,
          hint: '`notre cloud sessions` names the next step.',
        })

      return next
    })

  /**
   * What the follower of message number `turn` learned. An event the state does not take changes no state, and a follower
   * of an older message changes nothing at all.
   */
  const learn = (id: string, turn: number, change: CloudSessionChange, triesLeft = learnTries): Effect.Effect<CloudSession, CloudSessionRefused> =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const stored = yield* row(id)
      if (stored.record.turn !== turn) return settled(stored, now)
      const { event, ...facts } = change
      const state = event === undefined ? null : cloudStep(stored.record.state, event, stored.record.provider)
      const next: CloudSession = { ...stored.record, ...facts, state: state ?? stored.record.state, updatedAt: now }

      if (yield* write(next, stored.revision, now + lease)) return next
      if (triesLeft > 1) return yield* learn(id, turn, change, triesLeft - 1)

      return yield* new CloudSessionRefused({
        message: `The record of ${id} was changed ${learnTries} times while it was written.`,
        hint: '`notre cloud sessions` shows where it stands.',
      })
    })

  /** What a person saw at the provider. Refused when it cannot be true of the state, which is then unchanged. */
  const saw = (id: string, event: 'sawRunning' | 'sawEnded' | 'sawNothing') =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const stored = yield* row(id)
      const current = settled(stored, now)
      const state = cloudStep(current.state, event, current.provider)
      const next: CloudSession = { ...current, state: state ?? current.state, detail: null, updatedAt: now }
      if (state === null || !(yield* write(next, stored.revision, stored.followed_until)))
        return yield* new CloudSessionRefused({
          message: `${id} is "${current.state}", which that answer does not settle. Nothing changed.`,
          hint: '`notre cloud sessions` names the next step.',
        })

      return next
    })

  const get = (id: string) => Effect.flatMap(Clock.currentTimeMillis, now => Effect.map(row(id), stored => settled(stored, now)))

  /** Asks the follower to stop the turn. Only a turn that began and is followed can be asked. */
  const askStop = (id: string) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const stored = yield* row(id)
      const current = settled(stored, now)
      const state = cloudStep(current.state, 'stopAsked', current.provider)
      const next: CloudSession = { ...current, state: state ?? current.state, updatedAt: now }
      if (state === null || !(yield* write(next, stored.revision, stored.followed_until)))
        return yield* new CloudSessionRefused({
          message: `${id} is "${current.state}", and only a running turn that is followed here can be asked to stop. Nothing changed.`,
          hint: '`notre cloud sessions` names the next step.',
        })

      return next
    })

  /** Whether message number `turn` was asked to stop. */
  const stopAsked = (id: string, turn: number) => Effect.map(row(id), ({ record }) => record.turn === turn && record.state === 'stop-asked')

  /** Says the follower of message number `turn` is still there. */
  const renew = (id: string, turn: number) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      yield* sql`UPDATE cloud_sessions SET followed_until = ${now + lease} WHERE id = ${id} AND json_extract(record, '$.turn') = ${turn}`
    })

  /** The setup last remembered for this repository (`host/owner/repository`) and account, or null when none was. */
  const setupFor = (origin: string, account: string) =>
    sql`SELECT environment, clone FROM cloud_setups WHERE origin = ${origin} AND account = ${account}`.pipe(
      Effect.flatMap(setupRows),
      Effect.mapError(storageFailure),
      Effect.map(rows => rows[0] ?? null),
    )

  /** Remembers the setup a confirmed start used, so the next start of this repository and account is prefilled with it. */
  const rememberSetup = (origin: string, account: string, setup: CloudSetup) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      yield* sql`INSERT INTO cloud_setups (origin, account, environment, clone, updated_at) VALUES (${origin}, ${account}, ${setup.environment}, ${setup.clone}, ${now})
        ON CONFLICT (origin, account) DO UPDATE SET environment = excluded.environment, clone = excluded.clone, updated_at = excluded.updated_at`.pipe(
        Effect.mapError(storageFailure),
        Effect.asVoid,
      )
    })

  return { list, get, add, begin, claimNext, learn, saw, askStop, stopAsked, renew, setupFor, rememberSetup }
}

export type CloudRecords = ReturnType<typeof makeCloudRecords>
