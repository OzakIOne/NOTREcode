import { type Migration, migrate, transaction } from '@maocode/storage'
import { Clock, Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { MembersFailure, ShareRequestKind, requestMinutes, type ShareRequest, type ThreadGrant } from './contracts.ts'
import type { Snapshot, ThreadSetting } from './policy.ts'
import type { MembersStore } from './store.ts'

/**
 * The time-boxed side of sharing: when a share stops standing, and the requests that ask a thread's managers for one.
 * A deadline lives beside the grant it belongs to, so `threads.share { until }` needs nothing else; sharing again
 * without a deadline forgets it. The tables are created on first use, like the rest of membership.
 */

/** The longest a share may stand: an ask is a loan, not a standing level (`steerable` stays the standing one). */
const maxShareUntilMs = 7 * 24 * 60 * 60 * 1_000

const migrations: ReadonlyArray<Migration> = [
  {
    id: '003-members-share-until',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.all(
        [
          sql`CREATE TABLE members_share_until (thread TEXT NOT NULL, participant TEXT NOT NULL, until INTEGER NOT NULL,
            PRIMARY KEY (thread, participant)) WITHOUT ROWID`,
          sql`CREATE TABLE members_share_requests (id TEXT PRIMARY KEY, thread TEXT NOT NULL, kind TEXT NOT NULL, minutes INTEGER NOT NULL, note TEXT,
            created_by TEXT NOT NULL, created_at INTEGER NOT NULL, status TEXT NOT NULL, decided_by TEXT, decided_at INTEGER, until INTEGER)`,
        ],
        { discard: true },
      ),
    ),
  },
]

const DeadlineRow = Schema.Struct({ thread: Schema.String, participant: Schema.String, until: Schema.Number })
/** One share's deadline: the thread and the participant it is granted to, and when it stops standing. */
type Deadline = typeof DeadlineRow.Type

const RequestRow = Schema.Struct({
  id: Schema.String,
  thread: Schema.String,
  kind: ShareRequestKind,
  minutes: Schema.Number,
  note: Schema.NullOr(Schema.String),
  created_by: Schema.String,
  created_at: Schema.Number,
  status: Schema.Literals(['pending', 'allowed', 'denied']),
  decided_by: Schema.NullOr(Schema.String),
  decided_at: Schema.NullOr(Schema.Number),
  until: Schema.NullOr(Schema.Number),
})

const requestColumns = 'id, thread, kind, minutes, note, created_by, created_at, status, decided_by, decided_at, until'

const rowsOf = <S extends Schema.Decoder<unknown>>(schema: S) => Schema.decodeUnknownEffect(Schema.Array(schema))

const toRequest = (row: typeof RequestRow.Type): ShareRequest => ({
  id: row.id,
  thread: row.thread,
  kind: row.kind,
  minutes: row.minutes,
  note: row.note,
  createdBy: row.created_by,
  createdAt: row.created_at,
  status: row.status,
  decidedBy: row.decided_by,
  decidedAt: row.decided_at,
  until: row.until,
})

const failed = (what: string) => (cause: unknown) =>
  new MembersFailure({
    reason: 'storage',
    message: `membership could not ${what}: ${cause instanceof Error ? cause.message : String(cause)}`,
    hint: 'Check that the SQLite database under NOTRECODE_HOME is writable and not locked by another process, then retry; nothing was changed.',
  })

const keyOf = (thread: string, participant: string) => `${thread}\u0000${participant}`

/** The deadline arithmetic of a time-boxed share, shared by the plugin that stores it and the rule that enforces it. */
export class ShareUntil {
  /** The longest a share may stand: an ask is a loan, not a standing level (`steerable` stays the standing one). */
  static readonly max = maxShareUntilMs

  /** The minutes one request asks for, or that a decision grants: never more than a week. */
  static readonly minutes = (minutes: number | undefined): number => Math.min(minutes ?? requestMinutes.default, requestMinutes.max)

  /** When a share of `minutes`, counted from `now`, stops standing. */
  static readonly deadline = (options: { readonly now: number; readonly minutes: number }): number => options.now + options.minutes * 60_000

  /** Whether a caller may set that deadline: ahead of now, and no further ahead than a week. `undefined` when it may. */
  static readonly problem = (options: { readonly until: number; readonly now: number }): string | undefined => {
    if (options.until <= options.now) return 'a share’s deadline has to be later than now'
    if (options.until - options.now > maxShareUntilMs) return 'a share’s deadline has to be within seven days'
    return undefined
  }

  /**
   * How long the capability carrying a share lasts: until its deadline, and a standing share's own span when it has none.
   */
  static readonly capabilityTtl = (options: { readonly until: number | undefined; readonly now: number; readonly standing: number }): number =>
    options.until === undefined ? options.standing : Math.max(1_000, options.until - options.now)
}

export interface ShareUntilOptions {
  readonly sql: SqlClient.SqlClient
  /** The grants table the deadlines belong to: an expired share takes its grant away with it. */
  readonly store: MembersStore
}

/**
 * The deadlines of time-boxed shares and the requests that create them, over one SQLite client. `prune` is what an
 * access decision reads its snapshot through: a share past its deadline is dropped and deleted before anyone decides on
 * it, so an expired share grants nothing, with or without the background sweep that announces it.
 */
export const makeShareUntil = (options: ShareUntilOptions) =>
  Effect.gen(function* () {
    const sql = options.sql
    const ready = yield* Effect.cached(
      migrate({ plugin: 'members', migrations }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.mapError(failed('migrate'))),
    )
    const run = <A, E>(what: string, effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
      Effect.flatMap(ready, () => effect.pipe(transaction, Effect.provideService(SqlClient.SqlClient, sql), Effect.mapError(failed(what))))
    // Every guarded call reads the deadlines, so a read takes no write lock and never waits behind another process's
    // writer: no transaction (a writable SQLite client begins IMMEDIATE), and no migration before the first write
    // created the tables, since there is nothing to find until then.
    let created = false
    const tablesCreated = Effect.suspend(() =>
      created
        ? Effect.succeed(true)
        : sql`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'members_share_requests'`.pipe(
            Effect.map(rows => {
              created = rows.length > 0
              return created
            }),
          ),
    )
    const read = <A, E>(what: string, effect: Effect.Effect<A, E, SqlClient.SqlClient>, none: A) =>
      Effect.flatMap(tablesCreated, exists => (exists ? effect : Effect.succeed(none))).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError(failed(what)),
      )

    const deadlines: Effect.Effect<ReadonlyArray<Deadline>, MembersFailure> = read(
      'read the share deadlines',
      sql`SELECT thread, participant, until FROM members_share_until ORDER BY until, participant`.pipe(Effect.flatMap(rowsOf(DeadlineRow))),
      [],
    )

    const remember = (rows: ReadonlyArray<Deadline>) =>
      run(
        'store the share deadline',
        Effect.forEach(
          rows,
          row =>
            sql`INSERT INTO members_share_until (thread, participant, until) VALUES (${row.thread}, ${row.participant}, ${row.until})
              ON CONFLICT (thread, participant) DO UPDATE SET until = excluded.until`,
          { discard: true },
        ),
      )

    /** Forgets the deadlines of one thread, of one participant on it, or of every participant when none is named. */
    const forget = (options_: { readonly thread: string; readonly participant?: string | undefined }) =>
      run(
        'clear the share deadline',
        options_.participant === undefined
          ? sql`DELETE FROM members_share_until WHERE thread = ${options_.thread}`
          : sql`DELETE FROM members_share_until WHERE thread = ${options_.thread} AND participant = ${options_.participant}`,
      )

    /** Takes one deadline away with its grant: what an expiry means for a rule about to read it. */
    const take = (rows: ReadonlyArray<Deadline>) =>
      Effect.gen(function* () {
        if (rows.length === 0) return 0
        yield* Effect.forEach(rows, row => options.store.removeGrant({ thread: row.thread, participant: row.participant }), { discard: true })
        yield* run(
          'clear the expired share deadlines',
          Effect.forEach(rows, row => sql`DELETE FROM members_share_until WHERE thread = ${row.thread} AND participant = ${row.participant}`, {
            discard: true,
          }),
        )
        return rows.length
      })

    /** Drops every deadline up to `now`: the count taken away, so a caller can announce it. */
    const sweep = (now: number) => Effect.flatMap(deadlines, rows => take(rows.filter(row => row.until <= now)))

    /** The next deadline this installation carries, so the sweep sleeps until it instead of polling. */
    const earliest = Effect.map(deadlines, rows =>
      rows.reduce<number | undefined>((soonest, row) => (soonest === undefined || row.until < soonest ? row.until : soonest), undefined),
    )

    /**
     * A snapshot with the deadlines applied: a grant past its deadline is dropped from the answer and deleted, and a
     * live one carries its `until`, which the grants table itself does not hold.
     */
    const prune = (snapshot: Effect.Effect<Snapshot, MembersFailure>): Effect.Effect<Snapshot, MembersFailure> =>
      Effect.gen(function* () {
        const pending = yield* deadlines
        if (pending.length === 0) return yield* snapshot
        const now = yield* Clock.currentTimeMillis
        const state = yield* snapshot
        const until = new Map(pending.map(row => [keyOf(row.thread, row.participant), row.until]))
        const expired: Array<Deadline> = []
        const threads = new Map<string, ThreadSetting>()
        for (const [thread, setting] of state.threads) {
          const grants: Array<ThreadGrant> = []
          for (const grant of setting.grants) {
            const deadline = until.get(keyOf(thread, grant.participant))
            if (deadline === undefined) grants.push(grant)
            else if (deadline <= now) expired.push({ thread, participant: grant.participant, until: deadline })
            else grants.push({ ...grant, until: deadline })
          }
          threads.set(thread, { ...setting, grants })
        }
        // A sweep racing this read deletes the same rows; deleting a row twice deletes nothing the second time.
        yield* take(expired)
        return { ...state, threads }
      })

    const requests = {
      create: (input: {
        readonly thread: string
        readonly kind: ShareRequest['kind']
        readonly minutes: number
        readonly note: string | undefined
        readonly by: string
        readonly at: number
      }) =>
        run(
          'store the request',
          sql`INSERT INTO members_share_requests (id, thread, kind, minutes, note, created_by, created_at, status)
            VALUES (${`mr_${crypto.randomUUID()}`}, ${input.thread}, ${input.kind}, ${ShareUntil.minutes(input.minutes)}, ${input.note ?? null},
              ${input.by}, ${input.at}, 'pending')
            RETURNING ${sql.literal(requestColumns)}`.pipe(
            Effect.flatMap(rowsOf(RequestRow)),
            // SAFETY: INSERT … RETURNING answers exactly the row it wrote, so the list holds one decoded row.
            Effect.map(rows => toRequest(rows[0] as typeof RequestRow.Type)),
          ),
        ),
      /** The requests on one thread, or every request this installation holds, oldest first. */
      list: (thread: string | undefined) =>
        read(
          'read the requests',
          (thread === undefined
            ? sql`SELECT ${sql.literal(requestColumns)} FROM members_share_requests`
            : sql`SELECT ${sql.literal(requestColumns)} FROM members_share_requests WHERE thread = ${thread}`
          ).pipe(
            Effect.flatMap(rowsOf(RequestRow)),
            Effect.map(rows => rows.map(toRequest).sort((one, other) => one.createdAt - other.createdAt)),
          ),
          [],
        ),
      get: (id: string) =>
        read(
          'read the request',
          sql`SELECT ${sql.literal(requestColumns)} FROM members_share_requests WHERE id = ${id}`.pipe(
            Effect.flatMap(rowsOf(RequestRow)),
            Effect.map(rows => rows.map(toRequest).at(0)),
          ),
          undefined,
        ),
      /** Answers a pending request once; `undefined` when it was already decided, so a second answer changes nothing. */
      decide: (input: { readonly id: string; readonly by: string; readonly at: number; readonly until: number | undefined }) =>
        run(
          'answer the request',
          sql`UPDATE members_share_requests SET status = ${input.until === undefined ? 'denied' : 'allowed'}, decided_by = ${input.by},
              decided_at = ${input.at}, until = ${input.until ?? null} WHERE id = ${input.id} AND status = 'pending'
            RETURNING ${sql.literal(requestColumns)}`.pipe(
            Effect.flatMap(rowsOf(RequestRow)),
            Effect.map(rows => rows.map(toRequest).at(0)),
          ),
        ),
    }

    return { earliest, forget, prune, remember, requests, sweep }
  })
