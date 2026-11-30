import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

/**
 * The cost of moving work between this process and a worker. Everything is in milliseconds or bytes per millisecond,
 * because the planner compares milliseconds only.
 */
export const CostModel = Schema.Struct({
  /** Process start plus module load for one `node <file>` or one shell command; added to every unit of work. */
  perFileSpawnMs: Schema.Number,
  /** Per shard: dispatch, snapshot materialization in the worker's run directory, result return. */
  workerStartupMs: Schema.Number,
  /** Per worker: the Prepare → Need → Blobs → Ready exchange. */
  syncRoundTripMs: Schema.Number,
  /** Transfer cost of the bytes a worker is missing. A constant, not measured: see the README's Open items. */
  bandwidthBytesPerMs: Schema.Number,
})
export type CostModel = typeof CostModel.Type

/** Calibrated on an Apple M4: the spawn cost of one 200 ms test file was about 70 ms (README, Calibration). */
export const defaultCostModel: CostModel = { perFileSpawnMs: 70, workerStartupMs: 40, syncRoundTripMs: 10, bandwidthBytesPerMs: 50_000 }

export const TestFile = Schema.Struct({
  path: Schema.String.annotate({ description: 'Test file path relative to the workspace root.' }),
  historicalMs: Schema.Number.annotate({ description: 'How long this file took on previous runs; the planner packs shards from it.' }),
})
export type TestFile = typeof TestFile.Type

export const TestResult = Schema.Struct({
  path: Schema.String,
  exitCode: Schema.Number,
  /** stdout, then stderr, capped; the tail is kept because a summary comes last. */
  output: Schema.String,
  durationMs: Schema.Number,
  /** `local`, or the worker id that ran the file. */
  ranOn: Schema.String,
})
export type TestResult = typeof TestResult.Type

/** One command's outcome, from the worker that ran it or from this process. */
export const CommandResult = Schema.Struct({
  command: Schema.String,
  /** Working directory relative to the workspace root (`/`-separated); `.` for the root itself. */
  cwd: Schema.String,
  status: Schema.Literals(['exited', 'timedOut']),
  /** Null when the process was killed by a signal (a timeout, or a lost worker's cleanup). */
  exitCode: Schema.NullOr(Schema.Number),
  stdout: Schema.String,
  stderr: Schema.String,
  durationMs: Schema.Number,
  ranOn: Schema.String,
})
export type CommandResult = typeof CommandResult.Type

export const placementReasons = ['forced', 'no-eligible-workers', 'local-below-remote-floor', 'local-cheaper', 'remote-cheaper'] as const
export type PlacementReason = (typeof placementReasons)[number]

export const ShardEstimate = Schema.Struct({
  /** The worker the plan assigns the shard to. Advisory: at run time workers pull from a shared queue. */
  workerId: Schema.String,
  files: Schema.Array(Schema.String),
  transferBytes: Schema.Number,
  transferMs: Schema.Number,
  runtimeMs: Schema.Number,
  totalMs: Schema.Number,
})
export type ShardEstimate = typeof ShardEstimate.Type

export const RemoteEstimate = Schema.Struct({
  totalMs: Schema.Number,
  snapshotHashMs: Schema.Number,
  /** Bytes summed once per participating worker, not once per shard. */
  transferBytes: Schema.Number,
  shards: Schema.Array(ShardEstimate),
})
export type RemoteEstimate = typeof RemoteEstimate.Type

/** A placement decision, with the numbers and the reason that produced it. */
export const Placement = Schema.Struct({
  chosen: Schema.Literals(['local', 'remote']),
  reason: Schema.Literals(placementReasons),
  summary: Schema.String,
  local: Schema.Struct({ totalMs: Schema.Number, slots: Schema.Number }),
  /** Absent when the planner never needed the full remote estimate (no workers, or local beats the remote floor). */
  remote: Schema.optional(RemoteEstimate),
  /** Remote cost with nothing to transfer: checked before hashing the workspace. */
  remoteFloorMs: Schema.optional(Schema.Number),
  /** Present once the workspace was hashed; `tests.run` reuses that snapshot instead of hashing again. */
  snapshotId: Schema.optional(Schema.String),
  costModel: CostModel,
})
export type Placement = typeof Placement.Type

export const commandPlacementReasons = ['forced', 'no-eligible-workers', 'chosen-worker', 'auto-picked-worker', 'provisioned-worker'] as const

export const CommandPlacement = Schema.Struct({
  chosen: Schema.Literals(['local', 'remote']),
  reason: Schema.Literals(commandPlacementReasons),
  summary: Schema.String,
  workerId: Schema.optional(Schema.String),
})
export type CommandPlacement = typeof CommandPlacement.Type

export class PlacementFailed extends Schema.TaggedError<PlacementFailed>()('PlacementFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export class NoSuchWorker extends Schema.TaggedError<NoSuchWorker>()('NoSuchWorker', {
  workerId: Schema.String,
  live: Schema.Array(Schema.String),
  hint: Schema.String,
}) {}

export class FleetFailure extends Schema.TaggedError<FleetFailure>()('FleetFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export const FleetError = Schema.Union([PlacementFailed, NoSuchWorker, FleetFailure])
export type FleetError = typeof FleetError.Type

const enrollHint = 'Run `mao worker join <url> --token <token>` on the other machine; the token is reusable until it expires.'

export const WorkerSummary = Schema.Struct({
  id: Schema.String,
  cpus: Schema.Number,
  slots: Schema.Number,
  tools: Schema.Array(Schema.String),
  platform: Schema.String,
  /** Content-addressed blobs the worker already holds, so the next sync can skip them. */
  cachedBlobs: Schema.Number,
  /** Labels the worker advertises (`gpu`, `region=eu`); `fleet.run { labels }` matches them. */
  labels: Schema.Array(Schema.String),
  /** Requests the worker has not answered yet. */
  outstanding: Schema.Number,
  /** A draining worker finishes what it holds and receives nothing new (a machine being released). */
  draining: Schema.Boolean,
})
export type WorkerSummary = typeof WorkerSummary.Type

export const fleetWorkers = defineOperation({
  id: 'fleet.workers',
  kind: 'query',
  description:
    'Connected workers with the capabilities they advertise (cpus, slots, tools, platform) and how many workspace blobs each has cached. Empty until a worker joins with a fleet.enroll token.',
  input: Schema.Struct({}),
  output: Schema.Array(WorkerSummary),
})

export const fleetEnroll = defineOperation({
  id: 'fleet.enroll',
  kind: 'mutation',
  description: `Issues a short-lived enrollment token for this coordinator, plus the URL workers dial out to. The worker opens the connection, so no port forwarding, VPN or SSH is needed. ${enrollHint} Runs only when the user asked.`,
  input: Schema.Struct({
    ttlMs: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({ description: 'How long the token stays valid. Default: the plugin option `tokenTtlMs`.' }),
    ),
    workerId: Schema.optional(
      Schema.String.annotate({
        description:
          'Bind the token to this worker id and spend it on its first join (one-time); a provisioned machine gets one. Default: reusable until it expires.',
      }),
    ),
  }),
  output: Schema.Struct({ url: Schema.String, token: Schema.String, expiresInMs: Schema.Number }),
})

export const TestsInput = Schema.Struct({
  workspace: Schema.optional(Schema.String.annotate({ description: "Workspace root to snapshot and run in. Default: the calling thread's `workspace.root`." })),
  files: Schema.Array(TestFile),
  /** Concurrent test processes this machine may run when the run stays local. */
  localSlots: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  placement: Schema.optional(Schema.Literals(['auto', 'local', 'remote'])),
})
export type TestsInput = typeof TestsInput.Type

export const testsPlan = defineOperation({
  id: 'tests.plan',
  kind: 'query',
  description:
    'Estimates local versus worker-sharded execution of a test list and explains which wins: local estimate, remote floor, transfer bytes and per-shard assignment. Hashes the workspace only when the full estimate is needed.',
  input: TestsInput,
  output: Placement,
  error: PlacementFailed,
})

export const SyncStats = Schema.Struct({ workerId: Schema.String, blobs: Schema.Number, bytes: Schema.Number })

export const TestsRunOutput = Schema.Struct({
  placement: Placement,
  results: Schema.Array(TestResult),
  wallMs: Schema.Number,
  synced: Schema.Array(SyncStats),
  /** Shards whose worker was lost mid-run and that another worker (or this process) ran again. */
  rescheduledShards: Schema.Number,
  /** Files that ran here because every worker holding them was lost. */
  ranLocallyAfterLoss: Schema.Number,
})
export type TestsRunOutput = typeof TestsRunOutput.Type

export const testsRun = defineOperation({
  id: 'tests.run',
  kind: 'mutation',
  description:
    "Runs each test file as its own process, locally or sharded across workers, whichever tests.plan estimates is faster. A lost worker's lease expires and its shard is rescheduled; leftovers run here. Runs only when the user asked.",
  input: TestsInput,
  output: TestsRunOutput,
  error: PlacementFailed,
})

export const FleetRunInput = Schema.Struct({
  command: Schema.String.annotate({ description: 'Shell command, run through /bin/sh on the target.' }),
  cwd: Schema.optional(Schema.String.annotate({ description: 'Working directory inside the workspace snapshot; `.` by default.' })),
  workerId: Schema.optional(Schema.String.annotate({ description: 'Run on this worker. Unknown or disconnected ids fail instead of falling back.' })),
  labels: Schema.optional(
    Schema.Array(Schema.String).annotate({
      description:
        'Run only on a worker advertising every label (`gpu`, `region=eu`). A requirement: never falls back here; with on-demand provisioning on (compute plugin) a matching worker is provisioned.',
    }),
  ),
  placement: Schema.optional(
    Schema.Literals(['auto', 'local', 'remote']).annotate({
      description: 'auto (default): a worker when one is eligible, here otherwise. remote: require a worker. local: run here.',
    }),
  ),
  timeoutMs: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
      description: 'Kill the process group after this long. Default: the plugin option `commandTimeoutMs`.',
    }),
  ),
  workspace: Schema.optional(Schema.String.annotate({ description: "Workspace root to snapshot. Default: the calling thread's `workspace.root`." })),
})
export type FleetRunInput = typeof FleetRunInput.Type

export const fleetAwaitWorker = defineOperation({
  id: 'fleet.awaitWorker',
  kind: 'query',
  description: 'Waits until the worker with this id has joined (it may already have) and returns it; fails with FleetFailure after timeoutMs.',
  input: Schema.Struct({ workerId: Schema.String, timeoutMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)) }),
  output: WorkerSummary,
  error: FleetFailure,
})

export const fleetDrain = defineOperation({
  id: 'fleet.drain',
  kind: 'mutation',
  description:
    'Stops placing work on a worker, waits up to timeoutMs for what it holds, then disconnects it. Answers how many requests were still outstanding. Runs only when the user asked (compute.release drains before it destroys a machine).',
  input: Schema.Struct({ workerId: Schema.String, timeoutMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)) }),
  output: Schema.Struct({ workerId: Schema.String, outstanding: Schema.Number }),
})

/**
 * The on-demand seam: `fleet.run` asks it for a worker carrying `labels` when none is connected. Fleet's own impl
 * answers `null` (nothing provisions); the compute plugin replaces it when its on-demand policy is on.
 */
export const fleetAcquire = defineOperation({
  id: 'fleet.acquire',
  kind: 'mutation',
  description:
    'Finds or provisions a worker advertising every label and the required tool when none is connected. Answers the worker id, or null with the reason. May spend money, so it is called only from a user-requested fleet.run. Runs only when the user asked.',
  input: Schema.Struct({ labels: Schema.Array(Schema.String), tool: Schema.String, reason: Schema.String }),
  output: Schema.Struct({ workerId: Schema.NullOr(Schema.String), summary: Schema.String }),
  error: FleetFailure,
})

export const fleetRun = defineOperation({
  id: 'fleet.run',
  kind: 'mutation',
  description:
    'Runs one shell command on a chosen or auto-picked worker: the workspace is snapshotted, only the bytes the worker lacks are sent, and the command runs inside the materialized snapshot. Falls back to this machine when no worker is eligible and placement is auto. Runs only when the user asked.',
  input: FleetRunInput,
  output: Schema.Struct({ placement: CommandPlacement, result: CommandResult }),
  error: FleetError,
})

/** One frame of `fleet.exec`: the program's live output, the files it changed here, then exactly one `Exited` with the worker it ran on. */
export const FleetExecEvent = Schema.Union([
  Schema.TaggedStruct('Stdout', { text: Schema.String }),
  Schema.TaggedStruct('Stderr', { text: Schema.String }),
  /**
   * The files the program changed, applied into the workspace it was snapshotted from before this event: `changed` counts
   * the paths written or deleted, and `conflicts` names the paths left exactly as they were because the workspace changed
   * them meanwhile. `truncated` says the patch was cut at its size cap, so the apply is partial.
   */
  Schema.TaggedStruct('Applied', {
    changed: Schema.Number,
    conflicts: Schema.Array(Schema.String),
    truncated: Schema.Boolean,
  }),
  Schema.TaggedStruct('Exited', {
    /** Null when a signal killed the program (an interrupt or the timeout killing its process group). */
    exitCode: Schema.NullOr(Schema.Number),
    signal: Schema.NullOr(Schema.String),
    timedOut: Schema.Boolean,
    ranOn: Schema.String,
  }),
])
export type FleetExecEvent = typeof FleetExecEvent.Type

export const FleetExecInput = Schema.Struct({
  workerId: Schema.String.annotate({ description: 'The connected worker to run on. Unknown or disconnected ids fail instead of falling back here.' }),
  binary: Schema.String.annotate({ description: 'The program to run, resolved by the worker (no shell).' }),
  args: Schema.Array(Schema.String).annotate({ description: 'Arguments passed verbatim; the program sees them without shell interpretation.' }),
  env: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.NullOr(Schema.String)).annotate({
      description: 'Environment to add or override, on top of the worker process environment; `null` removes an inherited name.',
    }),
  ),
  stdin: Schema.optionalKey(Schema.String.annotate({ description: 'Text written to the program stdin. Omit for no input at all (stdin is closed).' })),
  cwd: Schema.optionalKey(Schema.String.annotate({ description: 'Working directory inside the workspace snapshot; `.` by default.' })),
  workspace: Schema.optionalKey(Schema.String.annotate({ description: "Workspace root to snapshot. Default: the calling thread's `workspace.root`." })),
  timeoutMs: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
      description:
        'Kill the process group after this long; the stream then ends with `Exited { timedOut: true }`. Default: the plugin option `commandTimeoutMs`.',
    }),
  ),
  returnEdits: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        'Apply the files the program changed back into the workspace, as one `Applied` event before the exit. Default true: an edit that never comes back is the bug this fixes. False returns the transcript only.',
    }),
  ),
})
export type FleetExecInput = typeof FleetExecInput.Type

export const fleetExec = defineOperation({
  id: 'fleet.exec',
  kind: 'subscription',
  description:
    'Streams one program (no shell) on a named worker inside the synced workspace snapshot, with extra environment and stdin: stdout and stderr as they are produced, then the files it changed applied back here, then the exit. Interrupting the stream sends a cancel that kills its process group. Runs only when the user asked or an agent runtime runs a turn on that worker.',
  input: FleetExecInput,
  output: FleetExecEvent,
  error: FleetError,
})

/** How far one workspace got through a move. `blocked` is a real resting state: it stays visible and keeps its worker cordoned. */
const moveStages = ['requested', 'parked', 'exported', 'committed', 'resumed', 'blocked'] as const
export type MoveStage = (typeof moveStages)[number]

/** One workspace's move: where it came from, where it goes, and how far its own stages got. */
export const MoveItem = Schema.Struct({
  workspace: Schema.String,
  fromEpoch: Schema.String,
  stage: Schema.Literals(moveStages),
  /**
   * The epoch this item is about to claim, recorded before the compare-and-swap so a restart can tell "my commit landed"
   * from "another placement holds the workspace" without guessing.
   */
  pendingEpoch: Schema.NullOr(Schema.String),
  /** The epoch the placement commit granted; null until the commit lands. A resume reads this, never a UI cursor. */
  toEpoch: Schema.NullOr(Schema.String),
  /** The verified off-source checkpoint this item was exported as; a resume reads it, never a UI cursor. */
  checkpointRef: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
  /** Bounded execution attempts: one planned attempt plus the explicit retries `fleet.drainRetry` allows. */
  attempts: Schema.Number,
})
export type MoveItem = typeof MoveItem.Type

const movePhases = ['active', 'moved', 'drained', 'blocked', 'cancelled'] as const
export type MovePhase = (typeof movePhases)[number]

/**
 * One confirmed drain, as the home stores it. It is orchestration evidence, not a second run history: the run journal
 * still owns run state and the placement ledger owns assignment.
 */
export const MoveRecord = Schema.Struct({
  drainId: Schema.String,
  /** The caller's idempotency key: the same request answers the same drain and starts nothing twice. */
  requestId: Schema.String,
  owner: Schema.String,
  source: Schema.String,
  target: Schema.NullOr(Schema.String),
  phase: Schema.Literals(movePhases),
  items: Schema.Array(MoveItem),
  /** The source is cordoned for as long as this move needs it: moved items keep it until `fleet.uncordon`. */
  cordoned: Schema.Boolean,
  /** True only when nothing runs on the source and no item is blocked: never claimed for a blocked item. */
  safeToStop: Schema.Boolean,
  reason: Schema.NullOr(Schema.String),
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
})
export type MoveRecord = typeof MoveRecord.Type

export const MoveWorkspace = Schema.Struct({
  workspace: Schema.String.annotate({ description: 'Workspace root to move, as the source sees it.' }),
  fromEpoch: Schema.optionalKey(
    Schema.String.annotate({
      description:
        'The epoch a preview showed for this workspace. A confirmed plan that names it moves only if the workspace still sits there; otherwise the item is blocked instead of moved.',
    }),
  ),
})
export type MoveWorkspace = typeof MoveWorkspace.Type

/** What a preview shows before anybody commits: what can move, what still runs, and why a target is or is not eligible. */
export const MovePlan = Schema.Struct({
  workerId: Schema.String,
  to: Schema.NullOr(Schema.String),
  targetEligible: Schema.Boolean,
  targetReason: Schema.String,
  cordoned: Schema.Boolean,
  outstanding: Schema.Number,
  movable: Schema.Array(Schema.Struct({ workspace: Schema.String, epoch: Schema.NullOr(Schema.String) })),
  blocked: Schema.Array(Schema.Struct({ workspace: Schema.String, reason: Schema.String })),
  estimatedTransferBytes: Schema.Number,
  /** The one next step, in the user's words. */
  next: Schema.String,
})
export type MovePlan = typeof MovePlan.Type

/**
 * The operation a restricted caller must also hold to move work out of a thread: deciding where a thread's data runs is
 * a write to that thread. A local process carries no `CallerGrant` — it is the owner and needs neither.
 */
export const moveThreadWriteOperation = 'messages.send'

export class MoveRefused extends Schema.TaggedError<MoveRefused>()('MoveRefused', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export class MoveUnknown extends Schema.TaggedError<MoveUnknown>()('MoveUnknown', {
  drainId: Schema.String,
  hint: Schema.String,
}) {}

export const MoveFailure = Schema.Union([MoveRefused, MoveUnknown])
export type MoveFailure = typeof MoveFailure.Type

const confirmHint =
  'Preview it with `fleet.drainPlan` (or `mao fleet drain <worker> --to <worker>` without `--confirm`), then repeat the call with `confirm: true`.'

export const fleetDrainPlan = defineOperation({
  id: 'fleet.drainPlan',
  kind: 'query',
  description:
    'Previews draining a worker: whether a target is eligible, what still runs there, which workspaces can move and which are blocked and why. Changes nothing; a confirmed `fleet.drainMove` does the work.',
  input: Schema.Struct({ workerId: Schema.String, to: Schema.optional(Schema.String), workspaces: Schema.optional(Schema.Array(MoveWorkspace)) }),
  output: MovePlan,
  error: MoveFailure,
})

export const fleetDrainMove = defineOperation({
  id: 'fleet.drainMove',
  kind: 'mutation',
  description: `Cordons a worker for a drain and, with a target, moves each named workspace's placement to it: park, verified off-source checkpoint, compare-and-swap placement, resume under the new epoch. The same requestId answers the same drain. Without a target it finishes what runs and holds the worker. ${confirmHint} Runs only when the user asked.`,
  input: Schema.Struct({
    workerId: Schema.String,
    to: Schema.optional(Schema.String),
    confirm: Schema.optional(Schema.Boolean.annotate({ description: 'Must be true: the confirmed plan this call executes.' })),
    requestId: Schema.optional(Schema.String.annotate({ description: 'Idempotency key; omit to get a fresh drain on every call.' })),
    workspaces: Schema.optional(Schema.Array(MoveWorkspace)),
    timeoutMs: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
        description: 'How long to wait for the source to reach a safe point before reporting the blocker. Default: the plugin option `parkTimeoutMs`.',
      }),
    ),
  }),
  output: MoveRecord,
  error: MoveFailure,
})

export const fleetDrainStatus = defineOperation({
  id: 'fleet.drainStatus',
  kind: 'query',
  description: 'The durable move records this home holds, newest first, either all of them or the one drain asked for. Reads orchestration evidence only.',
  input: Schema.Struct({ drainId: Schema.optional(Schema.String) }),
  output: Schema.Struct({ moves: Schema.Array(MoveRecord) }),
  error: MoveFailure,
})

export const fleetDrainCancel = defineOperation({
  id: 'fleet.drainCancel',
  kind: 'mutation',
  description:
    'Cancels a drain. Before the placement commit the source keeps its workspaces and is uncordoned; after it, the committed target keeps them and the source stays fenced: a late cancel never revives the old epoch. Runs only when the user asked.',
  input: Schema.Struct({ drainId: Schema.String }),
  output: MoveRecord,
  error: MoveFailure,
})

export const fleetDrainRetry = defineOperation({
  id: 'fleet.drainRetry',
  kind: 'mutation',
  description:
    'Retries one blocked workspace on the same drain, with a new bounded attempt at its unfinished stage. Never reverses a committed placement: a workspace already moved needs a new move instead. Runs only when the user asked.',
  input: Schema.Struct({ drainId: Schema.String, workspace: Schema.String }),
  output: MoveRecord,
  error: MoveFailure,
})

export const fleetUncordon = defineOperation({
  id: 'fleet.uncordon',
  kind: 'mutation',
  description:
    'Lets a drained worker take new work again. Refused while a drain still needs it cordoned: finish or cancel that drain first. Runs only when the user asked.',
  input: Schema.Struct({ workerId: Schema.String }),
  output: Schema.Struct({ workerId: Schema.String, cordoned: Schema.Boolean }),
  error: MoveFailure,
})
