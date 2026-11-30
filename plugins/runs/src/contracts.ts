import { defineOperation, PlanDrift } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import { CompensationState, PendingApproval, PendingWait, runMachineId, runMachineVersion, RunState, RunStateFilter } from './run-schemas.ts'

export { CompensationState, PendingApproval, PendingWait, RunState, RunStateFilter }

export class RunNotFound extends Schema.TaggedError<RunNotFound>()('RunNotFound', {
  runId: Schema.String,
  message: Schema.String,
  hint: Schema.String.pipe(
    Schema.withConstructorDefault(Effect.succeed('Run `mao runs list` and pass the id it prints (a unique prefix of at least 8 characters works too).')),
  ),
}) {}

export class UnknownRunKind extends Schema.TaggedError<UnknownRunKind>()('UnknownRunKind', {
  kind: Schema.String,
  known: Schema.Array(Schema.String),
  message: Schema.String,
  hint: Schema.String.pipe(
    Schema.withConstructorDefault(Effect.succeed('Use one of the kinds in `known` (runs.kinds), or enable the plugin that registers this kind.')),
  ),
}) {}

/** The run is not in a state that accepts the request (retry while running, approve with nothing pending, …). */
export class RunStateConflict extends Schema.TaggedError<RunStateConflict>()('RunStateConflict', {
  runId: Schema.String,
  state: RunState,
  message: Schema.String,
  hint: Schema.String.pipe(
    Schema.withConstructorDefault(Effect.succeed('Read the run with `mao runs show <id>` and send a request its current state accepts.')),
  ),
}) {}

export class JournalError extends Schema.TaggedError<JournalError>()('JournalError', {
  operation: Schema.String,
  message: Schema.String,
  hint: Schema.String.pipe(
    Schema.withConstructorDefault(
      Effect.succeed('Check that the runs database under MAOCODE_HOME is writable; runs.recover resumes stranded runs from their journal.'),
    ),
  ),
}) {}

/** A driver whose claim was superseded (another process resumed the run) tried to write. Fencing, not a lease. */
export class StaleEpoch extends Schema.TaggedError<StaleEpoch>()('StaleEpoch', {
  runId: Schema.String,
  epoch: Schema.Number,
  message: Schema.String,
  hint: Schema.String.pipe(
    Schema.withConstructorDefault(Effect.succeed('Another process resumed this run and drives it now; watch it with runs.watch instead of driving it here.')),
  ),
}) {}

/** A run body failed outside the engine's control flow; the run moves to `failed` with this as its reason. */
export class RunBodyFailed extends Schema.TaggedError<RunBodyFailed>()('RunBodyFailed', {
  message: Schema.String,
  hint: Schema.String.pipe(
    Schema.withConstructorDefault(Effect.succeed('Read the reason with `mao runs show <id>`, fix the cause, then retry it with `mao runs retry <id>`.')),
  ),
}) {}

/**
 * Control flow inside a run body: the run parked (approval wait, pause, cancel) and its state is in the journal. The
 * engine catches it; the hint is for a caller that sees it anyway (a body invoked outside runs.drive).
 */
export class RunSuspended extends Schema.TaggedError<RunSuspended>()('RunSuspended', {
  hint: Schema.String.pipe(
    Schema.withConstructorDefault(Effect.succeed('The run parked, it did not fail: runs.get shows why; runs.approve, runs.resume or runs.cancel moves it on.')),
  ),
}) {}

/** One attempt of an activity ran past the `timeout` it declared; its `retry` schedule decides whether it runs again. */
export class ActivityTimedOut extends Schema.TaggedError<ActivityTimedOut>()('ActivityTimedOut', {
  activity: Schema.String,
  timeoutMillis: Schema.Number,
  attempt: Schema.Number,
  message: Schema.String,
  hint: Schema.String.pipe(
    Schema.withConstructorDefault(
      Effect.succeed('Raise the activity timeout or give it a retry schedule, then runs.retry the run; runs.skip replaces its result by hand.'),
    ),
  ),
}) {}

/** A child run a body awaited (`runChild`) ended failed or cancelled; the parent fails with this unless the body catches it. */
export class ChildRunFailed extends Schema.TaggedError<ChildRunFailed>()('ChildRunFailed', {
  childRunId: Schema.String,
  state: RunState,
  reason: Schema.NullOr(Schema.String),
  message: Schema.String,
  hint: Schema.String.pipe(
    Schema.withConstructorDefault(Effect.succeed('Inspect the child with runs.get; runs.retry on the parent retries the failed child too.')),
  ),
}) {}

/** The value `runs.skip` gave does not decode with the skipped activity's output Schema; the run stays failed. */
export class SkipRejected extends Schema.TaggedError<SkipRejected>()('SkipRejected', {
  runId: Schema.String,
  activity: Schema.String,
  message: Schema.String,
  hint: Schema.String.pipe(
    Schema.withConstructorDefault(Effect.succeed('Pass a `value` of the activity output type (runs.timeline shows the activity), then runs.skip again.')),
  ),
}) {}

/**
 * Where a run stopped for a machine move. `receipt`: between two journaled steps, after the last committed activity
 * (`receipts` of them), so a resume replays them and continues after the last one. `wait`: on a wait it already
 * declared (an approval, a timer, a child), which settles it. There is no third stage: a run that is mid-effect is not
 * parked at all, and a body that cannot be continued from the journal declares a blocker instead.
 */
export const MoveStage = Schema.Literals(['receipt', 'wait'])
export type MoveStage = typeof MoveStage.Type

/**
 * What a run body may declare at a safe point, under the record name `MoveContinuationRecord`: where the interpreter
 * itself stopped (`step`, and the thread position its last committed model call read), or why it has no safe point at
 * all (`blocker`, an external CLI session or a terminal nobody can checkpoint). A body that declares nothing is
 * continued from the journal alone, which is enough for a body that journals every effect.
 */
export const MoveDeclaration = Schema.Union([Schema.Struct({ step: Schema.Number, promptThrough: Schema.Number }), Schema.Struct({ blocker: Schema.String })])
export type MoveDeclaration = typeof MoveDeclaration.Type

/** The run record a body writes its `MoveDeclaration` under (`RunScope.record`). */
export const MoveContinuationRecord = 'move:continuation'

/** The interpreter continuation a park committed: what `runs.moveResume` continues from, never a UI cursor. */
export const MoveContinuation = Schema.Struct({
  stage: MoveStage,
  /** Committed receipts when it stopped. */
  receipts: Schema.Number,
  /** The last committed receipt (an activity name): the run continues after it. */
  lastReceipt: Schema.NullOr(Schema.String),
  /** `wait`: the wait the run stopped on. */
  wait: Schema.NullOr(Schema.String),
  /** What the body declared for the native interpreter (an agent turn: its step and prompt position). */
  turn: Schema.NullOr(Schema.Struct({ step: Schema.Number, promptThrough: Schema.Number })),
})
export type MoveContinuation = typeof MoveContinuation.Type

/** One move of a run: durable intent (`requested`), the safe point it stopped at (`parked`), the continuation (`resumed`). */
export const RunMove = Schema.Struct({
  runId: Schema.String,
  moveId: Schema.String,
  phase: Schema.Literals(['requested', 'parked', 'resumed']),
  /** Null until the run reached its safe point, and for a move that never parked. */
  stage: Schema.NullOr(MoveStage),
  continuation: Schema.NullOr(MoveContinuation),
  requestedAt: Schema.Number,
  parkedAt: Schema.NullOr(Schema.Number),
  resumedAt: Schema.NullOr(Schema.Number),
})
export type RunMove = typeof RunMove.Type

/** A move that cannot proceed: nothing to continue from, another move holds the run, or a stage the driver cannot resume. */
export class MoveBlocked extends Schema.TaggedError<MoveBlocked>()('MoveBlocked', {
  runId: Schema.String,
  moveId: Schema.NullOr(Schema.String),
  /** The stage the run stopped at, when it reached one. */
  stage: Schema.NullOr(Schema.String),
  message: Schema.String,
  hint: Schema.String.pipe(
    Schema.withConstructorDefault(
      Effect.succeed(
        'A moving run is parked on purpose: continue it with runs.moveResume and its move id, or read it with `mao runs show <id>` and cancel it with `mao runs cancel <id>`.',
      ),
    ),
  ),
}) {}

const RunError = Schema.Union([RunNotFound, UnknownRunKind, RunStateConflict, PlanDrift, JournalError, StaleEpoch])

/**
 * What a move operation fails with: the runs errors, plus the move refusing to park or continue. Kept out of `RunError`
 * so a caller of `runs.start`, `runs.resume` or an agent operation never sees a move blocker it cannot act on.
 */
const MoveError = Schema.Union([RunError, MoveBlocked])

export const RunPin = Schema.Struct({ identity: Schema.String, plugins: Schema.Array(Schema.String) })

export const RunSummary = Schema.Struct({
  runId: Schema.String,
  kind: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  state: RunState,
  reason: Schema.NullOr(Schema.String),
  pendingApproval: Schema.NullOr(PendingApproval),
  /** The timer or event a `waiting` run waits for. */
  pendingWait: Schema.NullOr(PendingWait),
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
  /** The run that started this one with `runChild`; absent for a top-level run. */
  parentRunId: Schema.optionalKey(Schema.String),
  /** The saga compensation of a failed, cancelled or explicitly compensated run; absent when none was decided. */
  compensation: Schema.optionalKey(Schema.Struct({ state: CompensationState, error: Schema.NullOr(Schema.String) })),
  /** The run's timeout; absent without one. */
  timeoutMillis: Schema.optionalKey(Schema.Number),
})
export type RunSummary = typeof RunSummary.Type

export const RunDetail = Schema.Struct({
  ...RunSummary.fields,
  input: Schema.Json,
  output: Schema.NullOr(Schema.Json),
  pin: RunPin,
  activities: Schema.Array(Schema.Struct({ name: Schema.String, committedAt: Schema.Number })),
  /**
   * How many restart recoveries redrove this run: the count a redrive cap reads, held in the run's own row so it
   * survives the restart that would otherwise re-drive it forever.
   */
  redrives: Schema.Number,
  /** The machine move that parked this run, when one did: its stage says where it can continue from. */
  move: Schema.NullOr(RunMove),
})
export type RunDetail = typeof RunDetail.Type

export const RunEventBody = Schema.Union([
  Schema.TaggedStruct('Lifecycle', {
    state: RunState,
    reason: Schema.NullOr(Schema.String),
    pendingApproval: Schema.NullOr(PendingApproval),
    /** Optional: events journaled before durable waits existed have none. */
    pendingWait: Schema.optionalKey(Schema.NullOr(PendingWait)),
  }),
  Schema.TaggedStruct('Activity', {
    name: Schema.String,
    idempotencyKey: Schema.String,
    /** `skipped`: committed from a `runs.skip` value instead of running. */
    status: Schema.Literals(['started', 'committed', 'failed', 'skipped']),
    error: Schema.NullOr(Schema.String),
    /** 1 for the first attempt; a `retry` schedule adds attempts. Absent on events journaled before retries existed. */
    attempt: Schema.optionalKey(Schema.Number),
  }),
  Schema.TaggedStruct('Progress', { key: Schema.String, label: Schema.NullOr(Schema.String), phase: Schema.Literals(['started', 'succeeded', 'failed']) }),
  Schema.TaggedStruct('Compensation', { state: CompensationState, steps: Schema.Number, error: Schema.NullOr(Schema.String) }),
])
export type RunEventBody = typeof RunEventBody.Type

export const RunEvent = Schema.Struct({ cursor: Schema.Number, runId: Schema.String, at: Schema.Number, event: RunEventBody })
export type RunEvent = typeof RunEvent.Type

const Signalled = Schema.Struct({ recorded: Schema.Boolean, run: RunSummary })

const rePin = Schema.optionalKey(Schema.Boolean)

export const runsStart = defineOperation({
  id: 'runs.start',
  kind: 'mutation',
  description:
    'Starts a durable run of a registered kind (see runs.kinds) and drives it until it completes, fails or parks; fork the call and use runs.watch to follow it. Idempotent on `runId`. `timeoutMillis` cancels the run when it runs out; its saga follows the kind’s compensateOn. Runs only when the user asked.',
  input: Schema.Struct({
    kind: Schema.String,
    input: Schema.Json,
    threadId: Schema.optionalKey(Schema.String),
    runId: Schema.optionalKey(Schema.String),
    timeoutMillis: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 365 * 24 * 3_600_000 }))).annotate({
      description: 'Cancels the run once this long passed since it started (default: its kind’s timeout).',
    }),
  }),
  output: RunSummary,
  error: RunError,
})

export const runsResume = defineOperation({
  id: 'runs.resume',
  kind: 'mutation',
  description:
    'Resumes a run from its journal on the plugins it was pinned to: after a crash or restart, or to continue a paused run. On PlanDrift, reinstall the `removed` plugin versions, or pass `rePin: true` to resume on the current plugins. Runs only when the user asked.',
  input: Schema.Struct({ runId: Schema.String, rePin }),
  output: RunSummary,
  error: RunError,
})

export const runsRetry = defineOperation({
  id: 'runs.retry',
  kind: 'mutation',
  description:
    'Retries a failed run: committed activities are skipped, the failed one runs again, a rejection that failed the run is asked again. `rePin: true` retries on the current plugins. Runs only when the user asked.',
  input: Schema.Struct({ runId: Schema.String, rePin }),
  output: RunSummary,
  error: RunError,
})

export const runsPause = defineOperation({
  id: 'runs.pause',
  kind: 'mutation',
  description: 'Pauses a running run at its next activity boundary; runs.resume continues it. Runs only when the user asked.',
  input: Schema.Struct({ runId: Schema.String }),
  output: Signalled,
  error: RunError,
})

export const runsCancel = defineOperation({
  id: 'runs.cancel',
  kind: 'mutation',
  description:
    'Cancels a run. A parked run is cancelled at once; a running one at its next activity boundary (an in-flight activity finishes first). Idempotent. Runs only when the user asked.',
  input: Schema.Struct({ runId: Schema.String, reason: Schema.optionalKey(Schema.String) }),
  output: Signalled,
  error: RunError,
})

/** What `runs.movePark` answers: the move it recorded, whether the run is parked yet, and the run as it stands. */
const MoveParked = Schema.Struct({
  /** False when the same move was already recorded: a park is idempotent on its move id. */
  recorded: Schema.Boolean,
  /** True once the run has stopped at a safe point; a running run parks at its next committed receipt. */
  parked: Schema.Boolean,
  move: Schema.NullOr(RunMove),
  run: RunSummary,
})

/**
 * The park half of a machine move (plans/05-execution-durability.md): a drain cordons a run and asks it to stop before
 * acknowledging. The intent is durable, so a driver killed before it parks leaves a move the next driver honours, and
 * the run parks at a *safe point* — after the receipt of the effect already in flight, never by cutting a model call or
 * a tool. A run that is already stopped (paused, waiting for approval or a timer) parks at once, keeping its wait id. A
 * body that declared no safe point reports `MoveBlocked` and nothing is paused: a park never claims a continuation the
 * run does not have. Internal: no peer calls this to bypass the owner's placement policy.
 */
export const runsMovePark = defineOperation({
  id: 'runs.movePark',
  kind: 'mutation',
  description:
    'Internal to a machine move: durably records the intent to park a running run for `moveId` and lets it park at its next committed receipt — never mid-effect, never by cutting a model call — then records where it stopped so runs.moveResume continues the same run elsewhere. A body with no safe point is reported blocked and nothing is paused. Runs only when the user asked.',
  input: Schema.Struct({
    runId: Schema.String,
    moveId: Schema.NonEmptyString.annotate({ description: 'The move this park belongs to: one per move, so a retry is the same park, not a second one.' }),
  }),
  output: MoveParked,
  error: MoveError,
})

/** What `runs.moveResume` answers: whether it continued the run, from which stage, and the run as it stands. */
const MoveResumed = Schema.Struct({
  /** False when there was nothing to continue: an idempotent repeat, or a run still parked on a wait of its own. */
  resumed: Schema.Boolean,
  /** Where it continued from, when it did. */
  stage: Schema.NullOr(MoveStage),
  run: RunSummary,
  move: Schema.NullOr(RunMove),
})

/**
 * The resume half of a machine move: continues a run `runs.movePark` parked, with the same run id, on the plan and
 * attempt it was pinned to, under a fresh claim epoch, from the continuation the park committed — so every committed
 * receipt replays instead of running again. A planned move is not a crash: it charges no redrive. A run with no move
 * continuation, or a stage the driver cannot continue, reports `MoveBlocked` and no new run is started. Internal: the
 * target of a move calls it, not a peer.
 */
export const runsMoveResume = defineOperation({
  id: 'runs.moveResume',
  kind: 'mutation',
  description:
    'Internal to a machine move: continues the run runs.movePark parked, with the same run id, on its pinned plan, under a fresh claim epoch, from the recorded continuation, charging no redrive. Applies the approvals and signals that landed during the park exactly once. A run with no continuation is reported blocked instead of being started again. Runs only when the user asked.',
  input: Schema.Struct({ runId: Schema.String, moveId: Schema.NonEmptyString, rePin }),
  output: MoveResumed,
  error: MoveError,
})

const approvalKey = Schema.optionalKey(Schema.String).annotate({ description: 'The pending approval key from runs.get; defaults to the one pending now.' })
export const runsApprove = defineOperation({
  id: 'runs.approve',
  kind: 'mutation',
  approval: true,
  description:
    'Approves the approval a run waits for and resumes it. Recorded once per wait, so a repeated delivery returns `recorded: false`. Without `runId`, answers the only run waiting for approval. The approver is the calling participant. Runs only when the user asked.',
  input: Schema.Struct({ runId: Schema.optionalKey(Schema.String), approval: approvalKey }),
  output: Signalled,
  error: RunError,
})

export const runsReject = defineOperation({
  id: 'runs.reject',
  kind: 'mutation',
  description:
    'Rejects the approval a run waits for. A body that asked to handle rejections gets `{ _tag: "Rejected", by, reason? }` and continues; otherwise the run fails with the reason and runs.retry asks again. Idempotent. Runs only when the user asked.',
  input: Schema.Struct({ runId: Schema.String, approval: approvalKey, reason: Schema.optionalKey(Schema.String) }),
  output: Signalled,
  error: RunError,
})

export const runsGet = defineOperation({
  id: 'runs.get',
  kind: 'query',
  description: 'One run: lifecycle state, pending approval, input, output, pin and committed activities.',
  input: Schema.Struct({ runId: Schema.String }),
  output: RunDetail,
  error: RunError,
})

export const runsList = defineOperation({
  id: 'runs.list',
  kind: 'query',
  description: 'Runs, most recently updated first, filtered by state, kind, thread or project.',
  input: Schema.Struct({
    /** Repeatable; `parked` selects the runs waiting for approval or paused, the two states nothing drives on its own. */
    states: Schema.optionalKey(Schema.Array(RunStateFilter).annotate({ description: 'The states to include; `parked` means waitingApproval or paused.' })),
    kind: Schema.optionalKey(Schema.String),
    threadId: Schema.optionalKey(Schema.String),
    /** The absolute project path runs record at start; a run started before runs recorded it is left out. */
    project: Schema.optionalKey(Schema.String),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 }))),
  }),
  output: Schema.Array(RunSummary),
  error: RunError,
})

export const runsWatch = defineOperation({
  id: 'runs.watch',
  kind: 'subscription',
  description:
    'Lifecycle and activity events of one run (or of all runs), oldest first, then live. Pass the last `cursor` you saw as `after` to resume without gaps or repeats.',
  input: Schema.Struct({
    runId: Schema.optionalKey(Schema.String),
    after: Schema.optionalKey(Schema.Number),
    /** Without `after`: skip the journal's past and start with the next event. */
    fromNow: Schema.optionalKey(Schema.Boolean),
  }),
  output: RunEvent,
  error: RunError,
})

/** How a durable wait ended, journaled under its key so a replay returns it instead of waiting again. */
export const WaitOutcome = Schema.Union([
  Schema.TaggedStruct('Fired', { at: Schema.Number }),
  Schema.TaggedStruct('Received', { at: Schema.Number, by: Schema.String, data: Schema.Json }),
  Schema.TaggedStruct('TimedOut', { at: Schema.Number }),
])
export type WaitOutcome = typeof WaitOutcome.Type

export const SignalDelivery = Schema.Struct({ runId: Schema.String, key: Schema.String, recorded: Schema.Boolean, state: RunState })
export type SignalDelivery = typeof SignalDelivery.Type

export const runsSignal = defineOperation({
  id: 'runs.signal',
  kind: 'mutation',
  description:
    'Delivers a named event to runs parked in awaitEvent(event): one run (`runId`) or every run waiting for it. Each wait takes one delivery, so a redelivery returns `recorded: false`; a run not waiting for the event is skipped. Runs only when the user or an automation asked.',
  input: Schema.Struct({
    event: Schema.NonEmptyString,
    runId: Schema.optionalKey(Schema.String),
    data: Schema.optionalKey(Schema.Json),
  }),
  output: Schema.Struct({ delivered: Schema.Array(SignalDelivery) }),
  error: RunError,
})

/** The terminal states that start a run's compensation on their own; `runs.compensate` works in any of them regardless. */
export const CompensateOn = Schema.Array(Schema.Literals(['failed', 'cancelled']))

export const RunKindInfo = Schema.Struct({
  kind: Schema.String,
  description: Schema.String,
  /** Absent means the default, `['failed', 'cancelled']`. */
  compensateOn: Schema.optionalKey(CompensateOn),
  /** The kind's default run timeout; `runs.start { timeoutMillis }` overrides it. */
  timeoutMillis: Schema.optionalKey(Schema.Number),
  /**
   * The operation a caller must be granted to start this kind: what starting it spends (model calls, a machine, a
   * workspace). A caller whose grant does not include it cannot start the kind, resume it, retry it or start it as a
   * child, even when granted `runs.start` itself. `null` declares the kind safe for any exposed caller. Absent is
   * undeclared, and a caller that reached this installation through a server is refused: fail closed, so a new kind has
   * to say what it costs.
   */
  startOperation: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

export const runsKinds = defineOperation({
  id: 'runs.kinds',
  kind: 'query',
  description: 'The run kinds plugins registered, which runs.start accepts.',
  input: Schema.Struct({}),
  output: Schema.Array(RunKindInfo),
})

export const RecoveryReport = Schema.Struct({
  resumed: Schema.Array(RunSummary),
  drifted: Schema.Array(Schema.Struct({ runId: Schema.String, added: Schema.Array(Schema.String), removed: Schema.Array(Schema.String) })),
  failed: Schema.Array(Schema.Struct({ runId: Schema.String, error: Schema.String })),
  /** Runs another process still drives: their lease is live, so recovery left them; it takes them once the lease lapses. */
  leased: Schema.Array(Schema.Struct({ runId: Schema.String, owner: Schema.String, until: Schema.Number })),
  /**
   * Runs this runtime left parked because they belong to another project: a run started before runs recorded their
   * project, whose thread says another project (or says nothing this runtime can read). Only that project's runtime
   * resumes it.
   */
  parked: Schema.Array(
    Schema.Struct({
      runId: Schema.String,
      /** The project the parked run belongs to as far as its thread says; null when that cannot be read. */
      project: Schema.NullOr(Schema.String),
      hint: Schema.String,
    }),
  ),
})
export type RecoveryReport = typeof RecoveryReport.Type

export const runsRecover = defineOperation({
  id: 'runs.recover',
  kind: 'mutation',
  description:
    "Resumes every run left queued or running by a crash or restart; the runtime calls it at boot. Bounded: each restart counts against the run's `maxRedrives` (default 3), and a run past it is failed with `runs.get`'s reason naming `mao runs retry`, instead of being redriven forever. In a runtime scoped to a project it resumes only that project's runs: a run from before runs recorded their project follows its thread's project, and one whose thread belongs elsewhere stays parked (reported, with the reason). Drifted runs are reported, not re-pinned: resume them with runs.resume. Runs only when the user asked.",
  input: Schema.Struct({ concurrency: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 64 }))) }),
  output: RecoveryReport,
  error: RunError,
})

/**
 * What a daemon asks before it closes an idle project runtime: the runs whose live lease this runtime holds. A run that
 * waits on an approval or a timer released its lease and is not listed, so it is not a reason to stay loaded on its own
 * (a run waiting on a question stays `running`, so it is).
 */
export const runsDriving = defineOperation({
  id: 'runs.driving',
  kind: 'query',
  description: 'Runs this runtime drives right now (holds a live lease on).',
  input: Schema.Struct({}),
  output: Schema.Struct({ runIds: Schema.Array(Schema.String) }),
  error: RunError,
})

export const runsCompensate = defineOperation({
  id: 'runs.compensate',
  kind: 'mutation',
  description:
    'Undoes a failed, cancelled or completed run: replays its journal and runs the `compensate` effect of every committed activity, newest first, each journaled once (a repeat or a restart continues where it stopped). Completed child runs are compensated too. A compensated run cannot be retried. Requires `confirm: true`. Runs only when the user asked.',
  input: Schema.Struct({
    runId: Schema.String,
    rePin,
    confirm: Schema.Literal(true).annotate({
      description: 'Required: compensation undoes side effects (deploys, payments, writes) and cannot be retried afterwards.',
    }),
  }),
  output: RunSummary,
  error: RunError,
})

export const RunTreeEntry = Schema.Struct({ ...RunSummary.fields, depth: Schema.Number })
export type RunTreeEntry = typeof RunTreeEntry.Type

export const runsChildren = defineOperation({
  id: 'runs.children',
  kind: 'query',
  description: 'The child runs a run started with runChild, and theirs, depth first in creation order (`depth` 1 is a direct child).',
  input: Schema.Struct({ runId: Schema.String }),
  output: Schema.Array(RunTreeEntry),
  error: RunError,
})

const runsSkipError = Schema.Union([RunNotFound, UnknownRunKind, RunStateConflict, PlanDrift, JournalError, StaleEpoch, SkipRejected])

export const runsSkip = defineOperation({
  id: 'runs.skip',
  kind: 'mutation',
  description:
    "Skips the failed activity of a failed run: `value` becomes its committed result (decoded with the activity's output Schema; a mismatch is SkipRejected and the run stays failed) and the run continues after it. Runs only when the user asked.",
  input: Schema.Struct({
    runId: Schema.String,
    activity: Schema.String.annotate({ description: 'The failed activity name, as runs.timeline shows it.' }),
    value: Schema.Json.annotate({ description: "The replacement result, in the activity output's JSON encoding." }),
    rePin,
  }),
  output: RunSummary,
  error: runsSkipError,
})

export const TimelineEntry = Schema.Struct({
  kind: Schema.Literals(['state', 'activity', 'approval', 'wait', 'signal', 'compensation', 'child']),
  name: Schema.String,
  status: Schema.String,
  startedAt: Schema.Number,
  endedAt: Schema.NullOr(Schema.Number),
  /** Milliseconds since the run was created, and the entry's duration, both preformatted (`+1.2s`, `350ms`) for text views. */
  offset: Schema.String,
  duration: Schema.NullOr(Schema.String),
  durationMillis: Schema.NullOr(Schema.Number),
  attempts: Schema.Number,
  detail: Schema.NullOr(Schema.String),
  childRunId: Schema.NullOr(Schema.String),
})
export type TimelineEntry = typeof TimelineEntry.Type

/**
 * How a step failed: a non-zero exit code it named, nothing recorded at all (`missing-telemetry`), a refusal
 * (`permission-denied`), or any other message. The kinds are never folded together: an exit code and a silent failure of
 * the same step are two different failures whatever their counts.
 */
export const ToolFailureKind = Schema.Literals(['exit-code', 'missing-telemetry', 'permission-denied', 'reported'])
export type ToolFailureKind = typeof ToolFailureKind.Type

/** Consecutive failures of one activity for one reason, as `runs.timeline` groups them. */
export const ToolFailureGroup = Schema.Struct({
  kind: ToolFailureKind,
  /**
   * The activity the failures belong to, without the step an agent turn wraps around it and without the call's index
   * (`step:3:tool:0:fs.read` → `fs.read`); a journal older than that name reads `tool:0`, its only coordinates.
   */
  tool: Schema.String,
  /** The exit status the failure named, also when it is a denial the status wrapped; `null` when it named none. */
  exitCode: Schema.NullOr(Schema.Number),
  /** The failure's own message (its first line, whitespace collapsed and cut short), or `null` when it recorded none. */
  reason: Schema.NullOr(Schema.String),
  /** How many times it failed that way, one after the other. */
  count: Schema.Number,
  firstAt: Schema.Number,
  lastAt: Schema.Number,
})
export type ToolFailureGroup = typeof ToolFailureGroup.Type

export const RunTimeline = Schema.Struct({
  run: RunSummary,
  duration: Schema.String,
  entries: Schema.Array(TimelineEntry),
  /** Each run of consecutive failures of the same step for the same reason; a retried denial is one group with a count. */
  failures: Schema.Array(ToolFailureGroup),
})
export type RunTimeline = typeof RunTimeline.Type

export const runsTimeline = defineOperation({
  id: 'runs.timeline',
  kind: 'query',
  description:
    'The inspector view of one run, oldest first: lifecycle states, activities (attempts, skips), approvals, timer/event/child waits, signals, compensations and child runs, each with start, end and duration. Repeated failures of one step for one reason are one entry with a count, and `failures` keeps each group apart by kind (a non-zero exit code, a silent failure, a denial).',
  input: Schema.Struct({ runId: Schema.String }),
  output: RunTimeline,
  error: RunError,
})

/** A loaded plugin as a run record keeps it: `hash` is the kernel's fingerprint of what it defines and contributes. */
export const RecordedPlugin = Schema.Struct({ id: Schema.String, version: Schema.String, hash: Schema.String })
export type RecordedPlugin = typeof RecordedPlugin.Type

/** What one step depended on, stored by the body (`recordStep`): for an agent turn, its model, prompt and tool definitions. */
export const RecordEntry = Schema.Struct({ name: Schema.String, at: Schema.Number, data: Schema.Json })
export type RecordEntry = typeof RecordEntry.Type

export const RunRecord = Schema.Struct({
  runId: Schema.String,
  kind: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  createdAt: Schema.Number,
  /** Fingerprint of the run's input. */
  inputHash: Schema.String,
  pin: RunPin,
  /** Every plugin loaded when the run started; empty when recording was off. */
  plugins: Schema.Array(RecordedPlugin),
  /** Per step, oldest first. */
  entries: Schema.Array(RecordEntry),
  /** False when the run started with records off (`runs.records: false`): only the pin and input are known. */
  recorded: Schema.Boolean,
})
export type RunRecord = typeof RunRecord.Type

export const RecordDifference = Schema.Struct({
  /** Where the records differ: `plugins.<id>`, `<step>.<field>…`, `kind`, `input`. */
  path: Schema.String,
  a: Schema.NullOr(Schema.Json),
  b: Schema.NullOr(Schema.Json),
  explanation: Schema.String,
})
export type RecordDifference = typeof RecordDifference.Type

export const RecordDiff = Schema.Struct({
  a: Schema.String,
  b: Schema.String,
  identical: Schema.Boolean,
  differences: Schema.Array(RecordDifference),
})
export type RecordDiff = typeof RecordDiff.Type

export const runsRecord = defineOperation({
  id: 'runs.record',
  kind: 'query',
  description:
    'The reproducible record of a run: the plugins loaded when it started (version and content hash), its pin, an input fingerprint, and per step what it depended on (for an agent turn: model and parameters, system prompt hash and artifact, tool definition hashes, the tool each call resolved to, the workspace revision).',
  input: Schema.Struct({ runId: Schema.String }),
  output: RunRecord,
  error: RunError,
})

export const runsDiffRecords = defineOperation({
  id: 'runs.diffRecords',
  kind: 'query',
  description:
    'Explains why two runs differ: plugins added, removed or changed (version or hash), a different kind or input, and per step the fields that differ (model, system prompt, a tool definition by name, workspace revision).',
  input: Schema.Struct({ a: Schema.String.annotate({ description: 'The first run id.' }), b: Schema.String.annotate({ description: 'The second run id.' }) }),
  output: RecordDiff,
  error: RunError,
})

export const ReplayDivergence = Schema.Struct({
  /**
   * `activity`: the replay asked for a step the journal did not commit at that position (a different tool call or
   * path). `inputs`: a step's recorded inputs (prompt, tool definitions, model) differ now. `unvisited`: the replay
   * finished before steps the journal has. `past-end`: a completed run's replay asked for more steps. `outcome`: the
   * replay ended differently (output, failure).
   */
  kind: Schema.Literals(['activity', 'inputs', 'unvisited', 'past-end', 'outcome']),
  /** Index in the journal's committed order (0-based) where it happened. */
  position: Schema.Int,
  /** The step the replay asked for (`null` when it asked for none). */
  activity: Schema.NullOr(Schema.String),
  /** The step the journal committed there (`null` past its end). */
  expected: Schema.NullOr(Schema.String),
  fields: Schema.Array(RecordDifference),
  message: Schema.String,
})
export type ReplayDivergence = typeof ReplayDivergence.Type

export const PlanDriftReport = Schema.Struct({
  pinned: Schema.String,
  current: Schema.String,
  added: Schema.Array(Schema.String),
  removed: Schema.Array(Schema.String),
  /** `id@version#hash → id@version#hash` for each plugin whose version or hash changed since the run's record. */
  changed: Schema.Array(Schema.String),
})
export type PlanDriftReport = typeof PlanDriftReport.Type

export const ReplayReport = Schema.Struct({
  runId: Schema.String,
  kind: Schema.String,
  /** The run's own state; a replay never changes it. */
  state: RunState,
  /**
   * `identical`: every step answered from the journal in order, the same inputs, the same end. `diverged`: see
   * `divergence`. `stopped`: `until` was reached first. `live-edge`: the run is not settled and the replay reached its
   * last committed step.
   */
  outcome: Schema.Literals(['identical', 'diverged', 'stopped', 'live-edge']),
  /** The steps answered from the journal, in order. */
  replayed: Schema.Array(Schema.String),
  /** Committed steps in the journal. */
  journaled: Schema.Int,
  /** The run's plugins against the current ones; `null` when the plan is the same. The replay runs on the current plugins. */
  planDrift: Schema.NullOr(PlanDriftReport),
  divergence: Schema.NullOr(ReplayDivergence),
  message: Schema.String,
})
export type ReplayReport = typeof ReplayReport.Type

export const runsReplay = defineOperation({
  id: 'runs.replay',
  kind: 'query',
  description:
    "Replays a run from its journal on the current plugins without repeating any effect: every model call, tool call, approval and wait is answered from the journal, nothing is written. Reports the first divergence (a different step, a changed prompt, tool definition or model, a different end) and the plan drift since the run's record. `until` stops after that many steps. Read-only.",
  input: Schema.Struct({
    runId: Schema.String,
    until: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))).annotate({
      description: 'Stop after this many journaled steps (runs.timeline lists them).',
    }),
  }),
  output: ReplayReport,
  error: RunError,
})

export const RunForked = Schema.Struct({
  /** The new run: the kept steps replayed from the copied journal, the rest ran live. */
  run: RunSummary,
  from: Schema.String,
  through: Schema.Int,
  /** The thread the new run works in: a fork of the original thread for kinds that have one (an agent turn). */
  threadId: Schema.NullOr(Schema.String),
})
export type RunForked = typeof RunForked.Type

export const runsFork = defineOperation({
  id: 'runs.fork',
  kind: 'mutation',
  description:
    'A "what if" branch of a run: a new run on the current plugins that keeps the first `through` journaled steps (answered from a copy of the journal, not repeated) and runs the rest live. The run kind decides what else forks: an agent turn continues in a fork of its thread (`threads.fork`, linked in `threads.tree`), so the original thread is never touched. Runs only when the user asked.',
  input: Schema.Struct({
    runId: Schema.String,
    through: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description: 'How many journaled steps to keep (runs.replay lists them in order); the next one runs live.',
    }),
  }),
  output: RunForked,
  error: Schema.Union([RunNotFound, UnknownRunKind, RunStateConflict, PlanDrift, JournalError, StaleEpoch, RunBodyFailed]),
})

export const JournaledStep = Schema.Struct({ name: Schema.String, result: Schema.Json })
export type JournaledStep = typeof JournaledStep.Type

/** Internal registry: how a run kind forks its input (an agent turn forks its thread). Contribute with `runKind({ fork })`. */
export const runsForkInput = defineOperation({
  id: 'runs.forkInput',
  kind: 'mutation',
  description: 'Internal to the runs plugin: runs.fork asks the run kind for the forked run input. Runs only when the user asked.',
  input: Schema.Struct({
    runId: Schema.String,
    kind: Schema.String,
    input: Schema.Json,
    threadId: Schema.NullOr(Schema.String),
    /** The steps the fork keeps, in journal order, each with its journaled result (`{ value }` for an activity). */
    kept: Schema.Array(JournaledStep),
    /** Every committed step of the source run, in journal order. */
    journal: Schema.Array(JournaledStep),
  }),
  output: Schema.Struct({ input: Schema.Json, threadId: Schema.NullOr(Schema.String) }),
  error: RunBodyFailed,
  matchKey: input => input.kind,
})

export const runsPrune = defineOperation({
  id: 'runs.prune',
  kind: 'mutation',
  description:
    'Deletes settled runs (completed, failed or cancelled, no saga pending) with their journal, records and child runs: the runs named in `runIds`, or every one last updated more than `olderThanDays` ago except the `keepLatest` most recent settled ones. What they held (a recorded system prompt) is released and deleted once nothing else holds it. Cannot be undone: requires `confirm: true` and runs only when the user asked.',
  input: Schema.Struct({
    runIds: Schema.optionalKey(Schema.Array(Schema.String)),
    olderThanDays: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    /** Without `runIds`: the most recently updated settled top-level runs kept whatever their age. Default 0. */
    keepLatest: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    confirm: Schema.Literal(true).annotate({ description: 'Required: the runs, their journal and their records are deleted for good.' }),
  }),
  output: Schema.Struct({ pruned: Schema.Array(Schema.String) }),
  error: RunError,
})

export const RunStorage = Schema.Struct({
  /** Every run row, child runs included. */
  runs: Schema.Int,
  /** Settled top-level runs: what `runs.prune` can delete. */
  settled: Schema.Int,
  /** Artifacts held by run records (`run:<id>` holders) and their bytes; zero without the artifacts plugin. */
  heldArtifacts: Schema.Int,
  heldBytes: Schema.Int,
})
export type RunStorage = typeof RunStorage.Type

export const runsStorage = defineOperation({
  id: 'runs.storage',
  kind: 'query',
  description:
    'How much the run journal holds: run rows, settled runs that `runs.prune` could delete, and the artifacts (recorded system prompts) that run records keep alive, with their bytes.',
  input: Schema.Struct({}),
  output: RunStorage,
  error: JournalError,
})

/** Internal: drives a claimed run on its pin. Its version names the lifecycle machine, so a machine change is drift too. */
export const runsDrive = defineOperation({
  id: 'runs.drive',
  kind: 'mutation',
  version: `${runMachineId}@${runMachineVersion}`,
  description: 'Internal to the runs plugin: runs.start, runs.resume and runs.retry call it on the run pin. Runs only when the user asked.',
  input: Schema.Struct({
    runId: Schema.String,
    epoch: Schema.Number,
    /** `compensate` replays the body to collect the committed activities' compensations, then runs them newest first. */
    mode: Schema.optionalKey(Schema.Literals(['forward', 'compensate'])),
  }),
  output: Schema.Struct({}),
  error: Schema.Union([RunNotFound, JournalError, StaleEpoch]),
})

/** Internal registry: each run kind is an `impl` matched on its kind. Contribute with `runKind`, not directly. */
export const runsBody = defineOperation({
  id: 'runs.body',
  kind: 'mutation',
  description: 'Internal to the runs plugin: the body of one run kind, called by runs.drive inside a run. Runs only when the user asked.',
  input: Schema.Struct({ runId: Schema.String, kind: Schema.String, input: Schema.Json }),
  output: Schema.Json,
  error: Schema.Union([RunBodyFailed, RunSuspended, JournalError, StaleEpoch]),
  matchKey: input => input.kind,
})
