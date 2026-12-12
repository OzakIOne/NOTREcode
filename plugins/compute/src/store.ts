import { type Migration, migrate, transaction } from '@maocode/storage'
import { Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { ComputeFailure, ComputeSpec, Isolation, type Machine, MachineNotFound, MachineState } from './contracts.ts'
import { type LifecycleEvent, MachineLifecycle } from './machine.ts'

const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-compute-machines',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.all(
        [
          sql`CREATE TABLE compute_machines (
            id TEXT PRIMARY KEY,
            provider TEXT NOT NULL,
            spec TEXT NOT NULL,
            lifecycle TEXT NOT NULL,
            state TEXT NOT NULL,
            handle TEXT,
            worker_id TEXT,
            reason TEXT,
            run_id TEXT,
            created_at INTEGER NOT NULL,
            ready_at INTEGER,
            released_at INTEGER,
            last_used_at INTEGER,
            idle_ttl_ms INTEGER NOT NULL,
            cost_rate INTEGER NOT NULL,
            cost_micros INTEGER NOT NULL DEFAULT 0,
            cost_recorded INTEGER NOT NULL DEFAULT 0
          )`,
          sql`CREATE INDEX compute_machines_state ON compute_machines (state)`,
          sql`CREATE INDEX compute_machines_worker ON compute_machines (worker_id)`,
        ],
        { discard: true },
      ),
    ),
  },
  {
    id: '002-compute-machines-isolation-fork',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.all([sql`ALTER TABLE compute_machines ADD COLUMN isolation TEXT`, sql`ALTER TABLE compute_machines ADD COLUMN forked_from TEXT`], {
        discard: true,
      }),
    ),
  },
]

const Row = Schema.Struct({
  id: Schema.String,
  provider: Schema.String,
  spec: Schema.fromJsonString(ComputeSpec),
  lifecycle: Schema.String,
  state: MachineState,
  handle: Schema.NullOr(Schema.String),
  worker_id: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
  run_id: Schema.NullOr(Schema.String),
  created_at: Schema.Number,
  ready_at: Schema.NullOr(Schema.Number),
  released_at: Schema.NullOr(Schema.Number),
  last_used_at: Schema.NullOr(Schema.Number),
  idle_ttl_ms: Schema.Number,
  cost_rate: Schema.Number,
  cost_micros: Schema.Number,
  cost_recorded: Schema.Number,
  isolation: Schema.NullOr(Schema.fromJsonString(Isolation)),
  forked_from: Schema.NullOr(Schema.String),
})
type Row = typeof Row.Type

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row))
const encodeSpec = Schema.encodeEffect(Schema.fromJsonString(ComputeSpec))
const encodeIsolation = Schema.encodeEffect(Schema.fromJsonString(Isolation))

/** Micro-dollars a machine at `rate` per hour costs over `millis`, rounded up so a short machine is never free. */
const accrued = (rate: number, millis: number) => Math.ceil((rate * Math.max(0, millis)) / 3_600_000)

export interface StoredMachine {
  readonly machine: Machine
  readonly handle: string | null
  readonly costRecorded: boolean
}

const toMachine = (row: Row, now: number): StoredMachine => ({
  handle: row.handle,
  costRecorded: row.cost_recorded === 1,
  machine: {
    id: row.id,
    provider: row.provider,
    spec: row.spec,
    state: row.state,
    workerId: row.worker_id,
    runId: row.run_id,
    reason: row.reason,
    createdAt: row.created_at,
    readyAt: row.ready_at,
    releasedAt: row.released_at,
    lastUsedAt: row.last_used_at,
    idleTtlMs: row.idle_ttl_ms,
    costMicrosPerHour: row.cost_rate,
    costMicros: row.released_at === null && !MachineLifecycle.isFinal(row.state) ? accrued(row.cost_rate, now - row.created_at) : row.cost_micros,
    ...(row.isolation === null ? {} : { isolation: row.isolation }),
    ...(row.forked_from === null ? {} : { forkedFrom: row.forked_from }),
  },
})

/** The machines table: one row per machine, its XState snapshot beside the denormalized state the queries read. */
export const makeStore = Effect.gen(function* () {
  yield* migrate({ plugin: 'compute', migrations })
  const sql = yield* SqlClient.SqlClient
  const failure = (what: string) => (error: unknown) =>
    new ComputeFailure({
      message: `compute ${what} failed: ${String(error)}`,
      hint: 'Check that the installation database under NOTRECODE_HOME is writable, then retry.',
    })

  const rowOf = (machineId: string) =>
    Effect.flatMap(sql`SELECT * FROM compute_machines WHERE id = ${machineId}`, decodeRows).pipe(
      Effect.mapError(failure('read')),
      Effect.map(rows => Option.fromUndefinedOr(rows[0])),
    )

  const get = (machineId: string, now: number) =>
    Effect.flatMap(rowOf(machineId), row =>
      Option.match(row, { onNone: () => Effect.fail(new MachineNotFound({ machineId })), onSome: found => Effect.succeed(toMachine(found, now)) }),
    )

  return {
    get,
    find: (machineId: string, now: number) =>
      Effect.map(
        rowOf(machineId),
        Option.map(row => toMachine(row, now)),
      ),
    insert: (input: {
      readonly id: string
      readonly provider: string
      readonly spec: ComputeSpec
      readonly at: number
      readonly idleTtlMs: number
      readonly costMicrosPerHour: number
      readonly forkedFrom?: string | undefined
    }) =>
      Effect.gen(function* () {
        const initial = MachineLifecycle.initial(input.id)
        const spec = yield* encodeSpec(input.spec)
        yield* sql`INSERT INTO compute_machines (id, provider, spec, lifecycle, state, created_at, idle_ttl_ms, cost_rate, forked_from)
          VALUES (${input.id}, ${input.provider}, ${spec}, ${initial.persisted}, ${initial.view.state}, ${input.at}, ${input.idleTtlMs}, ${input.costMicrosPerHour}, ${input.forkedFrom ?? null})
          ON CONFLICT (id) DO NOTHING`
      }).pipe(Effect.mapError(failure('insert'))),
    setIsolation: (machineId: string, isolation: Isolation) =>
      Effect.flatMap(encodeIsolation(isolation), encoded => sql`UPDATE compute_machines SET isolation = ${encoded} WHERE id = ${machineId}`).pipe(
        Effect.asVoid,
        Effect.mapError(failure('update')),
      ),
    setRun: (machineId: string, runId: string) =>
      sql`UPDATE compute_machines SET run_id = ${runId} WHERE id = ${machineId}`.pipe(Effect.asVoid, Effect.mapError(failure('update'))),
    /** Applies one lifecycle event in a transaction; a rejected event (a replay) leaves the row as it was. */
    step: (machineId: string, event: LifecycleEvent, at: number) =>
      transaction(
        Effect.gen(function* () {
          const row = yield* rowOf(machineId)
          if (Option.isNone(row)) return yield* new MachineNotFound({ machineId })
          const next = MachineLifecycle.apply(row.value.lifecycle, event)
          if (!next.accepted) return { accepted: false, state: row.value.state }
          const view = next.view
          const final = MachineLifecycle.isFinal(view.state)
          yield* sql`UPDATE compute_machines SET
            lifecycle = ${next.persisted},
            state = ${view.state},
            handle = ${view.handle},
            worker_id = ${view.workerId},
            reason = ${view.reason},
            ready_at = ${view.state === 'ready' ? at : row.value.ready_at},
            last_used_at = ${view.state === 'ready' ? at : row.value.last_used_at},
            released_at = ${final ? at : row.value.released_at},
            cost_micros = ${final ? accrued(row.value.cost_rate, at - row.value.created_at) : row.value.cost_micros}
            WHERE id = ${machineId}`
          return { accepted: true, state: view.state }
        }),
      ).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError(error => (error._tag === 'MachineNotFound' || error._tag === 'ComputeFailure' ? error : failure('step')(error))),
      ),
    touch: (workerId: string, at: number) =>
      sql`UPDATE compute_machines SET last_used_at = ${at} WHERE worker_id = ${workerId} AND state = 'ready'`.pipe(
        Effect.asVoid,
        Effect.mapError(failure('touch')),
      ),
    markCostRecorded: (machineId: string) =>
      sql`UPDATE compute_machines SET cost_recorded = 1 WHERE id = ${machineId}`.pipe(Effect.asVoid, Effect.mapError(failure('update'))),
    list: (input: { readonly states?: ReadonlyArray<MachineState> | undefined; readonly provider?: string | undefined }, now: number) =>
      Effect.flatMap(sql`SELECT * FROM compute_machines ORDER BY created_at DESC, id`, decodeRows).pipe(
        Effect.mapError(failure('list')),
        Effect.map(rows =>
          rows
            .filter(
              row => (input.states === undefined || input.states.includes(row.state)) && (input.provider === undefined || row.provider === input.provider),
            )
            .map(row => toMachine(row, now)),
        ),
      ),
  }
})
