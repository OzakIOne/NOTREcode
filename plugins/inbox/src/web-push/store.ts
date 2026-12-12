import type { Migration } from '@maocode/storage'
import { transaction } from '@maocode/storage'
import { Clock, Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { PushStorageFailure } from './contracts.ts'

export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-push-subscriptions',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          // A subscription is its endpoint: re-subscribing on the same device (or another participant claiming it)
          // updates the row instead of piling up duplicates.
          sql`CREATE TABLE push_subscriptions (
            id TEXT PRIMARY KEY,
            participant TEXT NOT NULL,
            endpoint TEXT NOT NULL UNIQUE,
            p256dh TEXT NOT NULL,
            auth TEXT NOT NULL,
            label TEXT,
            created_at INTEGER NOT NULL,
            last_delivered_at INTEGER,
            failures INTEGER NOT NULL DEFAULT 0
          )`,
          // Sending reads every subscription of one participant, and failures count per row.
          sql`CREATE INDEX push_subscriptions_by_participant ON push_subscriptions (participant, created_at DESC)`,
        ]),
      ),
    ),
  },
]

/** One stored subscription. The endpoint and keys are capability material: they never leave the server. */
export interface PushSubscription {
  readonly id: string
  readonly participant: string
  readonly endpoint: string
  readonly p256dh: string
  readonly auth: string
  readonly label: string | null
  readonly createdAt: number
  readonly lastDeliveredAt: number | null
  readonly failures: number
}

const Row = Schema.Struct({
  id: Schema.String,
  participant: Schema.String,
  endpoint: Schema.String,
  p256dh: Schema.String,
  auth: Schema.String,
  label: Schema.NullOr(Schema.String),
  created_at: Schema.Number,
  last_delivered_at: Schema.NullOr(Schema.Number),
  failures: Schema.Number,
})
type Row = typeof Row.Type

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row))
const decodeId = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: Schema.String })))

const columns = 'id, participant, endpoint, p256dh, auth, label, created_at, last_delivered_at, failures'

const toSubscription = (row: Row): PushSubscription => ({
  id: row.id,
  participant: row.participant,
  endpoint: row.endpoint,
  p256dh: row.p256dh,
  auth: row.auth,
  label: row.label,
  createdAt: row.created_at,
  lastDeliveredAt: row.last_delivered_at,
  failures: row.failures,
})

const storageFailure = (error: unknown): PushStorageFailure =>
  error instanceof PushStorageFailure
    ? error
    : new PushStorageFailure({
        message: `push subscription storage failed: ${String(error)}`,
        hint: 'Check that the SQLite database under NOTRECODE_HOME is writable and not held by another process, then retry.',
      })

export interface NewSubscription {
  readonly participant: string
  readonly endpoint: string
  readonly p256dh: string
  readonly auth: string
  readonly label: string | null
}

/** SQL for the web-push plugin. Keys and endpoints stay in the database; only the plugin's view leaves it. */
export const makePushStore = (options: { readonly sql: SqlClient.SqlClient }) => {
  const sql = options.sql

  const atomically = <A, E>(effect: Effect.Effect<A, E>) =>
    transaction(effect).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.mapError(storageFailure))

  return {
    list: (participant: string) =>
      Effect.mapError(
        Effect.flatMap(sql`SELECT ${sql.literal(columns)} FROM push_subscriptions WHERE participant = ${participant} ORDER BY created_at DESC`, rows =>
          Effect.map(decodeRows(rows), decoded => decoded.map(toSubscription)),
        ),
        storageFailure,
      ),

    /** Stores a subscription, upserting by endpoint: a re-subscribe updates the rows and moves it to the caller. */
    upsert: (input: NewSubscription) =>
      atomically(
        Effect.gen(function* () {
          const at = yield* Clock.currentTimeMillis
          const rows = yield* sql`INSERT INTO push_subscriptions (id, participant, endpoint, p256dh, auth, label, created_at, last_delivered_at, failures)
            VALUES (${crypto.randomUUID()}, ${input.participant}, ${input.endpoint}, ${input.p256dh}, ${input.auth}, ${input.label}, ${at}, NULL, 0)
            ON CONFLICT (endpoint) DO UPDATE SET participant = excluded.participant, p256dh = excluded.p256dh, auth = excluded.auth,
              label = excluded.label, created_at = excluded.created_at, last_delivered_at = NULL, failures = 0
            RETURNING ${sql.literal(columns)}`
          const decoded = yield* decodeRows(rows)
          const stored = decoded.map(toSubscription)[0]
          if (stored === undefined) return yield* new PushStorageFailure({ message: 'the subscription was not stored', hint: 'Retry push.subscribe.' })
          return stored
        }),
      ),

    /** Removes one of the participant's own subscriptions; `false` when the id is not theirs (or already gone). */
    remove: (input: { readonly id: string; readonly participant: string }) =>
      Effect.map(
        atomically(
          Effect.flatMap(sql`DELETE FROM push_subscriptions WHERE id = ${input.id} AND participant = ${input.participant} RETURNING id`, rows =>
            decodeId(rows),
          ),
        ),
        found => found.length > 0,
      ),

    /** Removes a subscription the push service reported gone (404/410); no participant scope, the endpoint said so. */
    removeById: (id: string) => Effect.asVoid(atomically(sql`DELETE FROM push_subscriptions WHERE id = ${id} RETURNING id`)),

    /** 2xx: the push service took it, so the row's failure streak ends. */
    delivered: (id: string) =>
      Effect.asVoid(
        atomically(Effect.flatMap(Clock.currentTimeMillis, at => sql`UPDATE push_subscriptions SET last_delivered_at = ${at}, failures = 0 WHERE id = ${id}`)),
      ),

    /** Another status: count it, so `push.list` shows a subscription that keeps failing before it is deleted. */
    failed: (id: string) => Effect.asVoid(atomically(sql`UPDATE push_subscriptions SET failures = failures + 1 WHERE id = ${id}`)),
  }
}
