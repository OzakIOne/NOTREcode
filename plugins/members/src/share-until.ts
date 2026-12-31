import { type Migration, migrate, transaction } from '@notrecode/storage'
import { Clock, Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { MembersFailure, type Right, ShareRequestKind, requestMinutes, type ShareRequest, type ThreadGrant } from './contracts.ts'
import type { Snapshot, ThreadSetting } from './policy.ts'
import type { MembersStore } from './store.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/**
 * The time-boxed side of sharing: when a share stops standing, and the requests that ask a thread's managers for one.
 * A deadline lives beside the grant it belongs to, so `threads.share { until }` needs nothing else; sharing again
 * without a deadline forgets it. An allowed request is a loan beside the person's own share, never written into it:
 * what they may do is their share while it stands plus each allowed ask still running, so every right ends on its own
 * time. The tables are created on first use, like the rest of membership.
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
  {
    // An allowed ask is a loan beside the person's own share: it runs until its `until`, or until somebody changes or
    // removes their share, which ends it at `ended_at`. An ask allowed before wrote its rights into the grant row, which
    // keeps them with its own deadline, so it lends nothing more: it ends, and still reads as lasting its own time.
    // migration-guard-allow: members_share_requests holds one row per ask to edit or steer a thread, a handful per person;
    // the one fill of the allowed ones stays small and runs once.
    id: '004-members-share-request-ended',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.andThen(
        sql`ALTER TABLE members_share_requests ADD COLUMN ended_at INTEGER`,
        sql`UPDATE members_share_requests SET ended_at = COALESCE(until, decided_at) WHERE status = 'allowed'`,
      ),
    ),
  },
]

const DeadlineRow = Schema.Struct({ thread: Schema.String, participant: Schema.String, until: Schema.Number })
/** One share's deadline: the thread and the participant it is granted to, and when it stops standing. */
type Deadline = typeof DeadlineRow.Type

/** An allowed ask still running: who it lends to, what, and until when. */
const LoanRow = Schema.Struct({
  thread: Schema.String,
  created_by: Schema.String,
  kind: ShareRequestKind,
  decided_by: Schema.String,
  decided_at: Schema.Number,
  until: Schema.Number,
})
type Loan = typeof LoanRow.Type

const CountRow = Schema.Struct({ count: Schema.Number })
const EndsRow = Schema.Struct({ share: Schema.NullOr(Schema.Number), ask: Schema.NullOr(Schema.Number) })

/** What allowing a request lends: an ask to edit is read and edit, the shared panels alone, never queue or steer. */
const lentRights = {
  steer: ['read', 'queue', 'steer'],
  write: ['read', 'edit'],
} satisfies Record<ShareRequestKind, ReadonlyArray<Right>>

/** A thread named only for the asks lent on it, as the store names one for its grants. */
const unchosen: ThreadSetting = { visibility: 'shared', unchosen: true, grants: [] }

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
  ended_at: Schema.NullOr(Schema.Number),
})

const requestColumns = 'id, thread, kind, minutes, note, created_by, created_at, status, decided_by, decided_at, until, ended_at'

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
  // An ask that ended early, when its person's share was changed or removed, reads as ending then.
  until: row.until !== null && row.ended_at !== null ? Math.min(row.until, row.ended_at) : row.until,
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

  /** What allowing one kind of request lends, beside the person's own share. */
  static readonly rights = lentRights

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
export const makeShareUntil = Effect.fn('share until make')(function* (options: ShareUntilOptions) {
  const sql = options.sql
  const ready = yield* Effect.cached(
    migrate({ plugin: 'members', migrations }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.mapError(failed('migrate'))),
  )
  const run = <A, E>(what: string, effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    Effect.flatMap(ready, () => effect.pipe(transaction, Effect.provideService(SqlClient.SqlClient, sql), Effect.mapError(failed(what))))
  // Every guarded call reads the deadlines, so a read takes no write lock and never waits behind another process's
  // writer: no transaction (a writable SQLite client begins IMMEDIATE), and no migration before the first write
  // created the tables, since there is nothing to find until then. Once they exist, the first read brings them up to
  // date, so a read after an update never meets a column a later migration adds.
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
    tablesCreated.pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.mapError(failed(what)),
      Effect.flatMap(exists =>
        exists ? Effect.andThen(ready, effect.pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.mapError(failed(what)))) : Effect.succeed(none),
      ),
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

  /**
   * Ends the asks still running on one thread, or one participant's there: an ask that ended lends nothing, and its
   * request reads as ending then. Answers who had one, so their capabilities can be signed again without it.
   */
  const endAsks = (options_: { readonly thread: string; readonly participant?: string | undefined; readonly at: number }) =>
    run(
      'end the allowed asks',
      (options_.participant === undefined
        ? sql`UPDATE members_share_requests SET ended_at = ${options_.at}
              WHERE thread = ${options_.thread} AND status = 'allowed' AND ended_at IS NULL AND until > ${options_.at} RETURNING created_by`
        : sql`UPDATE members_share_requests SET ended_at = ${options_.at}
              WHERE thread = ${options_.thread} AND created_by = ${options_.participant} AND status = 'allowed' AND ended_at IS NULL
                AND until > ${options_.at} RETURNING created_by`
      ).pipe(
        Effect.flatMap(rowsOf(Schema.Struct({ created_by: Schema.String }))),
        Effect.map(rows => [...new Set(rows.map(row => row.created_by))]),
      ),
    )

  /**
   * Forgets the deadlines of one thread, of one participant on it, or of every participant when none is named, and ends
   * their asks still running: the share a person sets or removes is the one that stands, with nothing lent beside it.
   */
  const forget = (options_: { readonly thread: string; readonly participant?: string | undefined; readonly at: number }) =>
    Effect.andThen(
      run(
        'clear the share deadline',
        options_.participant === undefined
          ? sql`DELETE FROM members_share_until WHERE thread = ${options_.thread}`
          : sql`DELETE FROM members_share_until WHERE thread = ${options_.thread} AND participant = ${options_.participant}`,
      ),
      endAsks(options_),
    )

  /** The allowed asks still running at `now`: each lends its rights beside the person's own share until its own time. */
  const loans = (now: number): Effect.Effect<ReadonlyArray<Loan>, MembersFailure> =>
    read(
      'read the allowed asks',
      sql`SELECT thread, created_by, kind, decided_by, decided_at, until FROM members_share_requests
          WHERE status = 'allowed' AND ended_at IS NULL AND until > ${now}`.pipe(Effect.flatMap(rowsOf(LoanRow))),
      [],
    )

  /**
   * Takes expired deadlines away with their grants: what an expiry means for a rule about to read it. Each is claimed
   * first, in the same transaction, so a sweep racing a read never takes a grant shared again meanwhile.
   */
  const take = (rows: ReadonlyArray<Deadline>) =>
    Effect.forEach(
      rows,
      row =>
        run(
          'end the expired share',
          Effect.gen(function* () {
            const claimed = yield* sql`DELETE FROM members_share_until WHERE thread = ${row.thread} AND participant = ${row.participant}
                AND until = ${row.until} RETURNING participant`
            if (claimed.length > 0) yield* options.store.removeGrant({ thread: row.thread, participant: row.participant })
          }),
        ),
      { discard: true },
    )

  // The asks whose time ended up to here were announced; `askEnd` is the soonest end not announced yet, as the last
  // look read it, so a sweep counts ended asks only when one may have ended: the loop runs every 30 s at most.
  let swept = 0
  let askEnd: number | undefined

  /** Drops every deadline up to `now`: the count of shares and asks that ended, so a caller can announce it. */
  const sweep = (now: number) =>
    Effect.gen(function* () {
      const due = yield* read(
        'read the share deadlines',
        sql`SELECT thread, participant, until FROM members_share_until WHERE until <= ${now} ORDER BY until, participant`.pipe(
          Effect.flatMap(rowsOf(DeadlineRow)),
        ),
        [],
      )
      yield* take(due)
      if (askEnd === undefined || askEnd > now) return due.length
      const ended = yield* read(
        'read the asks that ended',
        sql`SELECT COUNT(*) AS count FROM members_share_requests
            WHERE status = 'allowed' AND ended_at IS NULL AND until > ${swept} AND until <= ${now}`.pipe(
          Effect.flatMap(rowsOf(CountRow)),
          Effect.map(rows => rows.at(0)?.count ?? 0),
        ),
        0,
      )
      swept = now
      askEnd = undefined

      return due.length + ended
    })

  /**
   * The next deadline or end of an ask this installation carries, so the sweep sleeps until it instead of polling. An
   * ask that ended unannounced counts as due, so the next sweep announces it.
   */
  const earliest = Effect.gen(function* () {
    const ends = yield* read(
      'read the next share deadline',
      sql`SELECT (SELECT MIN(until) FROM members_share_until) AS share,
                 (SELECT MIN(until) FROM members_share_requests
                   WHERE status = 'allowed' AND ended_at IS NULL AND until > ${swept}) AS ask`.pipe(
        Effect.flatMap(rowsOf(EndsRow)),
        Effect.map(rows => rows.at(0) ?? { share: null, ask: null }),
      ),
      { share: null, ask: null },
    )
    askEnd = ends.ask ?? undefined
    const soonest = [ends.share, ends.ask].filter(end => end !== null)

    return soonest.length === 0 ? undefined : Math.min(...soonest)
  })

  /**
   * A snapshot with the deadlines applied and the running asks added: a grant past its deadline is dropped from the
   * answer and deleted, a live one carries its `until`, which the grants table itself does not hold, and each allowed ask
   * still running adds its rights to its person's grant, or stands as one. Each right ends on its own time.
   */
  const prune = (snapshot: Effect.Effect<Snapshot, MembersFailure>): Effect.Effect<Snapshot, MembersFailure> =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const [pending, lent] = yield* Effect.all([deadlines, loans(now)])
      if (pending.length === 0 && lent.length === 0) return yield* snapshot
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
      // A sweep racing this read claims the same rows; a row claimed twice is taken once.
      yield* take(expired)
      // A grant made of loans alone stands until the last of them ends; a person's own share keeps its own end.
      const madeOfLoans = new Set<ThreadGrant>()
      for (const loan of lent) {
        const setting = threads.get(loan.thread) ?? unchosen
        const own = setting.grants.find(grant => grant.participant === loan.created_by)
        const rights = lentRights[loan.kind]
        const lends = { rights: [...rights], until: loan.until }
        const grant: ThreadGrant =
          own === undefined
            ? { participant: loan.created_by, rights: [...rights], grantedBy: loan.decided_by, at: loan.decided_at, until: loan.until, lent: [lends] }
            : {
                ...own,
                rights: [...new Set([...own.rights, ...rights])],
                lent: [...(own.lent ?? []), lends],
                ...(madeOfLoans.has(own) ? { until: Math.max(own.until ?? loan.until, loan.until) } : {}),
              }
        if (own === undefined || madeOfLoans.has(own)) madeOfLoans.add(grant)
        threads.set(loan.thread, {
          ...setting,
          grants: own === undefined ? [...setting.grants, grant] : setting.grants.map(each => (each === own ? grant : each)),
        })
      }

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
            VALUES (${`mr_${WallClock.randomId()}`}, ${input.thread}, ${input.kind}, ${ShareUntil.minutes(input.minutes)}, ${input.note ?? null},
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

  return { earliest, endAsks, forget, prune, remember, requests, sweep }
})
