import type { PinRef } from '@maocode/kernel'
import { type Migration, transaction } from '@maocode/storage'
import { Clock, Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { JournalError, MoveContinuation, MoveStage, RunEventBody, StaleEpoch } from './contracts.ts'
import { CompensationState, RunState } from './run-schemas.ts'

const statements = (...texts: ReadonlyArray<string>): Migration['run'] =>
  Effect.flatMap(Effect.service(SqlClient.SqlClient), sql => Effect.forEach(texts, text => sql.unsafe(text), { discard: true }))

export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-journal',
    run: statements(
      `CREATE TABLE runs (
        run_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        thread_id TEXT,
        input TEXT NOT NULL,
        snapshot TEXT NOT NULL,
        state TEXT NOT NULL,
        pin_identity TEXT NOT NULL,
        pin_plugins TEXT NOT NULL,
        epoch INTEGER NOT NULL DEFAULT 0,
        output TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      `CREATE INDEX runs_state ON runs (state, updated_at)`,
      `CREATE INDEX runs_thread ON runs (thread_id, updated_at)`,
      `CREATE TABLE run_activities (
        run_id TEXT NOT NULL,
        name TEXT NOT NULL,
        result TEXT NOT NULL,
        epoch INTEGER NOT NULL,
        committed_at INTEGER NOT NULL,
        PRIMARY KEY (run_id, name)
      ) WITHOUT ROWID`,
      `CREATE TABLE run_signals (
        run_id TEXT NOT NULL,
        signal_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        payload TEXT NOT NULL,
        received_at INTEGER NOT NULL,
        consumed_at INTEGER,
        PRIMARY KEY (run_id, signal_id)
      ) WITHOUT ROWID`,
      `CREATE TABLE run_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        at INTEGER NOT NULL,
        body TEXT NOT NULL
      )`,
      `CREATE INDEX run_events_run ON run_events (run_id, seq)`,
    ),
  },
  {
    id: '002-waits',
    run: statements(
      `CREATE TABLE run_waits (
        run_id TEXT NOT NULL,
        key TEXT NOT NULL,
        kind TEXT NOT NULL,
        due_at INTEGER,
        event TEXT,
        created_at INTEGER NOT NULL,
        settled_at INTEGER,
        PRIMARY KEY (run_id, key)
      ) WITHOUT ROWID`,
      `CREATE INDEX run_waits_due ON run_waits (settled_at, due_at)`,
      `CREATE INDEX run_waits_event ON run_waits (event, settled_at)`,
    ),
  },
  {
    id: '003-lease',
    run: statements(`ALTER TABLE runs ADD COLUMN owner TEXT`, `ALTER TABLE runs ADD COLUMN lease_until INTEGER`),
  },
  {
    id: '004-sagas-and-children',
    run: statements(
      `ALTER TABLE runs ADD COLUMN parent_run_id TEXT`,
      `ALTER TABLE runs ADD COLUMN compensation TEXT`,
      `ALTER TABLE runs ADD COLUMN compensation_error TEXT`,
      `CREATE INDEX runs_parent ON runs (parent_run_id, created_at)`,
      `CREATE INDEX runs_compensation ON runs (compensation)`,
      `ALTER TABLE run_activities ADD COLUMN compensable INTEGER NOT NULL DEFAULT 0`,
    ),
  },
  {
    // What each step depended on (runs.record); a retried step replaces its entry. Insertion order is step order.
    id: '005-records',
    run: statements(`CREATE TABLE run_records (
        run_id TEXT NOT NULL,
        name TEXT NOT NULL,
        at INTEGER NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (run_id, name)
      )`),
  },
  {
    // The run's absolute deadline (start + timeout): parked runs past it are cancelled by the timer, a running one by
    // the drive racing it. Absolute and journaled, so it survives a restart and a later clock move still fires it.
    id: '006-run-timeouts',
    run: statements(
      'ALTER TABLE runs ADD COLUMN timeout_millis INTEGER',
      'ALTER TABLE runs ADD COLUMN deadline_at INTEGER',
      'CREATE INDEX runs_deadline ON runs (deadline_at) WHERE deadline_at IS NOT NULL',
    ),
  },
  {
    // The project a run acts on, recorded at start from the caller's project scope. Null for runs started before this
    // column existed: their project is their thread's, which recovery reads (chunk H of plans/thin-client.md).
    id: '007-run-project',
    run: statements('ALTER TABLE runs ADD COLUMN project TEXT', 'CREATE INDEX runs_project ON runs (project, state, updated_at)'),
  },
  {
    // How many times recovery redrove this run after a restart. In the run's own row, so the count a cap needs survives
    // every restart instead of resetting with the process that crashed.
    id: '008-redrive-cap',
    run: statements('ALTER TABLE runs ADD COLUMN redrives INTEGER NOT NULL DEFAULT 0'),
  },
  {
    // The machine move that parked one run (HH6): the intent the drain acknowledged, the safe point it stopped at, and
    // the continuation a resume replays from. One row per run, replaced only by a later move.
    id: '009-run-moves',
    run: statements(`CREATE TABLE run_moves (
        run_id TEXT PRIMARY KEY,
        move_id TEXT NOT NULL,
        phase TEXT NOT NULL,
        stage TEXT,
        continuation TEXT,
        requested_at INTEGER NOT NULL,
        parked_at INTEGER,
        resumed_at INTEGER
      ) WITHOUT ROWID`),
  },
]

/** One move row, as it is read back: `continuation` decodes only once the park committed it. */
const MoveRow = Schema.Struct({
  run_id: Schema.String,
  move_id: Schema.String,
  phase: Schema.Literals(['requested', 'parked', 'resumed']),
  stage: Schema.NullOr(MoveStage),
  continuation: Schema.NullOr(Schema.fromJsonString(MoveContinuation)),
  requested_at: Schema.Number,
  parked_at: Schema.NullOr(Schema.Number),
  resumed_at: Schema.NullOr(Schema.Number),
})
export type MoveRow = typeof MoveRow.Type
const decodeMoves = Schema.decodeUnknownEffect(Schema.Array(MoveRow))

const RunRow = Schema.Struct({
  run_id: Schema.String,
  kind: Schema.String,
  thread_id: Schema.NullOr(Schema.String),
  input: Schema.fromJsonString(Schema.Json),
  snapshot: Schema.String,
  state: RunState,
  pin_identity: Schema.String,
  pin_plugins: Schema.fromJsonString(Schema.Array(Schema.String)),
  epoch: Schema.Number,
  output: Schema.NullOr(Schema.fromJsonString(Schema.Json)),
  created_at: Schema.Number,
  updated_at: Schema.Number,
  /** The process driving the run and until when; both null when no process drives it. */
  owner: Schema.NullOr(Schema.String),
  lease_until: Schema.NullOr(Schema.Number),
  parent_run_id: Schema.NullOr(Schema.String),
  compensation: Schema.NullOr(CompensationState),
  compensation_error: Schema.NullOr(Schema.String),
  timeout_millis: Schema.NullOr(Schema.Number),
  deadline_at: Schema.NullOr(Schema.Number),
  /** The project the run acts on; null for runs started before the column existed. */
  project: Schema.NullOr(Schema.String),
  /** Restart recoveries that redrove this run; `runs.get` shows it and the redrive cap is read against it. */
  redrives: Schema.Number,
})
export type RunRow = typeof RunRow.Type

/**
 * Which runs one recovery pass may touch when the runtime belongs to `project`: its own runs, plus the runs from
 * before `runs.project` was recorded whose thread this project adopted (`inherited`). Unscoped (`undefined`), a pass
 * sees every run, which is what a runtime without a project does.
 */
export interface ProjectScope {
  readonly project: string
  readonly inherited: ReadonlyArray<string>
}

/** `skip` carries a `runs.skip` value for one activity; the body consumes it there, never at a boundary. */
const SignalKind = Schema.Literals(['approve', 'reject', 'cancel', 'pause', 'wake', 'skip'])
export type SignalKind = typeof SignalKind.Type
/** `reason` is absent when a rejection did not give one; approve, cancel and pause always set one. */
/** `data` is what a `wake` signal carries to the waiting body (the event payload); other kinds have none. */
const SignalPayload = Schema.Struct({
  key: Schema.NullOr(Schema.String),
  by: Schema.String,
  reason: Schema.optionalKey(Schema.String),
  data: Schema.optionalKey(Schema.Json),
})
const SignalRow = Schema.Struct({ signal_id: Schema.String, kind: SignalKind, payload: Schema.fromJsonString(SignalPayload) })
const SignalHistoryRow = Schema.Struct({ ...SignalRow.fields, received_at: Schema.Number, consumed_at: Schema.NullOr(Schema.Number) })
export type SignalHistoryRow = typeof SignalHistoryRow.Type
const decodeSignalHistory = Schema.decodeUnknownEffect(Schema.Array(SignalHistoryRow))
export type SignalRow = typeof SignalRow.Type
const EventRow = Schema.Struct({ seq: Schema.Number, run_id: Schema.String, at: Schema.Number, body: Schema.fromJsonString(RunEventBody) })
export type EventRow = typeof EventRow.Type

const decodeRuns = Schema.decodeUnknownEffect(Schema.Array(RunRow))
const decodeActivities = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ name: Schema.String, result: Schema.String, committed_at: Schema.Number })))
const decodeSignals = Schema.decodeUnknownEffect(Schema.Array(SignalRow))
const decodeEvents = Schema.decodeUnknownEffect(Schema.Array(EventRow))
const decodeEpoch = Schema.decodeUnknownEffect(Schema.NonEmptyArray(Schema.Struct({ epoch: Schema.Number })))
const decodeRedrives = Schema.decodeUnknownEffect(Schema.NonEmptyArray(Schema.Struct({ redrives: Schema.Number })))
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json))
const encodeBody = Schema.encodeEffect(Schema.fromJsonString(RunEventBody))
const encodePayload = Schema.encodeEffect(Schema.fromJsonString(SignalPayload))
const WaitRow = Schema.Struct({
  run_id: Schema.String,
  key: Schema.String,
  kind: Schema.String,
  due_at: Schema.NullOr(Schema.Number),
  event: Schema.NullOr(Schema.String),
})
type WaitRow = typeof WaitRow.Type
const decodeWaits = Schema.decodeUnknownEffect(Schema.Array(WaitRow))
const WaitHistoryRow = Schema.Struct({ ...WaitRow.fields, created_at: Schema.Number, settled_at: Schema.NullOr(Schema.Number) })
export type WaitHistoryRow = typeof WaitHistoryRow.Type
const decodeWaitHistory = Schema.decodeUnknownEffect(Schema.Array(WaitHistoryRow))
const decodeCount = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ count: Schema.Number })))
const decodeSize = Schema.decodeUnknownEffect(Schema.NonEmptyArray(Schema.Struct({ runs: Schema.Number, settled: Schema.NullOr(Schema.Number) })))
const decodeRecords = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ name: Schema.String, at: Schema.Number, data: Schema.fromJsonString(Schema.Json) })),
)
const decodeDue = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ due: Schema.NullOr(Schema.Number) })))
const decodeRunIds = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ run_id: Schema.String })))
const LegacyRunRow = Schema.Struct({ run_id: Schema.String, thread_id: Schema.NullOr(Schema.String), state: RunState })
const decodeLegacyRuns = Schema.decodeUnknownEffect(Schema.Array(LegacyRunRow))
const decodeDeadlines = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ run_id: Schema.String, timeout_millis: Schema.NullOr(Schema.Number) })))

export interface NewRun {
  readonly runId: string
  readonly kind: string
  readonly threadId: string | null
  readonly input: typeof Schema.Json.Type
  readonly snapshot: string
  readonly pin: PinRef
  readonly parentRunId?: string | undefined
  /** The project the run acts on, from the caller's project scope; null when it had none. */
  readonly project?: string | null | undefined
  /** Defaults to the run kind's timeout; `runs.start { timeoutMillis }` wins over it. */
  readonly timeoutMillis?: number | undefined
}

export interface Snapshot {
  readonly runId: string
  readonly epoch: number
  readonly snapshot: string
  readonly event: Extract<RunEventBody, { readonly _tag: 'Lifecycle' }>
  readonly output?: typeof Schema.Json.Type | undefined
}

/**
 * The durable journal on the `SqlClient` in context: runs (lifecycle snapshot, pin, claim epoch), committed activities,
 * signals and an append-only event log. Every write that belongs to a drive is fenced on the claim epoch
 * (`… WHERE epoch = ? RETURNING`; no row → `StaleEpoch`), so a driver superseded by a newer claim cannot commit.
 */
export const makeJournal = (options: { readonly onEvent: Effect.Effect<void> }) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const now = Clock.currentTimeMillis

    const query =
      (operation: string) =>
      <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, JournalError, R> =>
        Effect.mapError(effect, cause => new JournalError({ operation, message: String(cause) }))

    /** `project = ?`, plus the legacy run ids this project adopted; nothing at all when unscoped (every run). */
    const inScope = (scope: ProjectScope | undefined) =>
      scope === undefined
        ? sql`1 = 1`
        : scope.inherited.length === 0
          ? sql`project = ${scope.project}`
          : sql.or([sql`project = ${scope.project}`, sql.in('run_id', [...scope.inherited])])

    const stale = (runId: string, epoch: number) =>
      new StaleEpoch({
        runId,
        epoch,
        message: `run ${runId} was claimed by a newer driver; read it with \`mao runs show ${runId}\` and resume it if it is not running`,
      })

    /** A fenced write that returned no row hit a superseded epoch. */
    const fenced = (runId: string, epoch: number) => (rows: ReadonlyArray<unknown>) => (rows.length === 0 ? Effect.fail(stale(runId, epoch)) : Effect.void)

    const insertEvent = (runId: string, at: number, body: RunEventBody) =>
      Effect.flatMap(encodeBody(body), text => sql`INSERT INTO run_events (run_id, at, body) VALUES (${runId}, ${at}, ${text})`)

    /** One transaction, then a wake-up for watchers once it is visible. Only a fencing failure keeps its type. */
    const atomically = <A, E>(operation: string, effect: Effect.Effect<A, E | StaleEpoch>) =>
      transaction(effect).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError(cause => (cause instanceof StaleEpoch ? cause : new JournalError({ operation, message: String(cause) }))),
        Effect.tap(() => options.onEvent),
      )

    return {
      appendProgress: (runId: string, epoch: number, event: Extract<RunEventBody, { readonly _tag: 'Progress' }>) =>
        query('appendProgress')(
          Effect.gen(function* () {
            const at = yield* now
            const text = yield* encodeBody(event)
            const rows =
              yield* sql`INSERT INTO run_events (run_id, at, body) SELECT run_id, ${at}, ${text} FROM runs WHERE run_id = ${runId} AND epoch = ${epoch} AND state = 'running' RETURNING seq`
            if (rows.length > 0) yield* options.onEvent
          }),
        ),
      /** False when the run already exists: `runs.start` is idempotent on `runId`. */
      createRun: (run: NewRun) =>
        query('createRun')(
          Effect.gen(function* () {
            const at = yield* now
            const input = yield* encodeJson(run.input)
            const timeoutMillis = run.timeoutMillis ?? null
            const deadlineAt = run.timeoutMillis === undefined ? null : at + run.timeoutMillis
            const rows =
              yield* sql`INSERT OR IGNORE INTO runs (run_id, kind, thread_id, input, snapshot, state, pin_identity, pin_plugins, created_at, updated_at, parent_run_id, timeout_millis, deadline_at, project)
              VALUES (${run.runId}, ${run.kind}, ${run.threadId}, ${input}, ${run.snapshot}, 'queued', ${run.pin.identity}, ${JSON.stringify(run.pin.plugins)}, ${at}, ${at}, ${run.parentRunId ?? null}, ${timeoutMillis}, ${deadlineAt}, ${run.project ?? null})
              RETURNING run_id`
            return rows.length > 0
          }),
        ),

      loadRun: (runId: string) =>
        query('loadRun')(Effect.map(Effect.flatMap(sql`SELECT * FROM runs WHERE run_id = ${runId}`, decodeRuns), rows => Option.fromUndefinedOr(rows[0]))),

      /** The run ids starting with `prefix`, for resolving the short id a list prints (`resolveIdPrefix`). */
      matchingRunIds: (prefix: string) =>
        query('matchingRunIds')(
          Effect.map(Effect.flatMap(sql`SELECT run_id FROM runs WHERE run_id >= ${prefix} AND run_id < ${prefix + '\uffff'}`, decodeRunIds), rows =>
            rows.map(row => row.run_id),
          ),
        ),

      listRuns: (filter: {
        readonly states?: ReadonlyArray<string> | undefined
        readonly compensations?: ReadonlyArray<string> | undefined
        readonly kind?: string | undefined
        readonly threadId?: string | undefined
        /** Only runs that recorded this project. */
        readonly project?: string | undefined
        /** Recovery's project window: this project's runs plus the legacy ids it adopted; absent sees every run. */
        readonly scope?: ProjectScope | undefined
        readonly limit: number
      }) =>
        query('listRuns')(
          Effect.flatMap(
            sql`SELECT * FROM runs WHERE ${sql.and([
              ...(filter.states === undefined ? [] : [sql.in('state', filter.states)]),
              ...(filter.compensations === undefined ? [] : [sql.in('compensation', filter.compensations)]),
              ...(filter.kind === undefined ? [] : [sql`kind = ${filter.kind}`]),
              ...(filter.threadId === undefined ? [] : [sql`thread_id = ${filter.threadId}`]),
              ...(filter.project === undefined ? [] : [sql`project = ${filter.project}`]),
              ...(filter.scope === undefined ? [] : [inScope(filter.scope)]),
            ])} ORDER BY updated_at DESC, run_id LIMIT ${filter.limit}`,
            decodeRuns,
          ),
        ),

      /**
       * Takes ownership of a run for one drive, leased to `owner` for `leaseMillis`. Every later drive write is fenced on
       * the returned epoch. `respectLease`: `None` while another owner's lease is live (recovery must not take it).
       */
      claim: (options: { readonly runId: string; readonly owner: string; readonly leaseMillis: number; readonly respectLease: boolean }) =>
        query('claim')(
          Effect.gen(function* () {
            const at = yield* now
            const free = options.respectLease ? sql`(lease_until IS NULL OR lease_until <= ${at} OR owner = ${options.owner})` : sql`1 = 1`
            const rows = yield* sql`UPDATE runs SET epoch = epoch + 1, updated_at = ${at}, owner = ${options.owner}, lease_until = ${at + options.leaseMillis}
              WHERE run_id = ${options.runId} AND ${free} RETURNING epoch`
            if (rows.length === 0) return Option.none<number>()
            return Option.some((yield* decodeEpoch(rows))[0].epoch)
          }),
        ),

      /** Extends the lease of the drive holding `epoch`; false once a newer claim superseded it. */
      heartbeat: (options: { readonly runId: string; readonly epoch: number; readonly leaseMillis: number }) =>
        query('heartbeat')(
          Effect.flatMap(now, at =>
            Effect.map(
              sql`UPDATE runs SET lease_until = ${at + options.leaseMillis} WHERE run_id = ${options.runId} AND epoch = ${options.epoch} RETURNING run_id`,
              rows => rows.length > 0,
            ),
          ),
        ),

      /** The drive holding `epoch` ended (parked, finished or interrupted): any process may take the run at once. */
      releaseLease: (options: { readonly runId: string; readonly epoch: number }) =>
        query('releaseLease')(sql`UPDATE runs SET owner = NULL, lease_until = NULL WHERE run_id = ${options.runId} AND epoch = ${options.epoch}`),

      /**
       * Counts one restart recovery of this run and answers the new total, fenced on the claim epoch. The count is the
       * run's own row, so the process that redrives it next reads the number the crashed one wrote.
       */
      countRedrive: (options: { readonly runId: string; readonly epoch: number }) =>
        query('countRedrive')(
          Effect.gen(function* () {
            const rows = yield* sql`UPDATE runs SET redrives = redrives + 1 WHERE run_id = ${options.runId} AND epoch = ${options.epoch} RETURNING redrives`
            const counted = yield* decodeRedrives(rows)
            yield* fenced(options.runId, options.epoch)(counted)
            return counted[0].redrives
          }),
        ),

      /**
       * The runs `owner` drives at `at`: its lease still covers them, so a process that holds them is mid-drive. A parked
       * run released its lease, so nothing lists it here.
       */
      drivenBy: (options: { readonly owner: string; readonly at: number }) =>
        query('drivenBy')(
          Effect.flatMap(sql`SELECT run_id FROM runs WHERE owner = ${options.owner} AND lease_until > ${options.at} ORDER BY run_id`, decodeRunIds),
        ),

      /** The lifecycle snapshot and its event land together or not at all. */
      saveSnapshot: (snapshot: Snapshot) =>
        atomically(
          'saveSnapshot',
          Effect.gen(function* () {
            const at = yield* now
            const output = snapshot.output === undefined ? null : yield* encodeJson(snapshot.output)
            const rows = yield* sql`UPDATE runs SET snapshot = ${snapshot.snapshot}, state = ${snapshot.event.state}, updated_at = ${at},
              output = COALESCE(${output}, output)
              WHERE run_id = ${snapshot.runId} AND epoch = ${snapshot.epoch} RETURNING run_id`
            yield* fenced(snapshot.runId, snapshot.epoch)(rows)
            yield* insertEvent(snapshot.runId, at, snapshot.event)
          }),
        ),

      repin: (options: { readonly runId: string; readonly epoch: number; readonly pin: PinRef }) =>
        query('repin')(
          Effect.flatMap(
            now,
            at => sql`UPDATE runs SET pin_identity = ${options.pin.identity}, pin_plugins = ${JSON.stringify(options.pin.plugins)}, updated_at = ${at}
              WHERE run_id = ${options.runId} AND epoch = ${options.epoch} RETURNING run_id`,
          ),
        ).pipe(Effect.flatMap(fenced(options.runId, options.epoch))),

      findActivity: (runId: string, name: string) =>
        query('findActivity')(
          Effect.map(
            Effect.flatMap(sql`SELECT name, result, committed_at FROM run_activities WHERE run_id = ${runId} AND name = ${name}`, decodeActivities),
            rows => Option.map(Option.fromUndefinedOr(rows[0]), row => row.result),
          ),
        ),

      activities: (runId: string) =>
        query('activities')(
          Effect.flatMap(sql`SELECT name, result, committed_at FROM run_activities WHERE run_id = ${runId} ORDER BY committed_at, name`, decodeActivities),
        ),

      /** The result and its `committed` event land together, fenced on the claim epoch. */
      commitActivity: (options: {
        readonly runId: string
        readonly epoch: number
        readonly name: string
        readonly idempotencyKey: string
        readonly result: string
        /** The activity declared a `compensate` effect: a saga replay collects it. */
        readonly compensable?: boolean | undefined
        readonly status?: 'committed' | 'skipped' | undefined
        /**
         * A wait this result is the outcome of: its `run_waits` row settles in this same transaction, so a crash never
         * leaves an outcome committed under a row that still looks open.
         */
        readonly settlesWait?: string | undefined
      }) =>
        atomically(
          'commitActivity',
          Effect.gen(function* () {
            const at = yield* now
            const rows = yield* sql`INSERT INTO run_activities (run_id, name, result, epoch, committed_at, compensable)
              SELECT ${options.runId}, ${options.name}, ${options.result}, ${options.epoch}, ${at}, ${options.compensable === true ? 1 : 0}
              WHERE (SELECT epoch FROM runs WHERE run_id = ${options.runId}) = ${options.epoch} RETURNING run_id`
            yield* fenced(options.runId, options.epoch)(rows)
            yield* insertEvent(options.runId, at, {
              _tag: 'Activity',
              name: options.name,
              idempotencyKey: options.idempotencyKey,
              status: options.status ?? 'committed',
              error: null,
            })
            if (options.settlesWait !== undefined)
              yield* sql`UPDATE run_waits SET settled_at = ${at} WHERE run_id = ${options.runId} AND key = ${options.settlesWait} AND settled_at IS NULL`
          }),
        ),

      /** Informational events (activity started or failed) are not fenced: they describe what a driver attempted. */
      appendEvent: (runId: string, body: RunEventBody) =>
        query('appendEvent')(Effect.flatMap(now, at => insertEvent(runId, at, body))).pipe(Effect.andThen(options.onEvent)),

      events: (filter: { readonly runId?: string | undefined; readonly after: number; readonly limit: number }) =>
        query('events')(
          Effect.flatMap(
            filter.runId === undefined
              ? sql`SELECT seq, run_id, at, body FROM run_events WHERE seq > ${filter.after} ORDER BY seq LIMIT ${filter.limit}`
              : sql`SELECT seq, run_id, at, body FROM run_events WHERE run_id = ${filter.runId} AND seq > ${filter.after} ORDER BY seq LIMIT ${filter.limit}`,
            decodeEvents,
          ),
        ),

      latestSeq: query('latestSeq')(Effect.map(Effect.flatMap(sql`SELECT COALESCE(MAX(seq), 0) AS due FROM run_events`, decodeDue), rows => rows[0]?.due ?? 0)),

      /** At-least-once delivery collapses here: a signal id is recorded once. */
      recordSignal: (options: { readonly runId: string; readonly signalId: string; readonly kind: SignalKind; readonly payload: typeof SignalPayload.Type }) =>
        query('recordSignal')(
          Effect.gen(function* () {
            const at = yield* now
            const payload = yield* encodePayload(options.payload)
            const rows = yield* sql`INSERT OR IGNORE INTO run_signals (run_id, signal_id, kind, payload, received_at)
              VALUES (${options.runId}, ${options.signalId}, ${options.kind}, ${payload}, ${at}) RETURNING signal_id`
            return rows.length > 0
          }),
        ),

      pendingSignals: (runId: string) =>
        query('pendingSignals')(
          Effect.flatMap(
            sql`SELECT signal_id, kind, payload FROM run_signals WHERE run_id = ${runId} AND consumed_at IS NULL AND kind != 'skip' ORDER BY received_at, signal_id`,
            decodeSignals,
          ),
        ),

      /** Records a parked wait; idempotent on `(run, key)`, so a replayed suspension does not duplicate it. */
      recordWait: (wait: {
        readonly runId: string
        readonly key: string
        readonly kind: string
        readonly until: number | null
        readonly event: string | null
      }) =>
        query('recordWait')(
          Effect.flatMap(
            now,
            at => sql`INSERT OR IGNORE INTO run_waits (run_id, key, kind, due_at, event, created_at)
              VALUES (${wait.runId}, ${wait.key}, ${wait.kind}, ${wait.until}, ${wait.event}, ${at})`,
          ),
        ),

      settleWait: (runId: string, key: string) =>
        query('settleWait')(
          Effect.flatMap(now, at => sql`UPDATE run_waits SET settled_at = ${at} WHERE run_id = ${runId} AND key = ${key} AND settled_at IS NULL`),
        ),

      /** Open waits of runs still parked in `waiting` whose deadline passed. */
      dueWaits: (options: { readonly now: number; readonly limit: number }) =>
        query('dueWaits')(
          Effect.flatMap(
            sql`SELECT w.run_id, w.key, w.kind, w.due_at, w.event FROM run_waits w JOIN runs r ON r.run_id = w.run_id
              WHERE w.settled_at IS NULL AND r.state = 'waiting' AND w.due_at IS NOT NULL AND w.due_at <= ${options.now}
              ORDER BY w.due_at LIMIT ${options.limit}`,
            decodeWaits,
          ),
        ),

      /** The earliest open deadline, so the timer fiber sleeps exactly until it: an open wait or a run's timeout. */
      nextDue: query('nextDue')(
        Effect.map(
          Effect.flatMap(
            sql`SELECT MIN(due) AS due FROM (SELECT w.due_at AS due FROM run_waits w JOIN runs r ON r.run_id = w.run_id
                WHERE w.settled_at IS NULL AND r.state = 'waiting' AND w.due_at IS NOT NULL
              UNION ALL SELECT deadline_at AS due FROM runs WHERE deadline_at IS NOT NULL AND state IN ('queued', 'waiting', 'waitingApproval', 'paused'))`,
            decodeDue,
          ),
          rows => Option.fromNullishOr(rows[0]?.due),
        ),
      ),

      /** Parked runs whose timeout deadline passed, oldest deadline first. */
      dueDeadlines: (options: { readonly now: number; readonly limit: number }) =>
        query('dueDeadlines')(
          Effect.flatMap(
            sql`SELECT run_id, timeout_millis FROM runs WHERE deadline_at IS NOT NULL AND deadline_at <= ${options.now}
              AND state IN ('queued', 'waiting', 'waitingApproval', 'paused') ORDER BY deadline_at LIMIT ${options.limit}`,
            decodeDeadlines,
          ),
        ),

      /**
       * Clears a deadline before cancelling the run: the one fire that did it, across processes. False means another
       * enforcer (the drive's own race, another process's timer) already took it.
       */
      expireDeadline: (runId: string) =>
        query('expireDeadline')(
          Effect.map(sql`UPDATE runs SET deadline_at = NULL WHERE run_id = ${runId} AND deadline_at IS NOT NULL RETURNING run_id`, rows => rows.length > 0),
        ),

      /** `runs.retry` moves the deadline to now + the stored timeout; a kind without one keeps none. */
      rearmDeadline: (options: { readonly runId: string; readonly epoch: number }) =>
        query('rearmDeadline')(
          Effect.flatMap(
            now,
            at =>
              sql`UPDATE runs SET deadline_at = ${at} + timeout_millis WHERE run_id = ${options.runId} AND epoch = ${options.epoch}
              AND timeout_millis IS NOT NULL`,
          ),
        ),

      /** Runs parked on `event`, optionally one run. */
      waitingFor: (options: { readonly event: string; readonly runId?: string | undefined }) =>
        query('waitingFor')(
          Effect.flatMap(
            options.runId === undefined
              ? sql`SELECT w.run_id, w.key, w.kind, w.due_at, w.event FROM run_waits w JOIN runs r ON r.run_id = w.run_id
                  WHERE w.settled_at IS NULL AND r.state = 'waiting' AND w.event = ${options.event} ORDER BY w.created_at LIMIT 1000`
              : sql`SELECT w.run_id, w.key, w.kind, w.due_at, w.event FROM run_waits w JOIN runs r ON r.run_id = w.run_id
                  WHERE w.settled_at IS NULL AND r.state = 'waiting' AND w.event = ${options.event} AND w.run_id = ${options.runId}`,
            decodeWaits,
          ),
        ),

      /** The unconsumed `runs.skip` value for one activity, if any. */
      pendingSkip: (runId: string, activity: string) =>
        query('pendingSkip')(
          Effect.map(
            Effect.flatMap(
              sql`SELECT signal_id, kind, payload FROM run_signals WHERE run_id = ${runId} AND kind = 'skip' AND consumed_at IS NULL
                AND json_extract(payload, '$.key') = ${activity} ORDER BY received_at LIMIT 1`,
              decodeSignals,
            ),
            rows => Option.fromUndefinedOr(rows[0]),
          ),
        ),

      /** How many committed activities declared a compensation and have not been compensated yet. */
      compensableCount: (runId: string) =>
        query('compensableCount')(
          Effect.map(
            Effect.flatMap(sql`SELECT COUNT(*) AS count FROM run_activities WHERE run_id = ${runId} AND compensable = 1`, decodeCount),
            rows => rows[0]?.count ?? 0,
          ),
        ),

      /** Moves the saga state and journals it, fenced on the claim. */
      setCompensation: (options: {
        readonly runId: string
        readonly epoch: number
        readonly state: CompensationState
        readonly steps: number
        readonly error: string | null
      }) =>
        atomically(
          'setCompensation',
          Effect.gen(function* () {
            const at = yield* now
            const rows = yield* sql`UPDATE runs SET compensation = ${options.state}, compensation_error = ${options.error}, updated_at = ${at}
              WHERE run_id = ${options.runId} AND epoch = ${options.epoch} RETURNING run_id`
            yield* fenced(options.runId, options.epoch)(rows)
            yield* insertEvent(options.runId, at, { _tag: 'Compensation', state: options.state, steps: options.steps, error: options.error })
          }),
        ),

      /**
       * Runs recovery could act on that record no project: started before `runs.project` existed (or without a project
       * scope). Recovery adopts the ones whose thread belongs to its project; the rest stay parked for their own project.
       */
      legacyRuns: query('legacyRuns')(
        Effect.flatMap(
          sql`SELECT run_id, thread_id, state FROM runs WHERE project IS NULL AND (
            state IN ('queued', 'running')
            OR (state IN ('waiting', 'waitingApproval', 'paused') AND EXISTS (SELECT 1 FROM run_signals s WHERE s.run_id = runs.run_id AND s.consumed_at IS NULL AND s.kind != 'skip'))
            OR (state IN ('failed', 'cancelled') AND compensation IS NULL AND EXISTS (SELECT 1 FROM run_activities a WHERE a.run_id = runs.run_id AND a.compensable = 1))
            OR compensation IN ('pending', 'running')
            OR (state IN ('completed', 'failed', 'cancelled') AND EXISTS (SELECT 1 FROM run_signals s WHERE s.run_id = runs.run_id AND s.consumed_at IS NULL AND s.kind != 'skip'))
            OR (state = 'waiting' AND EXISTS (SELECT 1 FROM run_waits w JOIN runs c ON w.event = 'run.child:' || c.run_id WHERE w.run_id = runs.run_id AND w.kind = 'child' AND w.settled_at IS NULL AND c.state IN ('completed', 'failed', 'cancelled')))
          ) LIMIT 1000`,
          decodeLegacyRuns,
        ),
      ),

      children: (parentRunId: string) =>
        query('children')(Effect.flatMap(sql`SELECT * FROM runs WHERE parent_run_id = ${parentRunId} ORDER BY created_at, run_id LIMIT 1000`, decodeRuns)),

      /**
       * Settled runs whose saga was never decided: `failed` or `cancelled`, no compensation state, but a committed
       * activity that declared one. A crash between the settle and the first saga write leaves the run there.
       */
      undecidedSagas: (scope?: ProjectScope) =>
        query('undecidedSagas')(
          Effect.flatMap(
            sql`SELECT * FROM runs WHERE state IN ('failed', 'cancelled') AND compensation IS NULL AND ${inScope(scope)}
              AND EXISTS (SELECT 1 FROM run_activities a WHERE a.run_id = runs.run_id AND a.compensable = 1) LIMIT 1000`,
            decodeRuns,
          ),
        ),

      /** Runs settled with a signal a crash left unconsumed: nobody will ever apply it (recovery consumes those). */
      settledWithSignals: (scope?: ProjectScope) =>
        query('settledWithSignals')(
          Effect.flatMap(
            sql`SELECT run_id FROM runs WHERE state IN ('completed', 'failed', 'cancelled') AND ${inScope(scope)}
              AND EXISTS (SELECT 1 FROM run_signals s WHERE s.run_id = runs.run_id AND s.consumed_at IS NULL AND s.kind != 'skip')
              LIMIT 1000`,
            decodeRunIds,
          ),
        ),

      /** Consumes every open signal of a run: what a drive's boundary does before it acts, and recovery for a settled run. */
      consumeSignals: (runId: string) =>
        query('consumeSignals')(
          Effect.flatMap(now, at => sql`UPDATE run_signals SET consumed_at = ${at} WHERE run_id = ${runId} AND consumed_at IS NULL AND kind != 'skip'`),
        ),

      /** Open child waits of parked parents whose child already settled: a crash lost the wake, recovery redelivers it. */
      settledChildWaits: (scope?: ProjectScope) =>
        query('settledChildWaits')(
          Effect.flatMap(
            sql`SELECT w.run_id, w.key, w.kind, w.due_at, w.event FROM run_waits w
              JOIN runs c ON w.event = 'run.child:' || c.run_id
              WHERE w.kind = 'child' AND w.settled_at IS NULL AND c.state IN ('completed', 'failed', 'cancelled')
                AND w.run_id IN (SELECT run_id FROM runs WHERE state = 'waiting' AND ${inScope(scope)})
              LIMIT 1000`,
            decodeWaits,
          ),
        ),

      /**
       * Parked runs that still have an unconsumed signal: a crash between recording a signal and the drive that applies
       * it leaves the run there, and no list calls it stranded. Recovery drives these.
       */
      parkedWithSignals: (scope?: ProjectScope) =>
        query('parkedWithSignals')(
          Effect.flatMap(
            sql`SELECT * FROM runs WHERE state IN ('waiting', 'waitingApproval', 'paused') AND ${inScope(scope)}
              AND NOT EXISTS (SELECT 1 FROM run_moves m WHERE m.run_id = runs.run_id AND m.phase = 'parked')
              AND EXISTS (SELECT 1 FROM run_signals s WHERE s.run_id = runs.run_id AND s.consumed_at IS NULL AND s.kind != 'skip')
              LIMIT 1000`,
            decodeRuns,
          ),
        ),

      /** Not fenced: a record describes what a step saw, and a superseded driver's view is still what it saw. */
      putRecord: (options: { readonly runId: string; readonly name: string; readonly data: typeof Schema.Json.Type }) =>
        query('putRecord')(
          Effect.gen(function* () {
            const at = yield* now
            const data = yield* encodeJson(options.data)
            yield* sql`INSERT OR REPLACE INTO run_records (run_id, name, at, data) VALUES (${options.runId}, ${options.name}, ${at}, ${data})`
          }),
        ),

      /**
       * Seeds a fork: copies the named committed steps of `from` into the new run `to`, in order, each with its
       * `committed` event, so the new run replays them and its own replay sees the same order. Plus their records.
       */
      copySteps: (options: { readonly from: string; readonly to: string; readonly names: ReadonlyArray<string> }) =>
        atomically(
          'copySteps',
          Effect.gen(function* () {
            const at = yield* now
            for (const name of options.names) {
              yield* sql`INSERT INTO run_activities (run_id, name, result, epoch, committed_at, compensable)
                SELECT ${options.to}, name, result, 0, ${at}, compensable FROM run_activities WHERE run_id = ${options.from} AND name = ${name}`
              yield* sql`INSERT OR REPLACE INTO run_records (run_id, name, at, data)
                SELECT ${options.to}, name, at, data FROM run_records WHERE run_id = ${options.from} AND name = ${name}`
              yield* insertEvent(options.to, at, { _tag: 'Activity', name, idempotencyKey: `${options.from}/${name}`, status: 'committed', error: null })
            }
          }),
        ),

      /**
       * Settled top-level runs (no saga pending or running) last updated before `before`, oldest first, leaving out the
       * `keepLatest` most recently updated settled ones.
       */
      prunable: (options: { readonly before: number; readonly keepLatest: number; readonly limit: number }) =>
        query('prunable')(
          Effect.flatMap(
            sql`SELECT * FROM runs WHERE parent_run_id IS NULL AND state IN ('completed', 'failed', 'cancelled')
              AND (compensation IS NULL OR compensation IN ('done', 'failed')) AND updated_at < ${options.before}
              AND run_id NOT IN (SELECT run_id FROM runs WHERE parent_run_id IS NULL AND state IN ('completed', 'failed', 'cancelled')
                ORDER BY updated_at DESC, run_id DESC LIMIT ${options.keepLatest})
              ORDER BY updated_at LIMIT ${options.limit}`,
            decodeRuns,
          ),
        ),

      /** Every run row, and the settled top-level ones `runs.prune` could delete. */
      size: query('size')(
        Effect.map(
          Effect.flatMap(
            sql`SELECT COUNT(*) AS runs, SUM(CASE WHEN parent_run_id IS NULL AND state IN ('completed', 'failed', 'cancelled') THEN 1 ELSE 0 END) AS settled FROM runs`,
            decodeSize,
          ),
          ([row]) => ({ runs: row.runs, settled: row.settled ?? 0 }),
        ),
      ),

      /** Deletes one run and everything journaled for it. */
      deleteRun: (runId: string) =>
        atomically(
          'deleteRun',
          Effect.forEach(
            [
              sql`DELETE FROM run_activities WHERE run_id = ${runId}`,
              sql`DELETE FROM run_signals WHERE run_id = ${runId}`,
              sql`DELETE FROM run_events WHERE run_id = ${runId}`,
              sql`DELETE FROM run_waits WHERE run_id = ${runId}`,
              sql`DELETE FROM run_records WHERE run_id = ${runId}`,
              sql`DELETE FROM runs WHERE run_id = ${runId}`,
            ],
            statement => statement,
            { discard: true },
          ),
        ),

      records: (runId: string) =>
        query('records')(Effect.flatMap(sql`SELECT name, at, data FROM run_records WHERE run_id = ${runId} ORDER BY rowid LIMIT 10000`, decodeRecords)),

      /** One record by name: what a moving run's body declared for its continuation (`MoveContinuationRecord`). */
      record: (runId: string, name: string) =>
        query('record')(
          Effect.map(Effect.flatMap(sql`SELECT name, at, data FROM run_records WHERE run_id = ${runId} AND name = ${name} LIMIT 1`, decodeRecords), rows =>
            Option.map(Option.fromUndefinedOr(rows[0]), row => row.data),
          ),
        ),

      /**
       * Records the intent to park a run for `moveId` (a machine move). Not fenced on the claim epoch, like a signal: the
       * drain must be durable before it acknowledges, and it may arrive while another process drives the run or before
       * any driver exists. A second park for the same move changes nothing; a different move replaces a move that never
       * parked, and one that already parked is left to it (`parkMove` is the barrier).
       */
      requestMove: (options: { readonly runId: string; readonly moveId: string }) =>
        query('requestMove')(
          Effect.gen(function* () {
            const at = yield* now
            const rows = yield* sql`INSERT INTO run_moves (run_id, move_id, phase, stage, continuation, requested_at, parked_at, resumed_at)
              VALUES (${options.runId}, ${options.moveId}, 'requested', NULL, NULL, ${at}, NULL, NULL)
              ON CONFLICT (run_id) DO UPDATE SET move_id = excluded.move_id, phase = 'requested', stage = NULL, continuation = NULL,
                requested_at = excluded.requested_at, parked_at = NULL, resumed_at = NULL
                WHERE run_moves.move_id != excluded.move_id AND run_moves.phase != 'parked'
              RETURNING run_id`
            return rows.length > 0
          }),
        ),

      /**
       * Commits the safe point a move parked at: `requested` → `parked`, with the continuation a resume replays from. Once
       * only, guarded on the move and its phase rather than on an epoch, because the driver that reached the safe point
       * and the operation that parks a run already stopped both write it and agree on what it says.
       */
      parkMove: (options: { readonly runId: string; readonly moveId: string; readonly stage: MoveStage; readonly continuation: MoveContinuation }) =>
        query('parkMove')(
          Effect.gen(function* () {
            const at = yield* now
            const continuation = yield* encodeJson(options.continuation)
            const rows = yield* sql`UPDATE run_moves SET phase = 'parked', stage = ${options.stage}, continuation = ${continuation}, parked_at = ${at}
              WHERE run_id = ${options.runId} AND move_id = ${options.moveId} AND phase = 'requested' RETURNING run_id`
            return rows.length > 0
          }),
        ),

      /**
       * Commits the move under the claim that continues it (`parked` → `resumed`), fenced on the new epoch: the target
       * may not execute before this, and a superseded claim cannot complete a move.
       */
      resumeMove: (options: { readonly runId: string; readonly epoch: number; readonly moveId: string }) =>
        query('resumeMove')(
          Effect.gen(function* () {
            const at = yield* now
            const rows = yield* sql`UPDATE run_moves SET phase = 'resumed', resumed_at = ${at}
              WHERE run_id = ${options.runId} AND move_id = ${options.moveId} AND phase = 'parked'
                AND (SELECT epoch FROM runs WHERE run_id = ${options.runId}) = ${options.epoch}
              RETURNING run_id`
            return rows.length > 0
          }),
        ),

      /** The move of a run, whatever its phase; `None` for a run nobody moved. */
      moveOf: (runId: string) =>
        query('moveOf')(Effect.map(Effect.flatMap(sql`SELECT * FROM run_moves WHERE run_id = ${runId}`, decodeMoves), rows => Option.fromUndefinedOr(rows[0]))),

      runEvents: (runId: string) =>
        query('runEvents')(Effect.flatMap(sql`SELECT seq, run_id, at, body FROM run_events WHERE run_id = ${runId} ORDER BY seq LIMIT 10000`, decodeEvents)),

      runWaits: (runId: string) =>
        query('runWaits')(
          Effect.flatMap(
            sql`SELECT run_id, key, kind, due_at, event, created_at, settled_at FROM run_waits WHERE run_id = ${runId} ORDER BY created_at, key`,
            decodeWaitHistory,
          ),
        ),

      runSignals: (runId: string) =>
        query('runSignals')(
          Effect.flatMap(
            sql`SELECT signal_id, kind, payload, received_at, consumed_at FROM run_signals WHERE run_id = ${runId} ORDER BY received_at, signal_id`,
            decodeSignalHistory,
          ),
        ),

      consumeSignal: (options: { readonly runId: string; readonly epoch: number; readonly signalId: string }) =>
        query('consumeSignal')(
          Effect.flatMap(
            now,
            at => sql`UPDATE run_signals SET consumed_at = ${at} WHERE run_id = ${options.runId} AND signal_id = ${options.signalId}
              AND (SELECT epoch FROM runs WHERE run_id = ${options.runId}) = ${options.epoch} RETURNING signal_id`,
          ),
        ).pipe(Effect.flatMap(fenced(options.runId, options.epoch))),
    }
  })

export type Journal = Effect.Success<ReturnType<typeof makeJournal>>
