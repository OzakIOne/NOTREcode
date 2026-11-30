import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { CallerGrant } from '@maocode/kernel'
import { ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { fleetDrainCancel, fleetDrainMove, fleetDrainPlan, fleetDrainRetry, fleetDrainStatus, fleetUncordon } from '../src/contracts.ts'
import { makeCoordinator } from '../src/coordinator.ts'
import { fileMoveStore, moveRecord } from '../src/move-store.ts'
import { fleetEnroll, fleetPlugin } from '../src/index.ts'
import { runWorker } from '../src/worker.ts'
import { live, makeWorkspace } from './cluster.ts'

/**
 * A worker over a real loopback WebSocket plus a real `node` process: a loaded machine can spend over a second starting
 * one. The deadline bounds a hung run; it asserts nothing about speed.
 */
const deadline = 20_000

/**
 * One home lifetime: a coordinator, a kernel with the fleet plugin over `moveDir`, and the named workers enrolled.
 * Closing its scope is the crash — the coordinator, its sessions and its drive stop, and only `moveDir` survives.
 */
const lifetime = Effect.fn('fleet move lifetime')(function* (input: {
  readonly moveDir: string
  readonly workspaceRoot: string
  readonly workers: ReadonlyArray<string>
}) {
  const coordinator = yield* makeCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000 })
  const services = yield* Layer.build(Layer.mergeAll(Workspace.layer(input.workspaceRoot), ShellJobs.layer))
  const kernel = yield* makeKernel([toolsCorePlugin(), fleetPlugin({ coordinator, moveDir: input.moveDir })]).pipe(Effect.provideContext(services))
  const enrollment = yield* kernel.invoke(fleetEnroll, {})
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const homes = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-fleet-move-' })
  yield* Effect.forEach(
    input.workers,
    workerId =>
      Effect.forkScoped(
        Effect.scoped(runWorker({ url: enrollment.url, token: enrollment.token, workerId, homeDirectory: path.join(homes, workerId), slots: 1 })),
      ),
    { discard: true },
  )
  yield* coordinator.awaitWorkers(input.workers.length)
  return kernel
})

describe('a durable fleet drain that moves a workspace', () => {
  it.live(
    'moves the workspace to the target epoch, and a duplicate request answers the same drain instead of starting a second one',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const workspace = yield* makeWorkspace([])
          const moveDir = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-moves-' })
          const kernel = yield* lifetime({ moveDir, workspaceRoot: workspace.root, workers: ['worker-1', 'worker-2'] })
          const request = {
            workerId: 'worker-1',
            to: 'worker-2',
            confirm: true,
            requestId: 'move-1',
            workspaces: [{ workspace: workspace.root }],
          }

          const moved = yield* kernel.invoke(fleetDrainMove, request)
          assert.strictEqual(moved.phase, 'moved')
          assert.strictEqual(moved.items.length, 1)
          const item = moved.items[0]
          assert.isDefined(item)
          assert.strictEqual(item?.stage, 'resumed')
          assert.match(item?.fromEpoch ?? '', /^worker-1@/u, 'the workspace started on the source')
          assert.match(item?.toEpoch ?? '', /^worker-2@/u, 'the placement moved to the target')
          assert.isNotEmpty(item?.checkpointRef ?? '', 'a verified off-source checkpoint was committed before the placement')
          assert.isTrue(moved.cordoned, 'the source stays cordoned after a move')
          assert.isTrue(moved.safeToStop, 'nothing is running on the source, so the machine is safe to stop')

          const duplicate = yield* kernel.invoke(fleetDrainMove, request)
          assert.strictEqual(duplicate.drainId, moved.drainId, 'a duplicate request answers the same drain id')
          assert.strictEqual(duplicate.updatedAt, moved.updatedAt, 'the duplicate starts nothing: the record is untouched')
          assert.lengthOf((yield* kernel.invoke(fleetDrainStatus, {})).moves, 1, 'one record, not two')
        }),
      ),
    deadline,
  )

  it.live(
    'lets only one move win a workspace: a stale plan is blocked, the committed epoch stands, and the blocked item keeps the worker cordoned',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const workspace = yield* makeWorkspace([])
          const moveDir = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-moves-' })
          const kernel = yield* lifetime({ moveDir, workspaceRoot: workspace.root, workers: ['worker-1', 'worker-2'] })

          const winner = yield* kernel.invoke(fleetDrainMove, {
            workerId: 'worker-1',
            to: 'worker-2',
            confirm: true,
            requestId: 'move-1',
            workspaces: [{ workspace: workspace.root }],
          })
          const committed = winner.items[0]?.toEpoch ?? ''
          assert.match(committed, /^worker-2@/u)

          yield* kernel.invoke(fleetUncordon, { workerId: 'worker-1' })
          const stale = winner.items[0]?.fromEpoch ?? ''
          const loser = yield* kernel.invoke(fleetDrainMove, {
            workerId: 'worker-1',
            to: 'worker-2',
            confirm: true,
            requestId: 'move-2',
            workspaces: [{ workspace: workspace.root, fromEpoch: stale }],
          })
          assert.strictEqual(loser.phase, 'blocked', 'the stale plan cannot move a workspace that already moved')
          assert.strictEqual(loser.items[0]?.stage, 'blocked')
          assert.include(loser.items[0]?.reason ?? '', 'moved', 'the reason names what changed')
          assert.isFalse(loser.safeToStop, 'a blocked item never claims the machine is safe to stop')
          assert.isTrue((yield* kernel.invoke(fleetDrainPlan, { workerId: 'worker-1' })).cordoned, 'a blocked item keeps its worker cordoned')

          const status = yield* kernel.invoke(fleetDrainStatus, { drainId: loser.drainId })
          assert.strictEqual(status.moves[0]?.items[0]?.toEpoch ?? '', '', 'the loser granted nothing')
          const epoch = yield* Effect.gen(function* () {
            const store = yield* fileMoveStore({ directory: moveDir })
            return yield* store.placementEpoch(workspace.root)
          })
          assert.strictEqual(epoch, committed, 'the winner keeps the workspace')
        }),
      ),
    deadline,
  )

  it.live(
    'cancels a drain before the commit (source keeps its epoch) but never revives the source after it',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const workspace = yield* makeWorkspace([])
          const moveDir = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-moves-' })
          const kernel = yield* lifetime({ moveDir, workspaceRoot: workspace.root, workers: ['worker-1', 'worker-2'] })

          // No target: the drain parks the workspace and holds the cordon, which is the pre-commit cancel window.
          const drained = yield* kernel.invoke(fleetDrainMove, {
            workerId: 'worker-1',
            confirm: true,
            requestId: 'drain-only',
            workspaces: [{ workspace: workspace.root }],
          })
          assert.strictEqual(drained.phase, 'drained')
          assert.isTrue(drained.safeToStop)

          const cancelled = yield* kernel.invoke(fleetDrainCancel, { drainId: drained.drainId })
          assert.strictEqual(cancelled.phase, 'cancelled')
          assert.isFalse(cancelled.cordoned, 'a cancel before the commit lets the source work again')
          assert.include(cancelled.reason ?? '', 'before', 'the reason says where the cancel landed')
          const keptEpoch = yield* Effect.gen(function* () {
            const store = yield* fileMoveStore({ directory: moveDir })
            return yield* store.placementEpoch(workspace.root)
          })
          assert.isUndefined(keptEpoch, 'the source keeps the workspace: no placement was committed')

          const moved = yield* kernel.invoke(fleetDrainMove, {
            workerId: 'worker-1',
            to: 'worker-2',
            confirm: true,
            requestId: 'move-after-cancel',
            workspaces: [{ workspace: workspace.root }],
          })
          const toEpoch = moved.items[0]?.toEpoch ?? ''
          assert.match(toEpoch, /^worker-2@/u)

          const late = yield* kernel.invoke(fleetDrainCancel, { drainId: moved.drainId })
          assert.strictEqual(late.phase, 'cancelled')
          assert.include(late.reason ?? '', 'after', 'the reason says the commit already happened')
          assert.isTrue(late.cordoned, 'the source stays fenced: a late cancel cannot hand the workspace back')
          const afterEpoch = yield* Effect.gen(function* () {
            const store = yield* fileMoveStore({ directory: moveDir })
            return yield* store.placementEpoch(workspace.root)
          })
          assert.strictEqual(afterEpoch, toEpoch, 'the committed target keeps the workspace')
        }),
      ),
    deadline,
  )

  it.live(
    'reconciles a home restart at the commit/ack gap: the workspace is granted from the committed epoch only, and the missing source is never reactivated',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const workspace = yield* makeWorkspace([])
          const moveDir = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-moves-' })

          // The crash window: the placement CAS landed, the move record still says `exported`, and the home died there.
          const before = yield* Effect.scoped(
            Effect.gen(function* () {
              const store = yield* fileMoveStore({ directory: moveDir })
              const record = moveRecord({
                drainId: 'drain-gap',
                requestId: 'move-gap',
                owner: 'local',
                source: 'worker-1',
                target: 'worker-2',
                workspaces: [{ workspace: workspace.root, fromEpoch: 'worker-1@1' }],
                stage: 'exported',
                pendingEpoch: 'worker-2@7',
                now: 1,
              })
              yield* store.createRecord(record)
              yield* store.cordon('worker-1')
              assert.isTrue(yield* store.claimPlacement(workspace.root, 'worker-1@1', 'worker-2@7'), 'the CAS landed')
              return yield* store.read
            }),
          )
          assert.strictEqual(before.moves[0]?.items[0]?.stage, 'exported', 'the record never learned the CAS landed')

          // The restarted home has only the target connected: the source is gone and must stay un-granted.
          const kernel = yield* lifetime({ moveDir, workspaceRoot: workspace.root, workers: ['worker-2'] })
          const status = yield* kernel.invoke(fleetDrainStatus, { drainId: 'drain-gap' })
          const item = status.moves[0]?.items[0]
          assert.strictEqual(status.moves[0]?.phase, 'moved')
          assert.strictEqual(item?.stage, 'resumed')
          assert.strictEqual(item?.toEpoch, 'worker-2@7', 'the grant comes from the epoch the ledger committed')

          const epoch = yield* Effect.gen(function* () {
            const store = yield* fileMoveStore({ directory: moveDir })
            return yield* store.placementEpoch(workspace.root)
          })
          assert.strictEqual(epoch, 'worker-2@7')
        }),
      ),
    deadline,
  )

  it.live(
    'the placement commit itself rejects a second winner: a retried stale item is blocked and the committed epoch stands',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const workspace = yield* makeWorkspace([])
          const moveDir = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-moves-' })

          // The competing winner committed the workspace elsewhere before this drain's item reached its own commit.
          yield* Effect.scoped(
            Effect.gen(function* () {
              const store = yield* fileMoveStore({ directory: moveDir })
              const record = moveRecord({
                drainId: 'drain-stale',
                requestId: 'move-stale',
                owner: 'local',
                source: 'worker-1',
                target: 'worker-2',
                workspaces: [{ workspace: workspace.root, fromEpoch: 'worker-1@1' }],
                stage: 'blocked',
                now: 1,
              })
              yield* store.createRecord(record)
              assert.isTrue(yield* store.claimPlacement(workspace.root, 'worker-1@1', 'worker-3@5'), 'the other drain won')
            }),
          )

          const kernel = yield* lifetime({ moveDir, workspaceRoot: workspace.root, workers: ['worker-1', 'worker-2'] })
          const retried = yield* kernel.invoke(fleetDrainRetry, { drainId: 'drain-stale', workspace: workspace.root })
          assert.strictEqual(retried.phase, 'blocked', 'the lost commit leaves the item blocked, not moved')
          assert.strictEqual(retried.items[0]?.stage, 'blocked')
          assert.include(retried.items[0]?.reason ?? '', 'worker-3@5', 'the reason names the epoch that holds the workspace now')
          assert.isNull(retried.items[0]?.toEpoch, 'the loser granted nothing')

          const epoch = yield* Effect.gen(function* () {
            const store = yield* fileMoveStore({ directory: moveDir })
            return yield* store.placementEpoch(workspace.root)
          })
          assert.strictEqual(epoch, 'worker-3@5', 'one winner stands')
        }),
      ),
    deadline,
  )

  it.live(
    'denies a caller without the owner or per-thread grant before anything is cordoned or transferred, through a generic ops call too',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const workspace = yield* makeWorkspace([])
          const moveDir = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-moves-' })
          const kernel = yield* lifetime({ moveDir, workspaceRoot: workspace.root, workers: ['worker-1', 'worker-2'] })

          // A paired device granted the move itself but not the per-thread write authority a move decides for.
          const denied = yield* kernel
            .invoke(fleetDrainMove, {
              workerId: 'worker-1',
              to: 'worker-2',
              confirm: true,
              requestId: 'move-denied',
              workspaces: [{ workspace: workspace.root }],
            })
            .pipe(Effect.provideService(CallerGrant, new Set([fleetDrainMove.id])), Effect.flip)
          assert.strictEqual(denied._tag, 'OperationDenied', 'the guard refuses the call, not the implementation')
          const reason = denied._tag === 'OperationDenied' ? denied.reason : ''
          assert.include(reason, 'owner', 'the denial names the missing authority')

          assert.lengthOf((yield* kernel.invoke(fleetDrainStatus, {})).moves, 0, 'nothing was recorded')
          assert.isFalse((yield* kernel.invoke(fleetDrainPlan, { workerId: 'worker-1' })).cordoned, 'nothing was cordoned')
          const epoch = yield* Effect.gen(function* () {
            const store = yield* fileMoveStore({ directory: moveDir })
            return yield* store.placementEpoch(workspace.root)
          })
          assert.isUndefined(epoch, 'nothing was transferred')
        }),
      ),
    deadline,
  )
})
