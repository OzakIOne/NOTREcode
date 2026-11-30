import { CurrentInvocation } from '@maocode/kernel'
import { Effect, FileSystem, Path, Ref, Schedule } from 'effect'
import type { Digest } from 'effect/crypto'
import { type MoveFailure, type MovePlan, type MoveRecord, MoveRefused, MoveUnknown, type MoveWorkspace } from './contracts.ts'
import type { Coordinator, WorkerInfo } from './coordinator.ts'
import { MoveMachine } from './move-machine.ts'

const { atStage, cancelMove, initialEpoch, nextEpoch, retryItem, settle } = MoveMachine
import { type MoveStoreShape, moveRecord } from './move-store.ts'
import { deniedDirectory, deniedFile, type Snapshot, takeSnapshot } from './snapshot.ts'

type MovePlatform = FileSystem.FileSystem | Path.Path | Digest.Digest

export interface MoveCoordinatorOptions {
  readonly store: MoveStoreShape
  readonly coordinator: Coordinator
  /** How long a confirmed drain waits for the source to reach a safe point before it reports the blocker. Default 10 s. */
  readonly parkTimeoutMs?: number | undefined
  /** The verified off-source checkpoint of one workspace; defaults to a content-addressed snapshot of its directory. */
  readonly snapshotOf?: ((workspace: string) => Effect.Effect<Snapshot, MoveRefused>) | undefined
  readonly now?: Effect.Effect<number> | undefined
}

export interface StartMoveInput {
  readonly workerId: string
  readonly to?: string | undefined
  readonly confirm?: boolean | undefined
  readonly requestId?: string | undefined
  readonly workspaces?: ReadonlyArray<MoveWorkspace> | undefined
  readonly timeoutMs?: number | undefined
}

export interface PreviewMoveInput {
  readonly workerId: string
  readonly to?: string | undefined
  readonly workspaces?: ReadonlyArray<MoveWorkspace> | undefined
}

/** Why a named target cannot take this drain, or `eligible` when it can. */
const targetRefusal = (input: {
  readonly to: string | undefined
  readonly workerId: string
  readonly target: WorkerInfo | undefined
  readonly source: WorkerInfo | undefined
  readonly cordoned: ReadonlyArray<string>
}) => {
  if (input.to === undefined) return 'no target named: this drain finishes what runs and holds the worker, it does not move work'
  if (input.to === input.workerId) return `${input.to} is the source: a workspace cannot move onto the worker it already runs on`
  if (input.target === undefined) return `${input.to} is not connected`
  if (input.cordoned.includes(input.to)) return `${input.to} is cordoned for its own drain`
  if (input.target.draining) return `${input.to} is draining`
  if (input.source === undefined) return `${input.workerId} is not connected, so nothing here can move`
  return 'eligible'
}

/** The one next step a preview names, in the user's words. */
const nextStep = (input: {
  readonly workerId: string
  readonly to: string | undefined
  readonly source: WorkerInfo | undefined
  readonly outstanding: number
  readonly targetEligible: boolean
  readonly targetReason: string
}) => {
  if (input.source === undefined) return `Join ${input.workerId} again (\`mao worker join\`), then preview the drain.`
  if (input.outstanding > 0)
    return `${input.outstanding} request(s) still run on ${input.workerId}; a confirmed drain waits for them to reach a safe point or reports them as blocked.`
  if (input.to !== undefined && !input.targetEligible) return `${input.targetReason}. Pick a connected, uncordoned worker with \`--to\`, then preview again.`
  return `Run \`mao fleet drain ${input.workerId}${input.to === undefined ? '' : ` --to ${input.to}`} --confirm\` to start it.`
}

/**
 * The home-side drain: preview, start, status, cancel, retry and uncordon over one durable ledger, plus the reconciliation
 * a restart runs. Stages run in the only safe order — park, commit a verified off-source checkpoint, compare-and-swap the
 * placement, then resume under the epoch that was committed — and every stage is written before the next one starts, so a
 * crash lands on a recorded transition instead of a guess.
 *
 * Nothing here starts work on a target: staging bytes is not permission to execute, and the resume is a placement grant.
 */
export const makeMoveCoordinator = Effect.fn('fleet move-coordinator')(function* (options: MoveCoordinatorOptions) {
  const services = yield* Effect.context<MovePlatform>()
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const store = options.store
  const coordinator = options.coordinator
  const parkTimeoutMs = options.parkTimeoutMs ?? 10_000
  const now = options.now ?? Effect.sync(() => Date.now())
  const counter = yield* Ref.make(0)

  const nextId = (prefix: string) =>
    Effect.gen(function* () {
      const at = yield* now
      const count = yield* Ref.updateAndGet(counter, value => value + 1)
      return `${prefix}-${at}-${count}`
    })

  const owner = Effect.map(CurrentInvocation, invocation => invocation.participant.id)

  const snapshotOf =
    options.snapshotOf ??
    ((workspace: string) =>
      takeSnapshot(workspace).pipe(
        Effect.provide(services),
        Effect.mapError(
          error =>
            new MoveRefused({
              message: `${error.path}: ${error.message}`,
              hint: error.hint,
            }),
        ),
      ))

  /** Bytes a transfer would carry, counted the way a snapshot counts them, without hashing anything. */
  const directoryBytes = (root: string): Effect.Effect<number> => {
    const total = (directory: string): Effect.Effect<number> =>
      Effect.gen(function* () {
        const entries = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
        let bytes = 0
        for (const name of entries) {
          if (deniedFile(name) || deniedDirectory(name)) continue
          const full = path.join(directory, name)
          const info = yield* fs.stat(full).pipe(Effect.orElseSucceed(() => undefined))
          if (info === undefined) continue
          if (info.type === 'Directory') bytes += yield* total(full)
          else if (info.type === 'File') bytes += Number(info.size)
        }
        return bytes
      })
    return total(root).pipe(Effect.orElseSucceed(() => 0))
  }

  const liveWorkers = coordinator.liveWorkers
  const findWorker = (workerId: string): Effect.Effect<WorkerInfo | undefined> =>
    Effect.map(liveWorkers, workers => workers.find(worker => worker.id === workerId))

  const refused = (message: string, hint: string) => new MoveRefused({ message, hint })

  /** Waits for the source's in-flight requests and streams to settle, bounded: the deadline reports the blocker. */
  const park = (workerId: string, timeoutMs: number): Effect.Effect<boolean> =>
    Effect.suspend(() => Effect.succeed(coordinator.outstanding(workerId) === 0)).pipe(
      Effect.repeat({ until: (idle: boolean) => idle, schedule: Schedule.spaced('20 millis') }),
      Effect.timeoutOption(timeoutMs),
      Effect.map(idle => idle._tag === 'Some'),
    )

  /** Writes one record as the ledger's truth: phase and `safeToStop` recomputed from its items and the source's load. */
  const save = (record: MoveRecord) =>
    Effect.gen(function* () {
      const at = yield* now
      const settled = settle(record, { outstanding: coordinator.outstanding(record.source), now: at })
      return yield* store.updateRecord(record.drainId, () => settled)
    })

  const planFor = (input: PreviewMoveInput): Effect.Effect<MovePlan, MoveFailure> =>
    Effect.gen(function* () {
      const ledger = yield* store.read
      const source = yield* findWorker(input.workerId)
      const outstanding = coordinator.outstanding(input.workerId)
      const cordoned = ledger.cordoned.includes(input.workerId)
      const target = input.to === undefined ? undefined : yield* findWorker(input.to)
      const targetReason = targetRefusal({ to: input.to, workerId: input.workerId, target, source, cordoned: ledger.cordoned })
      const targetEligible = targetReason === 'eligible'

      const movable: Array<{ readonly workspace: string; readonly epoch: string | null }> = []
      const blocked: Array<{ readonly workspace: string; readonly reason: string }> = []
      for (const workspace of input.workspaces ?? []) {
        const held = ledger.moves.find(move => move.phase === 'active' || move.phase === 'blocked')?.items.some(item => item.workspace === workspace.workspace)
        const epoch = ledger.placements.find(placement => placement.workspace === workspace.workspace)?.epoch
        if (held === true) blocked.push({ workspace: workspace.workspace, reason: 'another drain already holds this workspace' })
        else if (workspace.fromEpoch !== undefined && epoch !== undefined && epoch !== workspace.fromEpoch)
          blocked.push({ workspace: workspace.workspace, reason: `the placement moved to ${epoch}` })
        else movable.push({ workspace: workspace.workspace, epoch: epoch ?? null })
      }

      const estimatedTransferBytes = targetEligible
        ? (yield* Effect.forEach(movable, entry => directoryBytes(entry.workspace))).reduce((total, bytes) => total + bytes, 0)
        : 0

      return {
        workerId: input.workerId,
        to: input.to ?? null,
        targetEligible,
        targetReason,
        cordoned,
        outstanding,
        movable,
        blocked,
        estimatedTransferBytes,
        next: nextStep({ workerId: input.workerId, to: input.to, source, outstanding, targetEligible, targetReason }),
      } satisfies MovePlan
    })

  /**
   * One workspace's remaining stages. A targetless drain only parks; a move exports a verified checkpoint, stages it on the
   * target, commits the placement once under the CAS, and only then resumes. A failure always lands the item in `blocked`
   * with the reason, never in a state that claims the workspace moved.
   */
  const advance = (record: MoveRecord, workspace: string): Effect.Effect<MoveRecord, MoveFailure> =>
    Effect.gen(function* () {
      const item = record.items.find(candidate => candidate.workspace === workspace)
      if (item === undefined) return record
      if (record.target === null) return yield* save(atStage(record, workspace, 'parked'))
      const target = record.target

      const snapshot = yield* snapshotOf(workspace)
      const toEpoch = nextEpoch(item.fromEpoch, target)
      // The checkpoint is committed off-source, and the epoch this item is about to claim is recorded, before anything is
      // allowed to move: a restart can then tell its own landed commit from another placement holding the workspace.
      const exported = yield* save(atStage(record, workspace, 'exported', { checkpointRef: snapshot.id, pendingEpoch: toEpoch }))
      const staged = yield* coordinator.syncSnapshot(target, snapshot).pipe(Effect.match({ onFailure: error => error, onSuccess: () => undefined }))
      if (staged !== undefined)
        return yield* save(
          atStage(exported, workspace, 'blocked', {
            reason: `${target} could not stage the checkpoint: ${staged._tag === 'LeaseExpired' ? `${staged.workerId} stopped heartbeating` : staged.message}`,
          }),
        )

      if (!(yield* store.claimPlacement(workspace, item.fromEpoch, toEpoch))) {
        const actual = yield* store.placementEpoch(workspace)
        return yield* save(
          atStage(exported, workspace, 'blocked', {
            reason: `the workspace placement already moved to ${actual ?? 'another worker'}; start a new drain from there`,
          }),
        )
      }
      const committed = yield* save(atStage(exported, workspace, 'committed', { toEpoch, pendingEpoch: null }))
      if ((yield* findWorker(target)) === undefined)
        return yield* save(
          atStage(committed, workspace, 'committed', {
            toEpoch,
            reason: `${target} disconnected before the resume; the placement is committed, so retry resumes it there`,
          }),
        )
      return yield* save(atStage(committed, workspace, 'resumed', { toEpoch, pendingEpoch: null }))
    })

  const start = (input: StartMoveInput): Effect.Effect<MoveRecord, MoveFailure> =>
    Effect.gen(function* () {
      const caller = yield* owner
      if (input.confirm !== true)
        return yield* refused(
          `draining ${input.workerId} changes where work runs`,
          'Preview it with `fleet.drainPlan` (or `mao fleet drain <worker>`), then repeat the same call with `confirm: true`.',
        )
      const requestId = input.requestId ?? (yield* nextId('move'))
      const ledger = yield* store.read
      const sameKey = ledger.moves.find(move => move.requestId === requestId)
      if (sameKey !== undefined) {
        if (sameKey.source !== input.workerId || (sameKey.target ?? undefined) !== input.to)
          return yield* refused(
            `request ${requestId} already names a drain of ${sameKey.source} to ${sameKey.target ?? 'no target'}`,
            `Repeat the original call exactly to read that drain, or start a different one with a fresh requestId.`,
          )
        return sameKey
      }
      if ((yield* findWorker(input.workerId)) === undefined)
        return yield* refused(
          `worker ${input.workerId} is not connected`,
          'Join it again with `mao worker join` and a fresh `mao fleet enroll` token, then preview the drain.',
        )
      if (input.to !== undefined) {
        const target = yield* findWorker(input.to)
        if (input.to === input.workerId)
          return yield* refused(`${input.to} is the source`, 'Name a different `--to` worker, or omit it to finish and hold the source.')
        if (target === undefined)
          return yield* refused(`${input.to} is not connected`, 'Connect the target worker first, or preview with `fleet.drainPlan` to see who is.')
        if (ledger.cordoned.includes(input.to))
          return yield* refused(`${input.to} is cordoned for its own drain`, 'Finish or cancel that drain, or move this work somewhere else.')
        if (target.draining) return yield* refused(`${input.to} is draining`, 'Wait for it to rejoin, or name another worker.')
      }

      const at = yield* now
      const planned = (input.workspaces ?? []).map(workspace => ({ workspace: workspace.workspace, fromEpoch: workspace.fromEpoch }))
      const currentEpochs = new Map(
        (input.workspaces ?? []).map(workspace => [
          workspace.workspace,
          ledger.placements.find(placement => placement.workspace === workspace.workspace)?.epoch,
        ]),
      )
      const record = moveRecord({
        drainId: yield* nextId('drain'),
        requestId,
        owner: caller,
        source: input.workerId,
        target: input.to ?? null,
        workspaces: (input.workspaces ?? []).map(workspace => ({
          workspace: workspace.workspace,
          fromEpoch: initialEpoch(input.workerId, currentEpochs.get(workspace.workspace)),
        })),
        now: at,
      })
      const stored = yield* store.createRecord(record)
      // A duplicate request that raced this one is already recorded: answer it without cordoning or transferring again.
      if (stored.drainId !== record.drainId) return stored

      yield* store.cordon(input.workerId)
      const parked = yield* park(input.workerId, input.timeoutMs ?? parkTimeoutMs)
      let current = stored
      if (!parked) {
        const outstanding = coordinator.outstanding(input.workerId)
        const reason = `${outstanding} request(s) still run on ${input.workerId}; the drain stops them at their next safe point instead of killing them`
        current = yield* save({
          ...stored,
          items: stored.items.map(item => ({ ...item, stage: 'blocked' as const, reason })),
        })
        return current
      }

      current = yield* save(stored)
      for (const plannedWorkspace of planned) {
        const item = current.items.find(candidate => candidate.workspace === plannedWorkspace.workspace)
        if (item === undefined) continue
        const currentEpoch = currentEpochs.get(plannedWorkspace.workspace)
        if (plannedWorkspace.fromEpoch !== undefined && currentEpoch !== undefined && currentEpoch !== plannedWorkspace.fromEpoch) {
          // The plan was previewed before somebody else moved the workspace: block it instead of moving it twice.
          current = yield* save(
            atStage(current, plannedWorkspace.workspace, 'blocked', {
              reason: `the workspace placement already moved to ${currentEpoch}; start a new drain from there`,
            }),
          )
          continue
        }
        // A checkpoint that cannot be taken (an unreadable workspace, the installation home) blocks this workspace alone:
        // the worker stays cordoned and the drain keeps its other items.
        current = yield* advance(current, plannedWorkspace.workspace).pipe(
          Effect.catchTag('MoveRefused', error => save(atStage(current, plannedWorkspace.workspace, 'blocked', { reason: `${error.message}; ${error.hint}` }))),
        )
      }
      return current
    })

  const status = (drainId?: string): Effect.Effect<{ readonly moves: ReadonlyArray<MoveRecord> }, MoveFailure> =>
    Effect.gen(function* () {
      const ledger = yield* store.read
      if (drainId === undefined) return { moves: ledger.moves }
      const found = ledger.moves.find(move => move.drainId === drainId)
      if (found === undefined) return yield* new MoveUnknown({ drainId, hint: 'List the drains this home holds with `mao fleet drain --status`.' })
      return { moves: [found] }
    })

  const cancel = (drainId: string): Effect.Effect<MoveRecord, MoveFailure> =>
    Effect.gen(function* () {
      const record = yield* store.recordOf(drainId)
      if (record === undefined) return yield* new MoveUnknown({ drainId, hint: 'List the drains this home holds with `mao fleet drain --status`.' })
      const { record: cancelled, afterCommit } = cancelMove(record, yield* now)
      const saved = yield* store.updateRecord(drainId, () => ({ ...cancelled, cordoned: afterCommit }))
      // Only a cancel that landed before the commit gives the source its work back; after it, the source stays fenced.
      if (!afterCommit) yield* store.uncordon(record.source)
      return saved
    })

  const retry = (drainId: string, workspace: string): Effect.Effect<MoveRecord, MoveFailure> =>
    Effect.gen(function* () {
      const record = yield* store.recordOf(drainId)
      if (record === undefined) return yield* new MoveUnknown({ drainId, hint: 'List the drains this home holds with `mao fleet drain --status`.' })
      const retried = retryItem(record, workspace, yield* now)
      if (retried === undefined)
        return yield* refused(
          `no blocked workspace ${workspace} on drain ${drainId}`,
          'A workspace that already moved takes a new drain from its committed worker; `mao fleet drain --status` lists what is blocked.',
        )
      const stored = yield* store.updateRecord(drainId, () => retried)
      return yield* advance(yield* save(stored), workspace)
    })

  const uncordon = (workerId: string): Effect.Effect<{ readonly workerId: string; readonly cordoned: boolean }, MoveFailure> =>
    Effect.gen(function* () {
      const ledger = yield* store.read
      const holding = ledger.moves.find(move => move.source === workerId && (move.phase === 'active' || move.phase === 'blocked'))
      if (holding !== undefined)
        return yield* refused(
          `${workerId} is cordoned by drain ${holding.drainId} (${holding.phase})`,
          `Finish it, cancel it (\`mao fleet drain --cancel ${holding.drainId}\`), or retry the blocked workspace it names; then uncordon ${workerId}.`,
        )
      yield* store.uncordon(workerId)
      return { workerId, cordoned: false }
    })

  /**
   * What a restart runs before anything new is accepted: every recorded transition is finished from the ledger, and a
   * workspace the CAS already committed is adopted from its committed epoch — never from the planned one, and never by
   * giving the source its work back. Stages that would need the source are skipped: an unreachable source is fenced, not
   * verified clean.
   */
  const reconcile: Effect.Effect<ReadonlyArray<MoveRecord>, MoveFailure> = Effect.gen(function* () {
    const ledger = yield* store.read
    const reconciled: Array<MoveRecord> = []
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- each record's writes are ordered: the next read must see the previous one
    for (const record of ledger.moves) {
      if (record.phase !== 'active' && record.phase !== 'blocked') continue
      if (record.target === null) continue
      const target = record.target
      const targetLive = (yield* findWorker(target)) !== undefined
      const away = `${target} is not connected; the placement is committed and the work resumes when it rejoins`
      let current = record
      for (const item of record.items) {
        const committedEpoch = yield* store.placementEpoch(item.workspace)
        if (item.toEpoch !== null) {
          // The commit is recorded: resume from it. Whether the target is connected right now is not the grant.
          current = atStage(current, item.workspace, 'resumed', { toEpoch: item.toEpoch, pendingEpoch: null, reason: targetLive ? null : away })
        } else if (item.pendingEpoch !== null && committedEpoch === item.pendingEpoch) {
          // The commit landed before the ack: adopt the epoch the ledger holds, and nothing about the source changes.
          current = atStage(current, item.workspace, 'resumed', { toEpoch: committedEpoch, pendingEpoch: null, reason: targetLive ? null : away })
        } else {
          // The commit never landed (or another placement holds the workspace): stay visible and cordoned, never adopt it.
          current = atStage(current, item.workspace, 'blocked', {
            reason:
              committedEpoch === undefined
                ? 'the checkpoint was recorded before the restart and the placement was never committed; retry this workspace to stage it again'
                : `the placement is now ${committedEpoch}, not the epoch this drain was about to claim; start a new drain from there`,
          })
        }
      }
      const saved = yield* save(current)
      reconciled.push(saved)
    }
    return reconciled
  })

  return {
    preview: planFor,
    start,
    status,
    cancel,
    retry,
    uncordon,
    reconcile,
    /** Failed open is failed closed: a ledger that cannot be read keeps every worker cordoned. */
    cordonedWorkers: Effect.map(store.read, ledger => ledger.cordoned).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => [])),
  } satisfies MoveCoordinatorShape
})

interface MoveCoordinatorShape {
  readonly preview: (input: PreviewMoveInput) => Effect.Effect<MovePlan, MoveFailure>
  readonly start: (input: StartMoveInput) => Effect.Effect<MoveRecord, MoveFailure>
  readonly status: (drainId?: string) => Effect.Effect<{ readonly moves: ReadonlyArray<MoveRecord> }, MoveFailure>
  readonly cancel: (drainId: string) => Effect.Effect<MoveRecord, MoveFailure>
  readonly retry: (drainId: string, workspace: string) => Effect.Effect<MoveRecord, MoveFailure>
  readonly uncordon: (workerId: string) => Effect.Effect<{ readonly workerId: string; readonly cordoned: boolean }, MoveFailure>
  readonly reconcile: Effect.Effect<ReadonlyArray<MoveRecord>, MoveFailure>
  readonly cordonedWorkers: Effect.Effect<ReadonlyArray<string>>
}
