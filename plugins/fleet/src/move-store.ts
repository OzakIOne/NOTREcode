import { Effect, FileSystem, Path, Schema, Semaphore } from 'effect'
import { type MoveRecord, MoveRecord as MoveRecordSchema, MoveRefused, type MoveStage } from './contracts.ts'

/**
 * The home's durable move ledger: one record per confirmed drain, the workspace placements it commits, and the workers
 * it holds cordoned. It is written before anything is acknowledged and read back on the next boot, so a home restart at
 * any gap resumes from what was recorded instead of guessing.
 *
 * One home process writes it (a drain is a home-side decision); the atomic rename under a single-writer lock is what
 * makes a crash land either on the old ledger or the new one. The placement table is the assignment authority: a grant
 * is read from it, never from a planned epoch.
 */
const MoveLedger = Schema.Struct({
  version: Schema.Literal(1),
  moves: Schema.Array(MoveRecordSchema),
  placements: Schema.Array(Schema.Struct({ workspace: Schema.String, epoch: Schema.String })),
  cordoned: Schema.Array(Schema.String),
})
const MoveLedgerJson = Schema.fromJsonString(MoveLedger)

export interface MoveLedgerShape {
  readonly moves: ReadonlyArray<MoveRecord>
  readonly placements: ReadonlyArray<{ readonly workspace: string; readonly epoch: string }>
  readonly cordoned: ReadonlyArray<string>
}

const emptyLedger: MoveLedgerShape = { moves: [], placements: [], cordoned: [] }

/** One workspace's start of a move: where it sits now, and how far the move already got when the record is rebuilt. */
export interface PlannedWorkspace {
  readonly workspace: string
  readonly fromEpoch: string
}

/**
 * The record a confirmed drain starts from, and the shape a home restart rebuilds: one item per workspace, none of them
 * past `stage` yet. Times are passed in so the caller owns the clock.
 */
export const moveRecord = (input: {
  readonly drainId: string
  readonly requestId: string
  readonly owner: string
  readonly source: string
  readonly target: string | null
  readonly workspaces: ReadonlyArray<PlannedWorkspace>
  readonly now: number
  readonly stage?: MoveStage
  readonly checkpointRef?: string | null
  readonly pendingEpoch?: string | null
}): MoveRecord => ({
  drainId: input.drainId,
  requestId: input.requestId,
  owner: input.owner,
  source: input.source,
  target: input.target,
  phase: 'active',
  items: input.workspaces.map(workspace => ({
    workspace: workspace.workspace,
    fromEpoch: workspace.fromEpoch,
    stage: input.stage ?? 'requested',
    pendingEpoch: input.pendingEpoch ?? null,
    toEpoch: null,
    checkpointRef: input.checkpointRef ?? null,
    reason: null,
    attempts: 1,
  })),
  cordoned: true,
  safeToStop: false,
  reason: null,
  createdAt: input.now,
  updatedAt: input.now,
})

export interface MoveStoreShape {
  readonly read: Effect.Effect<MoveLedgerShape, MoveRefused>
  readonly recordOf: (drainId: string) => Effect.Effect<MoveRecord | undefined, MoveRefused>
  /** Appends the record, or answers the one a previous call with the same request id already stored. */
  readonly createRecord: (record: MoveRecord) => Effect.Effect<MoveRecord, MoveRefused>
  readonly updateRecord: (drainId: string, change: (record: MoveRecord) => MoveRecord) => Effect.Effect<MoveRecord, MoveRefused>
  /** The placement compare-and-swap: true when this call committed the move, false when the workspace sits elsewhere. */
  readonly claimPlacement: (workspace: string, from: string, to: string) => Effect.Effect<boolean, MoveRefused>
  readonly placementEpoch: (workspace: string) => Effect.Effect<string | undefined, MoveRefused>
  readonly cordon: (workerId: string) => Effect.Effect<void, MoveRefused>
  readonly uncordon: (workerId: string) => Effect.Effect<void, MoveRefused>
  readonly isCordoned: (workerId: string) => Effect.Effect<boolean, MoveRefused>
}

const unreadable = (file: string, detail: string) =>
  new MoveRefused({
    message: `the move ledger ${file} could not be read: ${detail}`,
    hint: 'Restore the ledger from a backup or move it aside, then run `mao fleet drain --json` again; a blocked drain stays visible either way.',
  })

/**
 * The durable ledger for `directory`: a file replaced atomically on every change, so a crash lands on the old one. A
 * 1-permit semaphore serializes the read-modify-write of this process, which keeps the compare-and-swap honest: two
 * concurrent drains cannot both commit one workspace.
 */
export const fileMoveStore = Effect.fn('fleet move store')(function* (options: { readonly directory: string }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const lock = yield* Semaphore.make(1)
  const file = path.join(options.directory, 'moves.json')

  const readLedger: Effect.Effect<MoveLedgerShape, MoveRefused> = Effect.gen(function* () {
    if (!(yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false)))) return emptyLedger
    const text = yield* fs.readFileString(file).pipe(Effect.mapError(error => unreadable(file, error.message)))
    const decoded = Schema.decodeUnknownExit(MoveLedgerJson)(text)
    if (decoded._tag === 'Failure') return yield* unreadable(file, 'the file holds a format this version does not know')
    const ledger = decoded.value
    return { moves: ledger.moves, placements: ledger.placements, cordoned: ledger.cordoned } satisfies MoveLedgerShape
  })

  const writeLedger = (ledger: MoveLedgerShape) =>
    Effect.gen(function* () {
      yield* fs.makeDirectory(options.directory, { recursive: true }).pipe(Effect.mapError(error => unreadable(file, error.message)))
      const text = Schema.encodeSync(MoveLedgerJson)({
        version: 1,
        moves: [...ledger.moves],
        placements: [...ledger.placements],
        cordoned: [...ledger.cordoned],
      })
      const temporary = `${file}.tmp`
      yield* fs.writeFileString(temporary, text).pipe(Effect.mapError(error => unreadable(file, error.message)))
      yield* fs.rename(temporary, file).pipe(Effect.mapError(error => unreadable(file, error.message)))
    })

  const change = <A>(build: (ledger: MoveLedgerShape) => readonly [MoveLedgerShape, A]) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const [next, answer] = build(yield* readLedger)
        yield* writeLedger(next)
        return answer
      }),
    )

  const updateRecord = (drainId: string, alter: (record: MoveRecord) => MoveRecord) =>
    change(ledger => {
      const found = ledger.moves.find(move => move.drainId === drainId)
      if (found === undefined) return [ledger, undefined] as const
      const next = alter(found)
      return [{ ...ledger, moves: ledger.moves.map(move => (move.drainId === drainId ? next : move)) }, next] as const
    }).pipe(
      Effect.flatMap(record =>
        record === undefined
          ? Effect.fail(
              new MoveRefused({
                message: `no drain ${drainId} is recorded here`,
                hint: 'List the drains with `mao fleet drain --status`, then use the id it prints.',
              }),
            )
          : Effect.succeed(record),
      ),
    )

  return {
    read: readLedger,
    recordOf: (drainId: string) => Effect.map(readLedger, ledger => ledger.moves.find(move => move.drainId === drainId)),
    createRecord: (record: MoveRecord) =>
      change(ledger => {
        const existing = ledger.moves.find(move => move.drainId === record.drainId || move.requestId === record.requestId)
        if (existing !== undefined) return [ledger, existing] as const
        return [{ ...ledger, moves: [record, ...ledger.moves] }, record] as const
      }),
    updateRecord,
    claimPlacement: (workspace: string, from: string, to: string) =>
      change(ledger => {
        const found = ledger.placements.find(placement => placement.workspace === workspace)
        // Nobody committed this workspace yet, so the first claim wins; after that, only the epoch on record can move it.
        if (found !== undefined && found.epoch !== from) return [ledger, false] as const
        return [
          { ...ledger, placements: [...ledger.placements.filter(placement => placement.workspace !== workspace), { workspace, epoch: to }] },
          true,
        ] as const
      }),
    placementEpoch: (workspace: string) => Effect.map(readLedger, ledger => ledger.placements.find(placement => placement.workspace === workspace)?.epoch),
    cordon: (workerId: string) =>
      change(ledger => [ledger.cordoned.includes(workerId) ? ledger : { ...ledger, cordoned: [...ledger.cordoned, workerId] }, undefined] as const).pipe(
        Effect.asVoid,
      ),
    uncordon: (workerId: string) =>
      change(ledger => [{ ...ledger, cordoned: ledger.cordoned.filter(id => id !== workerId) }, undefined] as const).pipe(Effect.asVoid),
    isCordoned: (workerId: string) => Effect.map(readLedger, ledger => ledger.cordoned.includes(workerId)),
  } satisfies MoveStoreShape
})
