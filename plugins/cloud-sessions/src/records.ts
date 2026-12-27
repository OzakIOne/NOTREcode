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
]

/** How long a session counts as followed after its follower last said so, and how often a follower says so. */
const lease = Duration.toMillis('60 seconds')
export const leaseRenewal = Duration.seconds(20)

const Row = Schema.Struct({ record: Schema.fromJsonString(CloudSession), revision: Schema.Int, followed_until: Schema.Int })
type Row = typeof Row.Type
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row))
const encodeRecord = Schema.encodeEffect(Schema.fromJsonString(CloudSession))

/** What a session starts from; the rest of its record is learned from the CLI. */
export type CloudSessionStart = Pick<CloudSession, 'id' | 'provider' | 'account' | 'environment' | 'origin' | 'branch' | 'commit' | 'thread' | 'run'>

export interface CloudSessionChange extends Partial<Pick<CloudSession, 'remote' | 'message' | 'detail' | 'usage'>> {
  readonly event?: CloudSessionEvent
}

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
    const state = followed_until < now ? cloudStep(record.state, 'lost') : null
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
      const state = cloudStep(current.state, 'send')
      const next: CloudSession = { ...current, state: state ?? current.state, turn: current.turn + 1, message: null, detail: null, updatedAt: now }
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
  const learn = (id: string, turn: number, change: CloudSessionChange): Effect.Effect<CloudSession, CloudSessionRefused> =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const stored = yield* row(id)
      if (stored.record.turn !== turn) return settled(stored, now)
      const { event, ...facts } = change
      const state = event === undefined ? null : cloudStep(stored.record.state, event)
      const next: CloudSession = { ...stored.record, ...facts, state: state ?? stored.record.state, updatedAt: now }

      return (yield* write(next, stored.revision, now + lease)) ? next : yield* learn(id, turn, change)
    })

  /** What a person saw at the provider. Refused when it cannot be true of the state, which is then unchanged. */
  const saw = (id: string, event: 'sawRunning' | 'sawEnded' | 'sawNothing') =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const stored = yield* row(id)
      const current = settled(stored, now)
      const state = cloudStep(current.state, event)
      const next: CloudSession = { ...current, state: state ?? current.state, detail: null, updatedAt: now }
      if (state === null || !(yield* write(next, stored.revision, stored.followed_until)))
        return yield* new CloudSessionRefused({
          message: `${id} is "${current.state}", which that answer does not settle. Nothing changed.`,
          hint: '`notre cloud sessions` names the next step.',
        })

      return next
    })

  /** Says the follower of message number `turn` is still there. */
  const renew = (id: string, turn: number) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      yield* sql`UPDATE cloud_sessions SET followed_until = ${now + lease} WHERE id = ${id} AND json_extract(record, '$.turn') = ${turn}`
    })

  return { list, begin, claimNext, learn, saw, renew }
}

export type CloudRecords = ReturnType<typeof makeCloudRecords>
