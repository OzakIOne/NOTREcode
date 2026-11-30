import { BusLagged } from '@maocode/events-bus'
import { defineOperation } from '@maocode/kernel'
import { ModelId } from '@maocode/models/contracts'
import { MoveContinuationRecord, RunState } from '@maocode/runs/contracts'
import { MessageAttachmentFailed, ThreadArchived, ThreadNotFound, ThreadsStorageFailure } from '@maocode/threads/contracts'
import { Schema } from 'effect'

import { agentContextInject } from './context-injection-contracts.ts'

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const PositiveCount = Schema.Int.check(Schema.isGreaterThan(0))

/** The run kind every native turn runs as (`runs.start { kind: 'agent.turn' }`). */
export const turnRunKind = 'agent.turn'

/**
 * The run record a turn writes where it can be continued from, after every committed receipt (a model answer, then that
 * step's tool results): `{ step, promptThrough }`, the thread position that step read. A machine move (`runs.movePark`)
 * continues the interpreter from there — never from a UI cursor or a session id — and a run without it is continued from
 * its journal alone, which replays every committed receipt. Read it with `runs.record`.
 */
export const agentSafePointRecord = MoveContinuationRecord

/**
 * `inherit`: the installation's approval guards decide (tools-core `approvals`). `ask`: on top of them, the loop asks
 * before every mutation the agent calls. A mode can only tighten the guards, never loosen them.
 */
export const AgentApprovalMode = Schema.Literals(['inherit', 'ask'])
export type AgentApprovalMode = typeof AgentApprovalMode.Type

/**
 * `build`: every allowed tool. `plan`: read-only: the model is offered queries only, any mutation it still calls is
 * refused with a hint, and it answers with a plan the user approves (`agent.plan.approve`) to switch back to `build`.
 */
export const AgentMode = Schema.Literals(['build', 'plan'])
export type AgentMode = typeof AgentMode.Type

export const AgentTool = Schema.Struct({
  operationId: Schema.String,
  /** The name the model sees: the operation id with every character outside `[A-Za-z0-9_-]` replaced by `_`. */
  toolName: Schema.String,
  /** False when no loaded plugin defines the operation, or it streams. */
  available: Schema.Boolean,
})

export const AgentInfo = Schema.Struct({
  id: Schema.String,
  description: Schema.String,
  model: Schema.NullOr(Schema.String),
  systemPrompt: Schema.String,
  tools: Schema.Array(AgentTool),
  approvalMode: AgentApprovalMode,
  maxSteps: PositiveCount,
  isDefault: Schema.Boolean,
})
export type AgentInfo = typeof AgentInfo.Type

export class AgentNotFound extends Schema.TaggedError<AgentNotFound>()('AgentNotFound', {
  agent: Schema.String,
  known: Schema.Array(Schema.String),
  hint: Schema.String,
}) {}

export class AgentModelMissing extends Schema.TaggedError<AgentModelMissing>()('AgentModelMissing', { agent: Schema.String, hint: Schema.String }) {}

export class NothingToRun extends Schema.TaggedError<NothingToRun>()('NothingToRun', { thread: Schema.String, hint: Schema.String }) {}

export class AgentRunNotFound extends Schema.TaggedError<AgentRunNotFound>()('AgentRunNotFound', { runId: Schema.String, hint: Schema.String }) {}

/** A dependency (runs, threads, models) failed; `message` names it and `hint` says what to do. */
export class AgentLoopFailure extends Schema.TaggedError<AgentLoopFailure>()('AgentLoopFailure', { message: Schema.String, hint: Schema.String }) {}

export const ThreadErrors = [ThreadNotFound, ThreadArchived, ThreadsStorageFailure, MessageAttachmentFailed] as const

export const agentRun = defineOperation({
  id: 'agent.run',
  kind: 'mutation',
  description:
    "Runs the native agent loop on a thread's pending messages as a durable `agent.turn` run and returns its run id; follow it with agent.events or runs.watch. A thread that already has an active turn returns that run (new messages join it at its next model call). `wait: true` returns once the run completes or parks. Spends model tokens: runs only when the user asked.",
  input: Schema.Struct({
    threadId: Schema.String,
    model: Schema.optionalKey(ModelId),
    agent: Schema.optionalKey(Schema.String),
    wait: Schema.optionalKey(Schema.Boolean),
    /** The id a new turn gets, so a caller can watch it before it starts (delegation's wake trigger); ignored when the call joins an active turn. */
    runId: Schema.optionalKey(Schema.NonEmptyString),
  }),
  output: Schema.Struct({ runId: Schema.String, started: Schema.Boolean, state: RunState }),
  error: Schema.Union([AgentNotFound, AgentModelMissing, NothingToRun, AgentLoopFailure, ...ThreadErrors]),
  // External runtimes (Claude Code, Codex) contribute impls matched on their agent ids; the native loop serves the rest.
  matchKey: input => input.agent ?? 'default',
})

/**
 * `next-step` (default): the message waits for the turn's next safe point and rides its next model call, after any tool
 * result in flight. `now`: the model call in flight is cut (its partial text kept), a running interruptible tool is
 * cancelled, tool calls not started yet are skipped, and the next step starts at once with the message.
 */
export const SteerMode = Schema.Literals(['next-step', 'now'])
export type SteerMode = typeof SteerMode.Type

/** Where a steering message is: posted and waiting (`queued`), in a model call's prompt (`delivered`), answered (`applied`). */
export const SteerState = Schema.Literals(['queued', 'delivered', 'applied'])
export type SteerState = typeof SteerState.Type

export class SteerUnsupported extends Schema.TaggedError<SteerUnsupported>()('SteerUnsupported', {
  runId: Schema.String,
  mode: SteerMode,
  hint: Schema.String,
}) {}

export const agentSteer = defineOperation({
  id: 'agent.steer',
  kind: 'mutation',
  description:
    'Posts a user message to the thread of a turn. `mode: "next-step"` (default) lets a running turn read it at its next model call; `mode: "now"` interrupts the model call (and an interruptible tool) in flight and starts the next step with it. If the turn already ended, a new turn starts with the same agent and model (`delivered: "new-run"`). Its delivery (queued, delivered, applied) is reported on agent.events. Runs only when the user asked.',
  input: Schema.Struct({ runId: Schema.String, text: Schema.NonEmptyString, mode: Schema.optionalKey(SteerMode) }),
  output: Schema.Struct({
    runId: Schema.String,
    messageSeq: Count,
    /** The posted message; `SteerDelivery` events on agent.events name it. */
    messageId: Schema.optionalKey(Schema.String),
    mode: Schema.optionalKey(SteerMode),
    delivered: Schema.Literals(['next-step', 'new-run']),
  }),
  error: Schema.Union([AgentRunNotFound, AgentNotFound, AgentModelMissing, NothingToRun, AgentLoopFailure, SteerUnsupported, ...ThreadErrors]),
})

export const agentInterrupt = defineOperation({
  id: 'agent.interrupt',
  kind: 'mutation',
  description:
    'Stops a turn: a model call in flight in this process is cut at once, a running tool finishes first, and the run ends `cancelled` at its next step boundary. Parked turns cancel at once. Runs only when the user asked; agent.run starts a new turn.',
  input: Schema.Struct({ runId: Schema.String, reason: Schema.optionalKey(Schema.String) }),
  output: Schema.Struct({ runId: Schema.String, state: RunState }),
  error: Schema.Union([AgentRunNotFound, AgentLoopFailure]),
})

export const agentsList = defineOperation({
  id: 'agents.list',
  kind: 'query',
  description: 'The configured agents (always including the default one) with their model, system prompt, tools and approval mode.',
  input: Schema.Struct({}),
  output: Schema.Array(AgentInfo),
})

export const agentsGet = defineOperation({
  id: 'agents.get',
  kind: 'query',
  description: 'One configured agent; `tools[].available` says which allowed operations are loaded.',
  input: Schema.Struct({ id: Schema.String }),
  output: AgentInfo,
  error: AgentNotFound,
})

export const CompactResult = Schema.Struct({
  compacted: Schema.Boolean,
  /** Tool-call ids whose results are now replaced by a placeholder in the prompt. */
  pruned: Schema.Array(Schema.String),
  /** Seq of the last message the summary replaces, null when nothing was summarized. */
  summarizedThrough: Schema.NullOr(Count),
  tokensBefore: Count,
  tokensAfter: Count,
  /** Seq of the compaction marker message, null when nothing changed. */
  markerSeq: Schema.NullOr(Count),
  /** Why no summary could bring the prompt under the threshold, and what to change instead. */
  refusal: Schema.optionalKey(Schema.String),
})
export type CompactResult = typeof CompactResult.Type

export const contextCompact = defineOperation({
  id: 'context.compact',
  kind: 'mutation',
  description:
    "Shrinks a thread's agent prompt: prunes large old tool results first, then summarizes older turns through a model call, keeping recent turns verbatim. Writes a compaction marker message; the stored messages are never changed. Without `force` it does nothing below the threshold. Spends model tokens: runs only when the user asked or a turn needs it.",
  input: Schema.Struct({
    threadId: Schema.String,
    agent: Schema.optionalKey(Schema.String),
    model: Schema.optionalKey(ModelId),
    force: Schema.optionalKey(Schema.Boolean),
    /** Makes a retried compaction return the marker an earlier attempt wrote instead of writing a second one. */
    idempotencyKey: Schema.optionalKey(Schema.String),
  }),
  output: CompactResult,
  error: Schema.Union([AgentNotFound, AgentModelMissing, AgentLoopFailure, ...ThreadErrors]),
})

const EventBase = { runId: Schema.String, threadId: Schema.String, step: Count }

/** Live progress of turns in this process. Durable state is in the thread and the run journal; these are the partial updates. */
export const AgentEvent = Schema.Union([
  Schema.TaggedStruct('StepStarted', EventBase),
  Schema.TaggedStruct('TextDelta', { ...EventBase, delta: Schema.String }),
  Schema.TaggedStruct('ReasoningDelta', { ...EventBase, delta: Schema.String }),
  Schema.TaggedStruct('ToolCalled', { ...EventBase, callId: Schema.String, operationId: Schema.String, input: Schema.Json }),
  Schema.TaggedStruct('ToolFinished', { ...EventBase, callId: Schema.String, isError: Schema.Boolean }),
  Schema.TaggedStruct('ApprovalNeeded', { ...EventBase, callId: Schema.String, reason: Schema.String }),
  Schema.TaggedStruct('Compacted', { ...EventBase, pruned: Count, summarizedThrough: Schema.NullOr(Count) }),
  Schema.TaggedStruct('StepFinished', { ...EventBase, finishReason: Schema.String, messageSeq: Schema.NullOr(Count) }),
  Schema.TaggedStruct('TurnFinished', { ...EventBase, stopReason: Schema.Literals(['stop', 'max-steps', 'interrupted', 'rejected']) }),
  /** A steering message moved: `queued` when posted, `delivered` when a model call's prompt includes it, `applied` once that call answered. */
  Schema.TaggedStruct('SteerDelivery', { ...EventBase, messageId: Schema.String, messageSeq: Count, mode: SteerMode, state: SteerState }),
])
export type AgentEvent = typeof AgentEvent.Type

/**
 * One progress delivery and the durable cursor it came from: the offset of the event bus record that holds it. A client
 * that comes back passes the last cursor it saw as `after` and gets everything after it, once, from any process on the
 * home — the resume token of a turn it attached to.
 */
export const AgentDelivery = Schema.TaggedStruct('Delivery', { cursor: Count, event: AgentEvent })
export type AgentDelivery = typeof AgentDelivery.Type

/**
 * What `agent.events` sends: a `Delivery`, or `Lagged` when this watcher fell further behind than the bus retains.
 * The partial updates in the lagged range are gone; the completed steps are in the thread (`messages.watch`).
 */
export const AgentEventsOutput = Schema.Union([AgentDelivery, BusLagged])
export type AgentEventsOutput = typeof AgentEventsOutput.Type

/** For watchers that only render progress: keeps the deliveries, drops `Lagged` (the thread has the completed steps). */
export const isAgentProgress = (output: AgentEventsOutput): output is AgentDelivery => output._tag !== 'Lagged'

export const agentEvents = defineOperation({
  id: 'agent.events',
  kind: 'subscription',
  description:
    'Progress of agent turns (deltas, tool calls, approvals, compaction), filtered by run or thread. Each delivery carries the `cursor` it came from: pass it as `after` to resume where another client stopped. `Lagged` says a watcher fell behind.',
  input: Schema.Struct({
    runId: Schema.optionalKey(Schema.String),
    threadId: Schema.optionalKey(Schema.String),
    /** The `cursor` of the last delivery this client saw: everything after it is delivered first, then the turn live. */
    after: Schema.optionalKey(Count),
  }),
  output: AgentEventsOutput,
  // Progress only, never the state a subscriber must reconstruct: one shared run per (thread, run) serves every
  // watcher, each of which sees the events from the moment it subscribed, as it did with a source of its own.
  fanout: true,
})

const ToolRef = Schema.Struct({ operationId: Schema.String, toolName: Schema.String })

export const AgentToolset = Schema.Struct({
  agent: Schema.String,
  /** `none`: no catalog; `eager`: the catalog is in every call; `deferred`: found through `tools_search`. */
  mode: Schema.Literals(['none', 'eager', 'deferred']),
  /** Tools in every model call: the agent's `tools` (plus `tools_search` when deferred, plus the catalog when eager). */
  alwaysLoaded: Schema.Array(ToolRef),
  /** Catalog tools a search in this thread found, offered in full from then on (deferred mode, with `threadId`). */
  loaded: Schema.Array(ToolRef),
  /** `operations` (the catalog's ids) only when the input asks with `catalog: true`. */
  catalog: Schema.Struct({ size: Count, estimatedTokens: Count, operations: Schema.optionalKey(Schema.Array(Schema.String)) }),
  /** What the next model call offers: tool count and estimated schema tokens. */
  offered: Schema.Struct({ tools: Count, estimatedTokens: Count }),
})
export type AgentToolset = typeof AgentToolset.Type

export const agentTools = defineOperation({
  id: 'agent.tools',
  kind: 'query',
  description:
    "An agent's resolved tool set: the always-loaded tools, the deferred catalog's size and token cost, and with `threadId` the catalog tools a search in that thread loaded.",
  input: Schema.Struct({
    agent: Schema.optionalKey(Schema.String),
    threadId: Schema.optionalKey(Schema.String),
    /** Also list the catalog's operation ids (code mode lets a program call any of them). */
    catalog: Schema.optionalKey(Schema.Boolean),
  }),
  output: AgentToolset,
  error: Schema.Union([AgentNotFound, AgentLoopFailure, ...ThreadErrors]),
})

/**
 * The operations of this module. `agent.context` (`./context`) and the plan-mode operations (`./modes`) live in their own
 * modules so a client that imports these contracts (the web entry) does not carry their schemas; the plugin registers all.
 */
export const operations = [agentRun, agentSteer, agentInterrupt, agentsList, agentsGet, agentTools, contextCompact, agentEvents, agentContextInject] as const
