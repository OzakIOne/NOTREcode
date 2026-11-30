import { CallerGrant, CallerOwner, contribute, definePlugin, invoke, type InvokeError, Kernel, Verdict, whenLoaded } from '@maocode/kernel'
import { type Exposure, exposeTools } from '@maocode/mcp/contracts'
import { activity, type RunScope, runKind } from '@maocode/runs/authoring'
import { runsGet, runsStart } from '@maocode/runs/contracts'
import { workspaceRoot } from '@maocode/tools-core/contracts'
import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import { Effect, FileSystem, Layer, Option, Path, Schema, Stream } from 'effect'
import type { Digest } from 'effect/crypto'
import type { ChildProcessSpawner } from 'effect/process'
import {
  type CommandPlacement,
  type CommandResult,
  type CostModel,
  fleetAcquire,
  fleetAwaitWorker,
  fleetDrain,
  fleetDrainCancel,
  fleetDrainMove,
  fleetDrainPlan,
  fleetDrainRetry,
  fleetDrainStatus,
  fleetEnroll,
  fleetExec,
  type FleetExecEvent,
  type FleetExecInput,
  FleetFailure,
  fleetRun,
  type FleetRunInput,
  fleetUncordon,
  fleetWorkers,
  moveThreadWriteOperation,
  NoSuchWorker,
  Placement,
  PlacementFailed,
  TestResult,
  TestsInput,
  TestsRunOutput,
  testsPlan,
  testsRun,
} from './contracts.ts'
import { fileMoveStore } from './move-store.ts'
import { makeMoveCoordinator } from './move-coordinator.ts'
import { moveExposures } from './move-exposures.ts'
import { defaultCostModel } from './contracts.ts'
import { type Coordinator, hasLabels, type LeaseExpired, makeCoordinator, streamsUnsupported, type WorkerInfo, type WorkerUnavailable } from './coordinator.ts'
import { type AppliedEdits, applyEdits } from './apply-edits.ts'
import { PlacementPlanner } from './planner.ts'
import { commandOutputLimit, runProcess, runTestFile } from './run-process.ts'
import { runSharded, type ShardStep } from './run-sharded.ts'
import { emptySnapshot, type Snapshot, SnapshotFailed, takeSnapshot } from './snapshot.ts'

type PlatformServices = FileSystem.FileSystem | Path.Path | Digest.Digest | ChildProcessSpawner.ChildProcessSpawner

export interface FleetOptions {
  /** The coordinator this plugin serves. Build it in the runtime's scope with `makeCoordinator`. */
  readonly coordinator: Coordinator
  /** Overrides the calibrated cost model (`defaultCostModel`). */
  readonly costModel?: CostModel | undefined
  /** Tool a worker must advertise to receive shards and commands. Default `node`. */
  readonly requiredTool?: string | undefined
  /** Default lifetime of a `fleet.enroll` token. Default one minute. */
  readonly tokenTtlMs?: number | undefined
  /** Default timeout of a `fleet.run` command. Default two minutes. */
  readonly commandTimeoutMs?: number | undefined
  /** Optional file inventory for an isolated coordinator dedicated to one workspace. */
  readonly snapshotFiles?: ReadonlyArray<string> | undefined
  /** Refuse a workspace snapshot above this many MB before any upload, naming its largest files. Unset carries no cap. */
  readonly maxSnapshotMb?: number | undefined
  /** Refuse one file above this many MB the same way. Unset carries no cap. */
  readonly maxFileMb?: number | undefined
  /**
   * Where the durable drain ledger lives. Unset keeps it in a temporary directory owned by this generation, so a plugin
   * reload keeps its drains but a process restart forgets them: point this at the installation's data directory to
   * reconcile a move across a restart.
   */
  readonly moveDir?: string | undefined
  /** How long a confirmed drain waits for the source to reach a safe point before it reports the blocker. Default 10 s. */
  readonly parkTimeoutMs?: number | undefined
}

export interface HostedFleetOptions extends Omit<FleetOptions, 'coordinator'> {
  /** Where the coordinator listens for workers. Default `127.0.0.1` and a free port (`fleet.enroll` reports the url). */
  readonly listen?: { readonly host?: string; readonly port?: number } | undefined
  /** A worker silent this long loses its lease and its work is rescheduled. Default 10 s. */
  readonly leaseTtlMs?: number | undefined
  /** How often a worker heartbeats. Default 1 s; keep it at least 4x under the lease. */
  readonly heartbeatMs?: number | undefined
  /** WebSocket frame cap for snapshot blobs. Default 256 MiB. */
  readonly maxPayloadBytes?: number | undefined
}

/** The run kind `tests.run` becomes when the runs plugin is loaded: plan and every shard are journaled activities. */
const testsRunKind = 'tests.run'

const encodeTestsInput = Schema.encodeUnknownEffect(Schema.toCodecJson(TestsInput))
const decodeTestsRunOutput = Schema.decodeUnknownEffect(Schema.toCodecJson(TestsRunOutput))

const workerFailure = (error: LeaseExpired | WorkerUnavailable | SnapshotFailed) =>
  new FleetFailure({
    message:
      error._tag === 'LeaseExpired'
        ? `${error.workerId} stopped heartbeating; its lease expired`
        : error._tag === 'SnapshotFailed'
          ? `${error.path}: ${error.message}`
          : `${error.workerId}: ${error.message}`,
    hint:
      error._tag === 'SnapshotFailed'
        ? error.hint
        : error._tag === 'WorkerUnavailable'
          ? error.hint
          : 'Check `fleet.workers`; the worker may have left. Enroll a new one with `fleet.enroll`, or pass `placement: "local"` to run here.',
  })

const summaryOf = (worker: WorkerInfo) => ({
  id: worker.id,
  cpus: worker.capabilities.cpus,
  slots: worker.capabilities.slots,
  tools: worker.capabilities.tools,
  platform: worker.capabilities.platform,
  cachedBlobs: worker.cachedBlobs.size,
  labels: worker.capabilities.labels ?? [],
  outstanding: worker.outstanding,
  draining: worker.draining,
})

/**
 * Every channel: agent tool, MCP tool, `mao` command and palette action, each with a text rendering. The await/drain/
 * acquire seams stay internal: they exist for plugins (compute) that manage worker lifetimes.
 */
const fleetExposures: ReadonlyArray<Exposure> = [
  {
    _tag: 'Tool',
    operation: fleetWorkers.id,
    render: {
      _tag: 'Table',
      columns: [
        { label: 'worker', value: '{id}' },
        { label: 'slots', value: '{slots}' },
        { label: 'tools', value: '{tools|join:,}' },
        { label: 'labels', value: '{labels|join:,|default:-}' },
        { label: 'busy', value: '{outstanding}{draining|yes: draining}' },
      ],
      empty: 'no workers connected; `mao fleet enroll` prints the join command for another machine',
    },
  },
  {
    _tag: 'Tool',
    operation: fleetEnroll.id,
    render: { _tag: 'Text', lines: ['mao worker join {url} --token {token}', { status: 'valid for {expiresInMs} ms' }] },
  },
  {
    _tag: 'Tool',
    operation: fleetRun.id,
    render: {
      _tag: 'Text',
      lines: [
        { status: '{placement.chosen} ({placement.reason}): {placement.summary}' },
        '{result.stdout|chomp}',
        { status: 'exit {result.exitCode|default:signal} on {result.ranOn} in {result.durationMs|fixed:0} ms' },
      ],
    },
  },
  { _tag: 'Tool', operation: testsPlan.id },
  { _tag: 'Tool', operation: testsRun.id },
  { _tag: 'Internal', operation: fleetAwaitWorker.id, reason: 'seam for plugins that start workers (compute waits for its machine to join)' },
  { _tag: 'Internal', operation: fleetDrain.id, reason: 'seam for plugins that stop workers; compute.release is the user-facing path' },
  { _tag: 'Internal', operation: fleetAcquire.id, reason: 'on-demand seam fleet.run calls; compute.provision is the user-facing path' },
  { _tag: 'Internal', operation: fleetExec.id, reason: 'agent-runtimes streams a remote turn through it; arbitrary programs are not exposed to clients' },
]

/** A relative command working directory; `undefined` when it could escape the workspace. */
const normalizeCwd = (cwd: string) => {
  if (cwd.startsWith('/')) return undefined
  const parts = cwd.split('/').filter(part => part !== '' && part !== '.')
  if (parts.some(part => part === '..')) return undefined
  return parts.length === 0 ? '.' : parts.join('/')
}

/** The operations this plugin provides; a runtime exposes these ids when it hosts the coordinator. */
export const fleetOperations = [
  fleetEnroll,
  fleetWorkers,
  testsPlan,
  testsRun,
  fleetRun,
  fleetAwaitWorker,
  fleetDrain,
  fleetAcquire,
  fleetExec,
  fleetDrainPlan,
  fleetDrainMove,
  fleetDrainStatus,
  fleetDrainCancel,
  fleetDrainRetry,
  fleetUncordon,
] as const

/** What a runtime serves to clients: the await/drain/acquire seams stay in-process (they start, stop and pay for workers), and `fleet.exec` is the in-process seam `agent-runtimes` streams a remote turn through. */
export const fleetOperationIds: ReadonlyArray<string> = [
  fleetEnroll,
  fleetWorkers,
  testsPlan,
  testsRun,
  fleetRun,
  fleetDrainPlan,
  fleetDrainMove,
  fleetDrainStatus,
  fleetDrainCancel,
  fleetDrainRetry,
  fleetUncordon,
].map(operation => operation.id)

/**
 * Remote work: workers dial out and enroll with a short-lived token, advertise capabilities, receive content-addressed
 * workspace snapshots and run test files or commands under a lease. `tests.plan`, `tests.run` and `fleet.run` get their
 * placement through operations, so another plugin can replace the cost model or observe placement without touching the runner.
 */
export const fleetPlugin = (options: FleetOptions) =>
  definePlugin({
    id: 'fleet',
    version: '1.0.0',
    operations: fleetOperations,
    setup: Effect.gen(function* () {
      const services = yield* Effect.context<PlatformServices>()
      const platformPath = yield* Path.Path
      const coordinator = options.coordinator
      const model = options.costModel ?? defaultCostModel
      const requiredTool = options.requiredTool ?? 'node'
      const tokenTtlMs = options.tokenTtlMs ?? 60_000
      const commandTimeoutMs = options.commandTimeoutMs ?? 120_000
      const megabytes = 1024 * 1024
      // Transfer caps: unset means no cap, so a workspace that ships today keeps shipping.
      const snapshotCapBytes = options.maxSnapshotMb === undefined ? undefined : Math.round(options.maxSnapshotMb * megabytes)
      const fileCapBytes = options.maxFileMb === undefined ? undefined : Math.round(options.maxFileMb * megabytes)
      // Planning hashes the workspace; tests.run reuses that snapshot instead of hashing twice.
      const snapshots = new Map<string, Snapshot>()
      const remember = (snapshot: Snapshot) => {
        if (snapshots.size >= 4) snapshots.clear()
        snapshots.set(snapshot.id, snapshot)
      }
      const rootOf = (input: { readonly workspace?: string | undefined }) =>
        input.workspace === undefined ? Effect.map(invoke(workspaceRoot, {}), result => result.root) : Effect.succeed(input.workspace)
      const snapshotOf = (root: string) =>
        takeSnapshot(root, { files: options.snapshotFiles, maxBytes: snapshotCapBytes, maxFileBytes: fileCapBytes }).pipe(
          Effect.provide(services),
          Effect.mapError(error => new PlacementFailed({ message: `${error.path}: ${error.message}`, hint: error.hint })),
          Effect.map(snapshot => {
            remember(snapshot)
            return snapshot
          }),
        )
      /** A command ships a snapshot only when it names a workspace: the coordinator's cwd may hold the installation. */
      const commandSnapshot = (input: { readonly workspace?: string | undefined }) =>
        input.workspace === undefined ? Effect.succeed(emptySnapshot) : snapshotOf(input.workspace)
      // The drain ledger and the drain itself: durable records that outlive a generation, and the cordon every pick reads.
      const moveFs = yield* FileSystem.FileSystem
      const moveDir = options.moveDir ?? (yield* moveFs.makeTempDirectoryScoped({ prefix: 'maocode-fleet-moves-' }))
      const moves = yield* makeMoveCoordinator({
        store: yield* fileMoveStore({ directory: moveDir }),
        coordinator,
        ...(options.parkTimeoutMs === undefined ? {} : { parkTimeoutMs: options.parkTimeoutMs }),
      })
      // A restart reconciles what was recorded before anything new is accepted; a failure keeps the cordons in place.
      yield* Effect.ignore(moves.reconcile)
      const cordonedWorkers = moves.cordonedWorkers
      const eligibleWorkers = Effect.gen(function* () {
        const live = yield* coordinator.liveWorkers
        const cordoned = yield* cordonedWorkers
        return live.filter(worker => worker.capabilities.tools.includes(requiredTool) && worker.capabilities.slots > 0 && !cordoned.includes(worker.id))
      })

      const plan = Effect.fn('fleet tests-plan')(function* (input: TestsInput) {
        const mode = input.placement ?? 'auto'
        const live = yield* eligibleWorkers
        const workers = live.map(worker => ({ id: worker.id, slots: worker.capabilities.slots, tools: worker.capabilities.tools }))
        const localMs = PlacementPlanner.estimateLocalMs({ files: input.files, slots: input.localSlots, model })
        const remoteFloorMs = workers.length === 0 ? undefined : PlacementPlanner.estimateRemoteFloorMs({ files: input.files, workers, model })
        const local = { totalMs: localMs, slots: input.localSlots }
        const early = PlacementPlanner.earlyDecision({ mode, localMs, workerCount: workers.length, requiredTool, remoteFloorMs })
        if (early !== undefined) return { local, costModel: model, chosen: early.chosen, reason: early.reason, summary: early.summary, remoteFloorMs }
        if (workers.length === 0)
          return yield* new PlacementFailed({
            message: `caller asked for worker placement, but no connected worker advertises ${requiredTool}`,
            hint: 'Enroll one with fleet.enroll, then run `mao worker join <url> --token <token>` on the other machine; or ask for local placement.',
          })

        const snapshot = yield* snapshotOf(yield* rootOf(input))
        const remote = PlacementPlanner.estimateRemote({
          files: input.files,
          workers,
          missingBytes: workerId => coordinator.missingBytes(workerId, snapshot),
          snapshotHashMs: snapshot.hashMs,
          model,
        })
        const decision = PlacementPlanner.compare({ mode, localMs, remote })
        return {
          local,
          costModel: model,
          remote,
          remoteFloorMs,
          snapshotId: snapshot.id,
          chosen: decision.chosen,
          reason: decision.reason,
          summary: decision.summary,
        }
      })

      const runLocally = (root: string, input: TestsInput) => (paths: ReadonlyArray<string>) =>
        Effect.forEach(paths, file => runTestFile({ directory: root, path: file, ranOn: 'local' }), { concurrency: input.localSlots }).pipe(
          Effect.provide(services),
        )

      const replacements = Effect.map(eligibleWorkers, workers => workers.map(worker => worker.id))

      /** Runs a planned test list; `step` journals each shard when a durable run drives it. */
      const execute = Effect.fn('fleet tests-execute')(function* <E = never, R = never>(input: TestsInput, placement: Placement, step?: ShardStep<E, R>) {
        const startedAt = performance.now()
        yield* Effect.annotateCurrentSpan({ files: input.files.length, chosen: placement.chosen, reason: placement.reason })
        const root = yield* rootOf(input)
        // The plan may have been a separate invocation (its snapshot then left the cache): sync the current content.
        const planned = placement.snapshotId === undefined ? undefined : snapshots.get(placement.snapshotId)
        const snapshot = planned ?? (placement.remote === undefined ? undefined : yield* snapshotOf(root))
        const runLocallyFor = runLocally(root, input)
        const outcome =
          placement.chosen === 'remote' && placement.remote !== undefined && snapshot !== undefined
            ? yield* runSharded({
                coordinator,
                snapshot,
                shards: placement.remote.shards,
                runLocally: runLocallyFor,
                replacements,
                ...(step === undefined ? {} : { step }),
              })
            : {
                results:
                  step === undefined
                    ? yield* runLocallyFor(input.files.map(file => file.path))
                    : yield* step(0, runLocallyFor(input.files.map(file => file.path))),
                syncs: [],
                rescheduled: 0,
                ranLocallyAfterLoss: 0,
              }
        return {
          placement,
          results: [...outcome.results].sort((left, right) => left.path.localeCompare(right.path)),
          wallMs: performance.now() - startedAt,
          synced: outcome.syncs,
          rescheduledShards: outcome.rescheduled,
          ranLocallyAfterLoss: outcome.ranLocallyAfterLoss,
        }
      })

      /** The durable body: a resumed run reuses the journaled placement and every shard that already committed. */
      const durableBody = (input: TestsInput) =>
        Effect.gen(function* () {
          const placement = yield* activity('plan', invoke(testsPlan, input), { output: Placement })
          const step: ShardStep<unknown, RunScope> = (index, shard) => activity(`shard:${index}`, shard, { output: Schema.Array(TestResult) })
          return yield* execute(input, placement, step)
        })

      /** With the runs plugin, a sharded run survives a coordinator restart (runs.recover resumes it); without it, runs in memory. */
      const run = Effect.fn('fleet tests-run')(function* (input: TestsInput) {
        const kernel = yield* Kernel
        if (Option.isNone(yield* Effect.option(kernel.operation(runsStart.id)))) return yield* execute(input, yield* kernel.invoke(testsPlan, input))
        const failed = (message: string, runId?: string) =>
          new PlacementFailed({
            message,
            hint:
              runId === undefined
                ? 'Check that the runs plugin is enabled and its database writable (mao plugins list), then retry.'
                : `\`mao runs timeline ${runId}\` shows the failing step; \`mao runs retry ${runId}\` resumes it without rerunning finished shards.`,
          })
        const encoded = yield* Effect.orDie(encodeTestsInput(input))
        const summary = yield* kernel
          .invoke(runsStart, { kind: testsRunKind, input: encoded })
          .pipe(Effect.mapError(error => failed(`the durable tests.run could not start: ${error.message}`)))
        if (summary.state !== 'completed') return yield* failed(`run ${summary.runId} is ${summary.state}: ${summary.reason ?? 'not finished'}`, summary.runId)
        const detail = yield* kernel.invoke(runsGet, { runId: summary.runId }).pipe(Effect.mapError(error => failed(error.message, summary.runId)))
        return yield* decodeTestsRunOutput(detail.output).pipe(
          Effect.mapError(error => failed(`run ${summary.runId} returned ${error.message}`, summary.runId)),
        )
      })

      const runCommand = Effect.fn('fleet run')(function* (input: FleetRunInput) {
        const kernel = yield* Kernel
        const mode = input.placement ?? 'auto'
        const cwd = normalizeCwd(input.cwd ?? '.')
        if (cwd === undefined)
          return yield* new FleetFailure({
            message: `cwd ${String(input.cwd)} must be a relative path inside the workspace`,
            hint: 'Pass a path like `packages/app`, or omit `cwd` to run at the workspace root.',
          })
        const timeoutMs = input.timeoutMs ?? commandTimeoutMs
        const labels = input.labels ?? []
        const live = yield* coordinator.liveWorkers
        const picked = Option.getOrUndefined(yield* coordinator.pickWorker({ tool: requiredTool, labels }))
        const pickedCordoned = picked !== undefined && (yield* cordonedWorkers).includes(picked.id)
        const wanted = labels.length === 0 ? requiredTool : `${requiredTool} and labels ${labels.join(', ')}`

        const placement = yield* Effect.gen(function* () {
          if (mode === 'local') return { chosen: 'local', reason: 'forced', summary: 'caller asked for local placement' } satisfies CommandPlacement
          if (input.workerId !== undefined) {
            const worker = live.find(candidate => candidate.id === input.workerId)
            if (worker === undefined)
              return yield* new NoSuchWorker({
                workerId: input.workerId,
                live: live.map(candidate => candidate.id),
                hint: 'List connected workers with fleet.workers, then pass a connected id or omit workerId to auto-pick one.',
              })
            if ((yield* cordonedWorkers).includes(worker.id))
              return yield* new PlacementFailed({
                message: `worker ${worker.id} is cordoned by a drain`,
                hint: `Finish or cancel that drain (\`mao fleet drain --status\`, \`mao fleet drain --cancel <id>\`), uncordon the worker, or run elsewhere.`,
              })
            if (!hasLabels(worker.capabilities.labels, labels))
              return yield* new PlacementFailed({
                message: `worker ${worker.id} does not advertise labels ${labels.join(', ')}`,
                hint: 'Omit workerId to pick a worker carrying the labels, or drop the labels you do not need.',
              })
            return {
              chosen: 'remote',
              reason: 'chosen-worker',
              summary: `caller asked for worker ${worker.id}`,
              workerId: worker.id,
            } satisfies CommandPlacement
          }
          if (picked === undefined || pickedCordoned) {
            // Labels are a requirement, never satisfied by running here: ask the on-demand seam, then fail with its reason.
            if (mode === 'remote' || labels.length > 0) {
              const acquired = yield* kernel.invoke(fleetAcquire, { labels, tool: requiredTool, reason: input.command })
              if (acquired.workerId !== null)
                return {
                  chosen: 'remote',
                  reason: 'provisioned-worker',
                  summary: `no connected worker advertised ${wanted}; ${acquired.summary}`,
                  workerId: acquired.workerId,
                } satisfies CommandPlacement
              return yield* new PlacementFailed({
                message: `no connected worker advertises ${wanted}; ${acquired.summary}`,
                hint: 'Join a worker with those labels (`mao worker join <url> --token <token> --labels …`), turn on on-demand provisioning (fleet.compute.onDemand.enabled), or drop the labels.',
              })
            }
            return {
              chosen: 'local',
              reason: 'no-eligible-workers',
              summary: `no connected worker advertises ${requiredTool}; running here`,
            } satisfies CommandPlacement
          }
          return {
            chosen: 'remote',
            reason: 'auto-picked-worker',
            summary: `picked ${picked.id} of ${live.length} connected workers (fewest outstanding requests first)`,
            workerId: picked.id,
          } satisfies CommandPlacement
        })

        if (placement.chosen === 'local') {
          const root = yield* rootOf(input)
          const outcome = yield* runProcess({
            command: input.command,
            directory: platformPath.join(root, cwd),
            shell: true,
            timeoutMs,
            outputLimit: commandOutputLimit,
          }).pipe(Effect.provide(services))
          const result: CommandResult = {
            command: input.command,
            cwd,
            status: outcome.status,
            exitCode: outcome.exitCode,
            stdout: outcome.stdout,
            stderr: outcome.stderr,
            durationMs: outcome.durationMs,
            ranOn: 'local',
          }
          return { placement, result }
        }
        if (placement.workerId === undefined) return yield* new FleetFailure({ message: 'chosen a worker without an id', hint: 'Retry the call.' })
        const workerId = placement.workerId
        const snapshot = yield* commandSnapshot(input)
        yield* coordinator.syncSnapshot(workerId, snapshot).pipe(Effect.mapError(workerFailure))
        const result = yield* coordinator
          .runCommand({ workerId, snapshotId: snapshot.id, command: input.command, cwd, timeoutMs })
          .pipe(Effect.mapError(workerFailure))
        return { placement, result }
      })

      /** One program on a named worker, streamed: the same snapshot and cwd rules as `fleet.run`, no shell. */
      const runExec = (input: FleetExecInput): Stream.Stream<FleetExecEvent, FleetFailure | NoSuchWorker | PlacementFailed | InvokeError, Kernel> =>
        Stream.unwrap(
          Effect.gen(function* () {
            const cwd = normalizeCwd(input.cwd ?? '.')
            if (cwd === undefined)
              return yield* new FleetFailure({
                message: `cwd ${String(input.cwd)} must be a relative path inside the workspace`,
                hint: 'Pass a path like `packages/app`, or omit `cwd` to run at the workspace root.',
              })
            const live = yield* coordinator.liveWorkers
            const worker = live.find(candidate => candidate.id === input.workerId)
            if (worker === undefined)
              return yield* new NoSuchWorker({
                workerId: input.workerId,
                live: live.map(candidate => candidate.id),
                hint: 'List connected workers with fleet.workers, then pass a connected id: a turn runs only on the worker that holds its account.',
              })
            // Before the sync: an old worker would drop `Prepare`/`RunStream` silently and the stream would hang.
            const unsupported = streamsUnsupported(input.workerId, worker.capabilities)
            if (unsupported !== undefined) return yield* workerFailure(unsupported)
            const snapshot = yield* commandSnapshot(input)
            yield* coordinator.syncSnapshot(input.workerId, snapshot).pipe(Effect.mapError(workerFailure))
            return coordinator
              .runStream({
                workerId: input.workerId,
                snapshotId: snapshot.id,
                binary: input.binary,
                args: input.args,
                env: input.env ?? {},
                stdin: input.stdin ?? null,
                cwd,
                timeoutMs: input.timeoutMs ?? commandTimeoutMs,
              })
              .pipe(
                Stream.mapEffect((frame): Effect.Effect<FleetExecEvent, FleetFailure> => {
                  if (frame._tag === 'Output')
                    return Effect.succeed<FleetExecEvent>(
                      frame.stream === 'stdout' ? { _tag: 'Stdout', text: frame.text } : { _tag: 'Stderr', text: frame.text },
                    )
                  if (frame._tag === 'Failed')
                    return Effect.fail(
                      new FleetFailure({
                        message: `${input.workerId}: ${frame.message}`,
                        hint: 'Fix what the program needs on the worker (its cwd, binary, arguments); `fleet.workers` shows who is connected.',
                      }),
                    )
                  if (frame._tag === 'Changed')
                    return Effect.map(
                      // The patch goes into the workspace it was snapshotted from, never into a caller-chosen directory:
                      // an empty snapshot has no root here, so there is nothing to apply it to.
                      input.returnEdits === false || snapshot.root === ''
                        ? Effect.succeed<AppliedEdits>({ changed: 0, conflicts: [], truncated: frame.truncated })
                        : applyEdits({ root: snapshot.root, manifest: snapshot.manifest, files: frame.files, truncated: frame.truncated }).pipe(
                            Effect.provide(services),
                          ),
                      (applied): FleetExecEvent => ({ _tag: 'Applied', ...applied }),
                    )
                  return Effect.succeed<FleetExecEvent>({
                    _tag: 'Exited',
                    exitCode: frame.exitCode,
                    signal: frame.signal,
                    timedOut: frame.timedOut,
                    ranOn: input.workerId,
                  })
                }),
                Stream.mapError((error): FleetFailure => (error._tag === 'FleetFailure' ? error : workerFailure(error))),
              )
          }),
        )

      /**
       * A drain decides where the owner's work runs, so the guard asks before any implementation does: a generic `ops call`
       * from a paired device cannot cordon a worker or carry a workspace either. A local process carries no grant — it is
       * the owner at this machine — while a paired device needs the owner's authority or a per-thread write grant.
       */
      const moveGuard = (): Effect.Effect<Verdict, never, Kernel> =>
        Effect.gen(function* () {
          const grant = yield* CallerGrant
          if (grant === undefined) return Verdict.allow
          if (!grant.has(fleetDrainMove.id))
            return Verdict.deny(
              `the caller was not granted ${fleetDrainMove.id}; pair it with \`mao pair --expose ${fleetDrainMove.id}\`, or ask the owner to move this work`,
            )
          if ((yield* CallerOwner) || grant.has(moveThreadWriteOperation)) return Verdict.allow
          return Verdict.deny(
            `moving a workspace decides where a thread's data runs: it needs the installation owner or a per-thread write grant (${moveThreadWriteOperation}), not ${fleetDrainMove.id} alone`,
          )
        })

      return [
        contribute(fleetEnroll).impl({
          name: 'coordinator',
          strength: 'default',
          run: input =>
            Effect.map(coordinator.issueEnrollmentToken(input.ttlMs ?? tokenTtlMs, { workerId: input.workerId }), token => ({
              url: coordinator.url,
              token,
              expiresInMs: input.ttlMs ?? tokenTtlMs,
            })),
        }),
        contribute(fleetWorkers).impl({
          name: 'coordinator',
          strength: 'default',
          run: () => Effect.map(coordinator.liveWorkers, workers => workers.map(summaryOf)),
        }),
        contribute(fleetAwaitWorker).impl({
          name: 'coordinator',
          strength: 'default',
          run: input =>
            coordinator.awaitWorker(input.workerId).pipe(
              Effect.timeoutOrElse({
                duration: input.timeoutMs,
                orElse: () =>
                  Effect.fail(
                    new FleetFailure({
                      message: `worker ${input.workerId} did not join within ${input.timeoutMs} ms`,
                      hint: 'Read the worker log on the machine (its home directory holds worker.log for provisioned machines), check it can reach the coordinator URL, then retry.',
                    }),
                  ),
              }),
              Effect.map(summaryOf),
            ),
        }),
        contribute(fleetDrain).impl({
          name: 'coordinator',
          strength: 'default',
          run: input => Effect.map(coordinator.drain(input.workerId, input.timeoutMs), outstanding => ({ workerId: input.workerId, outstanding })),
        }),
        contribute(fleetAcquire).impl({
          name: 'none',
          strength: 'default',
          run: () =>
            Effect.succeed({
              workerId: null,
              summary: 'nothing provisions workers on demand here (load the compute plugin and set fleet.compute.onDemand.enabled)',
            }),
        }),
        contribute(testsPlan).impl({ name: 'cost-model', strength: 'default', run: plan }),
        contribute(testsRun).impl({ name: 'placement', strength: 'default', run }),
        contribute(fleetRun).impl({ name: 'placement', strength: 'default', run: runCommand }),
        contribute(fleetExec).impl({ name: 'coordinator', strength: 'default', run: runExec }),
        contribute(fleetDrainPlan).impl({ name: 'moves', strength: 'default', run: input => moves.preview(input) }),
        contribute(fleetDrainMove).impl({ name: 'moves', strength: 'default', run: input => moves.start(input) }),
        contribute(fleetDrainStatus).impl({ name: 'moves', strength: 'default', run: input => moves.status(input.drainId) }),
        contribute(fleetDrainCancel).impl({ name: 'moves', strength: 'default', run: input => moves.cancel(input.drainId) }),
        contribute(fleetDrainRetry).impl({ name: 'moves', strength: 'default', run: input => moves.retry(input.drainId, input.workspace) }),
        contribute(fleetUncordon).impl({ name: 'moves', strength: 'default', run: input => moves.uncordon(input.workerId) }),
        contribute(fleetDrainMove).admit({ name: 'owner-or-thread-grant', guard: moveGuard }),
        contribute(fleetDrainCancel).admit({ name: 'owner-or-thread-grant', guard: moveGuard }),
        contribute(fleetDrainRetry).admit({ name: 'owner-or-thread-grant', guard: moveGuard }),
        contribute(fleetUncordon).admit({ name: 'owner-or-thread-grant', guard: moveGuard }),
        // Exposure marks apply only when the mcp plugin (tools.exposed) is loaded; the run kind only with the runs plugin.
        ...[
          exposeTools({ name: 'fleet', entries: [...fleetExposures, ...moveExposures] }),
          ...runKind({
            kind: testsRunKind,
            description: 'A tests.run whose plan and shards are journaled, so a coordinator restart resumes it without rerunning finished shards.',
            // The operation a user calls to run tests; a paired device granted only `runs.start` must not pay for workers.
            startOperation: testsRun.id,
            input: TestsInput,
            output: TestsRunOutput,
            run: durableBody,
          }),
        ].map(whenLoaded),
      ]
    }),
  })

/**
 * The same plugin, owning its coordinator: the built-in a runtime server profile hosts when `fleet.enabled` is set.
 * Building the coordinator in the plugin's setup keeps it in the generation's scope, so a reload closes its server and
 * sessions. The runtime provides `SecureRandom`, `Digest` and the platform services it needs.
 */
export const hostedFleetPlugin = (options: HostedFleetOptions) =>
  definePlugin({
    id: 'fleet',
    version: '1.0.0',
    operations: fleetOperations,
    setup: Effect.gen(function* () {
      // The coordinator's tokens and request ids come from Node's crypto; the layer lives as long as the generation.
      const crypto = yield* Layer.build(Layer.mergeAll(NodeCrypto.layerDigest, NodeCrypto.layerSecureRandom))
      const coordinator = yield* Effect.provideContext(
        makeCoordinator({
          ...(options.listen?.host === undefined ? {} : { host: options.listen.host }),
          ...(options.listen?.port === undefined ? {} : { port: options.listen.port }),
          leaseTtlMs: options.leaseTtlMs ?? 10_000,
          heartbeatMs: options.heartbeatMs ?? 1_000,
          ...(options.maxPayloadBytes === undefined ? {} : { maxPayloadBytes: options.maxPayloadBytes }),
        }),
        crypto,
      )
      return yield* Effect.provideContext(fleetPlugin({ ...options, coordinator }).setup, crypto)
    }),
  })
