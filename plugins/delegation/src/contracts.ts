import { defineOperation } from '@notrecode/kernel'
import { Schema } from 'effect'

export const WorkspaceMode = Schema.Literals(['shared', 'isolated'])
export const WakeMode = Schema.Literals(['all', 'each'])

export const DelegateTask = Schema.Struct({
  task: Schema.NonEmptyString.annotate({ description: 'What the subagent should do; posted as the first message of its thread.' }),
  title: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(120))),
  agent: Schema.optionalKey(Schema.String).annotate({ description: 'Agent id (agents.list). Default: the delegating agent.' }),
  model: Schema.optionalKey(Schema.String),
})
export type DelegateTask = typeof DelegateTask.Type

export const Child = Schema.Struct({
  threadId: Schema.String,
  runId: Schema.String,
  agent: Schema.NullOr(Schema.String),
  title: Schema.String,
  depth: Schema.Int,
})
export type Child = typeof Child.Type

export const ChildStatus = Schema.Struct({
  ...Child.fields,
  parentThreadId: Schema.String,
  task: Schema.String,
  state: Schema.String,
  reported: Schema.Boolean,
  /** The child's last agent message, clipped. */
  result: Schema.NullOr(Schema.String),
  triggerId: Schema.NullOr(Schema.String),
})
export type ChildStatus = typeof ChildStatus.Type

export class DelegationRefused extends Schema.TaggedError<DelegationRefused>()('DelegationRefused', { message: Schema.String, hint: Schema.String }) {}

export class DelegationFailure extends Schema.TaggedError<DelegationFailure>()('DelegationFailure', { message: Schema.String, hint: Schema.String }) {}

const DelegationError = Schema.Union([DelegationRefused, DelegationFailure])

export const agentDelegate = defineOperation({
  id: 'agent.delegate',
  kind: 'mutation',
  description:
    'Starts subagents: one child thread and agent turn per task, in the background. Returns at once; END YOUR TURN after calling it. You are woken with a message holding every child’s result (`wake: "all"`, default) or one message per child (`wake: "each"`). Check progress with agent.children. Runs only when the user or agent asked.',
  input: Schema.Struct({
    threadId: Schema.optionalKey(Schema.String).annotate({ description: 'The coordinator thread; defaults to the calling thread.' }),
    tasks: Schema.NonEmptyArray(DelegateTask)
      .check(Schema.isMaxLength(64))
      .annotate({ description: "One child per task; at most the delegation plugin's maxTasksPerCall setting (default 8)." }),
    workspace: Schema.optionalKey(WorkspaceMode).annotate({
      description: 'shared (default): children work in the same workspace; isolated: a JJ workspace per child (workspaces.create).',
    }),
    wake: Schema.optionalKey(WakeMode),
  }),
  output: Schema.Struct({ children: Schema.Array(Child), triggerId: Schema.String, note: Schema.String }),
  error: DelegationError,
})

export const agentChildren = defineOperation({
  id: 'agent.children',
  kind: 'query',
  description: 'The subagents a thread delegated to: their run state, whether they reported back, and their latest result.',
  input: Schema.Struct({ threadId: Schema.optionalKey(Schema.String) }),
  output: Schema.Array(ChildStatus),
  error: DelegationError,
})

/** What one subagent still working is doing now: the composer stack's subagent row (owner round 6, r6-img4/5). */
export const ChildActivity = Schema.Struct({
  threadId: Schema.String,
  runId: Schema.String,
  /** The coordinator's turn that delegated it, whose subagent list holds it; null for a delegation made outside a turn. */
  parentRunId: Schema.NullOr(Schema.String),
  title: Schema.String,
  task: Schema.String,
  agent: Schema.NullOr(Schema.String),
  /** The model its run uses, as the agent loop resolved it; null when the run does not name one. */
  model: Schema.NullOr(Schema.String),
  state: Schema.String,
  /** When its run was created, in epoch milliseconds: how long it has worked is measured from it. */
  startedAt: Schema.Number,
  /** Tool calls its thread holds so far. */
  toolCalls: Schema.Int,
  /** Its latest message with text, clipped. */
  lastMessage: Schema.NullOr(Schema.String),
})
export type ChildActivity = typeof ChildActivity.Type

export const delegationActivity = defineOperation({
  id: 'delegation.activity',
  kind: 'query',
  description:
    'What each subagent a thread delegated to and that still works is doing now: its title, model, when its run started, how many tool calls it made so far and its latest message. Settled children are left out (agent.children lists every child). Read-only.',
  input: Schema.Struct({ threadId: Schema.optionalKey(Schema.String).annotate({ description: 'The coordinator thread; defaults to the calling thread.' }) }),
  output: Schema.Array(ChildActivity),
  error: DelegationError,
})

/** One step of a CLI subagent's transcript: what it wrote, or a tool it called in words (`Bash sleep 20`) and that call's state. */
export const SubagentStep = Schema.Struct({
  kind: Schema.Literals(['text', 'tool']),
  text: Schema.String,
  state: Schema.Literals(['running', 'finished', 'failed']),
  at: Schema.Number,
})
export type SubagentStep = typeof SubagentStep.Type

/**
 * One subagent a turn started, whoever ran it: a notrecode delegation (`agent.delegate`, its own thread) or the external
 * CLI's own `Agent` call (Claude Code's subagent, whose work stays inside the turn). DSH's per-turn subagent rows.
 */
export const TurnChild = Schema.Struct({
  source: Schema.Literals(['notrecode', 'cli']),
  /** The child's run id (notrecode) or the `Agent` call id (cli). */
  id: Schema.String,
  /** Its short label, the one every view of it uses: the delegation's title (`suite`), or the `Agent` call's description. */
  name: Schema.String,
  /** What it was asked, on one line. */
  task: Schema.String,
  state: Schema.Literals(['running', 'finished', 'failed']),
  /** Its outcome on one line, a failed one's in words ("Failed · the model rejected the request"); null while it runs or when it left none. */
  result: Schema.NullOr(Schema.String),
  /** What a row opens to: its full closing message, or for a failed one its error; null while it runs or when it left none. */
  detail: Schema.NullOr(Schema.String),
  /** What a running child does now, its latest tool call on one line (`Run sleep 30`); null otherwise. */
  current: Schema.NullOr(Schema.String),
  /** A CLI subagent's transcript, newest last (its 40 latest steps), followed live while it runs; empty for NOTREcode, whose thread is its transcript. */
  steps: Schema.Array(SubagentStep),
  /**
   * The model it runs on: a delegation's thread model (`<provider>/<name>`), or the model a CLI's `Agent` call asked for
   * (`haiku`); null when unknown, as a CLI subagent that inherits its turn's model.
   */
  model: Schema.NullOr(Schema.String),
  /**
   * The account the CLI's turn ran as, by its display name (`Claude Alex`), else its id: a CLI subagent runs on its turn's
   * login. Absent for a notrecode delegation and when the turn named none.
   */
  account: Schema.optionalKey(Schema.String),
  startedAt: Schema.Number,
  finishedAt: Schema.NullOr(Schema.Number),
  /** The child's own thread (notrecode); null for a CLI subagent. */
  threadId: Schema.NullOr(Schema.String),
  /** The `Agent` call (cli), so a reader can reveal its row in the thread; null for notrecode. */
  callId: Schema.NullOr(Schema.String),
  /** Why a failed child cannot be retried (`runs.retry`), in words with the next step; null when it can, or did not fail. */
  retryBlockedBy: Schema.NullOr(Schema.String),
  /** The `id` of the row that started it; null when the turn itself did. Rows come parents first. */
  parent: Schema.NullOr(Schema.String),
  /** How deep it is: 0 for the turn's own, 1 for a subagent's subagent; drawn at most 3 deep. */
  depth: Schema.Int,
})
export type TurnChild = typeof TurnChild.Type

export const delegationTurnChildren = defineOperation({
  id: 'delegation.turnChildren',
  kind: 'query',
  description:
    "The subagents one agent turn started, running and settled: notrecode delegations it made and the external CLI's own Agent calls, each with its task, state and one-line outcome. Read-only.",
  input: Schema.Struct({
    threadId: Schema.String.annotate({ description: 'The thread the turn ran in.' }),
    runId: Schema.String.annotate({ description: 'The turn (agent.turn run id).' }),
    expand: Schema.optionalKey(
      Schema.Array(Schema.String).check(Schema.isMaxLength(50)).annotate({
        description:
          'The rows a view opened (their `id`): each one’s own delegations come back under it, one level deeper, recursively. Omit to read only the turn’s own rows, one read per opened row instead of one per poll.',
      }),
    ),
  }),
  output: Schema.Array(TurnChild),
  error: DelegationError,
})

/** One thread's latest turn while it runs, with every subagent it started so far: a row of `delegation.running`. */
export const RunningSubagents = Schema.Struct({
  threadId: Schema.String,
  /** The running turn (an `agent.run` run of any runtime). */
  runId: Schema.String,
  children: Schema.Array(TurnChild),
})
export type RunningSubagents = typeof RunningSubagents.Type

export const delegationRunning = defineOperation({
  id: 'delegation.running',
  kind: 'query',
  description:
    "For each thread: its running turn's subagents so far, running and settled, plus the subagents its recent turns started that still run (a CLI's background subagent outlives its turn): notrecode delegations (each its own thread) and the external CLI's own Agent calls (rows of the parent thread, never threads), with their state, model and start time. A thread with none of these is left out. One read for a whole thread list. Read-only.",
  input: Schema.Struct({
    threads: Schema.Array(Schema.String).check(Schema.isMaxLength(100)).annotate({ description: 'The threads to read, up to 100.' }),
  }),
  output: Schema.Array(RunningSubagents),
  error: DelegationError,
})

export const delegationReport = defineOperation({
  id: 'delegation.report',
  kind: 'mutation',
  description:
    'Internal: posts the finished children’s results to their coordinator thread and wakes the coordinator agent. The trigger agent.delegate creates calls it. Runs only when a delegation trigger fired.',
  input: Schema.Struct({ parentThreadId: Schema.String, runIds: Schema.Array(Schema.String) }),
  output: Schema.Struct({ messageId: Schema.String, runId: Schema.NullOr(Schema.String), reported: Schema.Array(Schema.String) }),
  error: DelegationError,
})

/**
 * The `delegation.results` part of the message `delegation.report` posts to the coordinator: each child that reported
 * (its closing message, cut to 2 000 characters) and each one resumed because it handed its task back. The timeline
 * draws it as DSH's “Subagent run completed” notices (`timeline.part:delegation.results`).
 */
export const DelegationResults = Schema.Struct({
  children: Schema.Array(Schema.Struct({ threadId: Schema.String, runId: Schema.String, title: Schema.String, state: Schema.String, text: Schema.String })),
  resumed: Schema.Array(Schema.Struct({ threadId: Schema.String, title: Schema.String })),
  /** The coordinator's turn that delegated them, whose subagent list the notice links to; absent outside a turn. */
  turnRunId: Schema.optionalKey(Schema.String),
})
export type DelegationResults = typeof DelegationResults.Type

export const operations = [agentDelegate, agentChildren, delegationActivity, delegationTurnChildren, delegationRunning, delegationReport]
