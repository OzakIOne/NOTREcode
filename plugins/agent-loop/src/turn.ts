import {
  type AnyOperation,
  type ApprovalIssuerShape,
  CurrentPin,
  type Invocation,
  Kernel,
  ParticipantSchema,
  type Participant,
  WireError,
  withApproval,
  withInvocation,
} from '@maocode/kernel'
import { invoke } from '@maocode/kernel'
import { activity, awaitApproval, awaitEvent, RunScope, StepRecords } from '@maocode/runs/authoring'
import { modelsLimits } from '@maocode/models'
import type { Finish } from '@maocode/models/contracts'
import { type MessagePart, type ModelChange, modelChangePartKind, messagesList } from '@maocode/threads/contracts'
import { Deferred, Effect, Ref, Schema } from 'effect'
import { toolsSearch } from '@maocode/mcp/contracts'
import { assemblePrompt } from './context.ts'
import { StoredContextInjection } from './context-injection.ts'
import { agentSafePointRecord, type AgentEvent, AgentLoopFailure, type AgentMode, contextCompact } from './contracts.ts'
import { DeferredTools } from './deferred.ts'
import { callModel, postOnce } from './engine.ts'
import { ModelRecord } from './model-record.ts'
import { Conversation, partKinds, type StepMeta } from './history.ts'
import { memoryForPrompt } from './memory.ts'
import type { FrozenPrefixes } from './prompt-prefix.ts'
import { AgentPresets } from './presets.ts'
import { agentStopCheck, PresetOverlay, StopCheckOutput, ToolFeedback, type ToolFeedbackNote } from './seams.ts'
import { makeStepRecorder, replayModelStep } from './step-record.ts'
import type { ResolvedAgent, Settings } from './settings.ts'
import { ThreadSettings } from './thread-settings.ts'
import type { Steering } from './steering.ts'
import { scheduleTools, type ToolSlot } from './tool-scheduler.ts'

export const TurnInput = Schema.Struct({
  threadId: Schema.String,
  agent: Schema.String,
  model: Schema.String,
  /** The participant the agent acts for. */
  user: ParticipantSchema,
  project: Schema.NullOr(Schema.String),
  /** The thread's preset as `agent.run` resolved it: fixed for the turn, so a `set` mid-turn applies from the next one. */
  preset: Schema.optionalKey(PresetOverlay),
  /**
   * The model the caller named (`agent.run { model }`), `null` when the thread, the preset or the agent chose it: a later
   * turn (a follow-up, a steer after the turn ended) keeps a named model and re-resolves any other. Absent on turns
   * recorded before presets, which keep their model.
   */
  requestedModel: Schema.optionalKey(Schema.NullOr(Schema.String)),
})
export type TurnInput = typeof TurnInput.Type

export const TurnOutput = Schema.Struct({
  steps: Schema.Int,
  stopReason: Schema.Literals(['stop', 'max-steps', 'rejected']),
  /** Highest thread seq the last model call saw; messages after it that the agent did not write are still pending. */
  seenThrough: Schema.Int,
})
export type TurnOutput = typeof TurnOutput.Type

const ToolCallRecord = Schema.Struct({ callId: Schema.String, toolName: Schema.String, operationId: Schema.NullOr(Schema.String), input: Schema.Json })
type ToolCallRecord = typeof ToolCallRecord.Type

const ModelStep = Schema.Struct({
  interrupted: Schema.Boolean,
  toolCalls: Schema.Array(ToolCallRecord),
  finishReason: Schema.NullOr(Schema.String),
  promptThrough: Schema.Int,
  messageSeq: Schema.NullOr(Schema.Int),
})

const ToolOutcome = Schema.Union([
  Schema.TaggedStruct('Done', { output: Schema.Json, isError: Schema.Boolean }),
  Schema.TaggedStruct('NeedsApproval', { reason: Schema.String }),
])
type ToolOutcome = typeof ToolOutcome.Type

const Nothing = Schema.Struct({})
const Seq = Schema.Int

/** `reviews.open` and `reviews.decision` (`@maocode/reviews`), by id: the loop works without the reviews plugin. */
const GateOutcome = Schema.Union([Schema.TaggedStruct('Off', {}), Schema.TaggedStruct('Gated', { reviewId: Schema.String, event: Schema.String })])
const ReviewStatus = Schema.Struct({ status: Schema.Literals(['reviewing', 'pending', 'accepted', 'changes-requested', 'rejected']) })
const decodeReviewStatus = Schema.decodeUnknownEffect(ReviewStatus)
const decodeGate = Schema.decodeUnknownEffect(GateOutcome)
/** How long a held turn waits for its review's wake before it reads the stored decision again. */
const reviewRecheck = '5 minutes'

/** `envelopes.invoke` (`@maocode/reviews`): an approval envelope admitted the call and ran it, or the call is outside it. */
const EnvelopeAdmission = Schema.Union([
  Schema.TaggedStruct('Outside', { reason: Schema.String }),
  Schema.TaggedStruct('Admitted', {
    envelopeId: Schema.String,
    outcome: Schema.Union([
      Schema.TaggedStruct('Done', { output: Schema.Json, isError: Schema.Boolean }),
      Schema.TaggedStruct('Asked', { reason: Schema.String }),
    ]),
  }),
])
const decodeAdmission = Schema.decodeUnknownOption(EnvelopeAdmission)

/** True when the kernel has the operation: optional seams are called only when a plugin provides them. */
const registered = (operationId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => Effect.map(Effect.option(kernel.operation(operationId)), operation => operation._tag === 'Some'))

/**
 * True when another plugin changes what `agent.stopCheck` answers. The loop's own default impl always says "stop", and
 * guards or observers (tracing, audit) do not change that, so without such a contribution the check is skipped and the
 * turn journals nothing for it.
 */
const stopCheckContributed = (invocation: Invocation) =>
  Effect.flatMap(Effect.service(Kernel), kernel =>
    Effect.map(
      Effect.option(kernel.explain(agentStopCheck, invocation)),
      plan => plan._tag === 'Some' && plan.value.steps.some(step => step.plugin !== 'agent-loop' && step.phase !== 'admit' && step.phase !== 'observe'),
    ),
  )

const encodeWireError = Schema.encodeUnknownEffect(Schema.toCodecJson(WireError))
const toJson = Schema.decodeUnknownEffect(Schema.Json)

/** Who an agent acts as: itself, for the user who started the turn, scoped to the thread. */
const agentInvocation = (input: {
  readonly agent: ResolvedAgent
  readonly user: Participant
  readonly threadId: string
  readonly project: string | undefined
  readonly correlationId: string
}): Invocation => ({
  participant: { id: input.agent.participantId, kind: 'agent', onBehalfOf: input.user },
  scope: input.project === undefined ? { thread: input.threadId } : { project: input.project, thread: input.threadId },
  correlationId: input.correlationId,
})

export interface TurnDeps {
  readonly settings: Settings
  readonly publish: (event: AgentEvent) => Effect.Effect<void>
  /** In-process cut of a model call in flight; registered per drive, completed by agent.interrupt. */
  readonly registerAbort: (runId: string) => Effect.Effect<Deferred.Deferred<void>>
  readonly unregisterAbort: (runId: string) => Effect.Effect<void>
  /** Steering delivery states and the `now` cut (`agent.steer`). */
  readonly steering: Steering
  /** Mints the grant an approved tool call re-runs with; `undefined` when the kernel does not trust this plugin to approve. */
  readonly approvals: ApprovalIssuerShape | undefined
  /** The per-thread frozen prompt prefix, shared with `agent.context` and `context.compact`. */
  readonly prefixes: FrozenPrefixes
  /**
   * Under the thread's lock: `true` when input arrived the turn has not seen; otherwise the turn's journal is ended, so
   * `agent.run` starts a new turn instead of joining this one.
   */
  readonly closeTurn: (input: {
    readonly runId: string
    readonly threadId: string
    readonly seenThrough: number
    readonly selfId: string
  }) => ReturnType<typeof hasPending>
  /** Marks the turn ended (a resumed turn replays its journaled close). */
  readonly markEnded: (runId: string) => Effect.Effect<void>
}

/** What a tool call becomes when a `now` steer cancels or skips it: an error result the model reads before the message. */
const steeredAway = (started: boolean): ToolOutcome => ({
  _tag: 'Done',
  output: {
    error: started
      ? 'cancelled: the user sent a message that interrupts this call; read it, then decide whether to call again'
      : 'skipped: the user sent a message before this call started; read it, then decide whether to call it',
  },
  isError: true,
})

/** True when someone other than the agent posted after `seenThrough`: the turn has input it has not answered. */
export const hasPending = (input: { readonly threadId: string; readonly seenThrough: number; readonly selfId: string }) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const page = yield* kernel.invoke(messagesList, { thread: input.threadId, cursor: input.seenThrough, limit: 500 })
    return page.messages.some(
      message => StoredContextInjection.recipient(message) === undefined && !(message.author.kind === 'agent' && message.author.id === input.selfId),
    )
  })

/**
 * The input a grant covers: the decoded input, whose key order is the schema's, not the model's. An undecodable input
 * falls back to its raw form, so the grant never matches and the kernel reports `InvalidInput` as usual.
 */
const grantInputOf = (operation: AnyOperation, input: typeof Schema.Json.Type) =>
  Schema.decodeUnknownEffect(Schema.toCodecJson(operation.input))(input).pipe(Effect.orElseSucceed((): unknown => input))

/**
 * Runs one tool call as an operation. Approval asks come back as `NeedsApproval`; every other refusal or failure is an
 * error result for the model. A `tools.search` is scoped to the agent's catalog.
 */
/**
 * A call that asked for approval, offered to the thread's approval envelope: `Done` when the envelope admitted and ran it
 * (its grant comes from the envelopes plugin's issuer, never from here), `undefined` when it is outside or no plugin offers
 * envelopes, so the call parks as before.
 */
const viaEnvelope = (call: ToolCallRecord, as: Invocation) =>
  Effect.gen(function* () {
    if (call.operationId === null || !(yield* registered('envelopes.invoke'))) return undefined
    const kernel = yield* Kernel
    const admission = decodeAdmission(
      yield* kernel.invokeEncoded('envelopes.invoke', { operationId: call.operationId, input: call.input }).pipe(withInvocation(as)),
    )
    if (admission._tag === 'None' || admission.value._tag === 'Outside' || admission.value.outcome._tag === 'Asked') return undefined
    return { _tag: 'Done', output: admission.value.outcome.output, isError: admission.value.outcome.isError } satisfies ToolOutcome
  }).pipe(Effect.catchCause(cause => Effect.as(Effect.logWarning('the approval envelope check failed; the call asks as usual', cause), undefined)))

/** Plan mode is read-only: a mutation the model calls anyway (by name, from an older step) is refused with what to do instead. */
const planRefusal = (operationId: string): ToolOutcome => ({
  _tag: 'Done',
  output: {
    error: `plan mode is read-only, so ${operationId} was not run. Describe this change in your plan instead; the user approves the plan (agent.plan.approve, or /plan off) to switch to build mode and carry it out.`,
  },
  isError: true,
})

/** Notes hooks added while the call ran go into the result the model reads, beside the operation's own output. */
const withFeedback = (outcome: ToolOutcome, notes: ReadonlyArray<ToolFeedbackNote>): ToolOutcome =>
  outcome._tag !== 'Done' || notes.length === 0
    ? outcome
    : {
        ...outcome,
        output: {
          result: outcome.output,
          hookFeedback: notes.map(note => `${note.kind === 'block' ? 'Blocked by' : 'Context from'} ${note.source}: ${note.text}`),
        },
      }

const runTool = (call: ToolCallRecord, as: Invocation, agent: ResolvedAgent, mode: AgentMode) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    if (call.operationId === null)
      return {
        _tag: 'Done',
        output: { error: `unknown tool ${call.toolName}; call one of the offered tools, or find it with tools_search when offered` },
        isError: true,
      } satisfies ToolOutcome
    if (mode === 'plan') {
      const operation = yield* Effect.option(kernel.operation(call.operationId))
      if (operation._tag === 'None' || operation.value.kind !== 'query') return planRefusal(call.operationId)
    }
    const input = call.operationId === toolsSearch.id ? yield* DeferredTools.scopeSearch(agent, call.input) : call.input
    const notes = yield* Ref.make<ReadonlyArray<ToolFeedbackNote>>([])
    const feedback = { add: (note: ToolFeedbackNote) => Ref.update(notes, current => [...current, note]) }
    const outcome = yield* kernel.invokeEncoded(call.operationId, input).pipe(
      withInvocation(as),
      Effect.provideService(ToolFeedback, feedback),
      Effect.flatMap(toJson),
      Effect.map((output): ToolOutcome => ({ _tag: 'Done', output, isError: false })),
      Effect.catch(error =>
        Effect.gen(function* () {
          if (error._tag === 'ApprovalRequired') return { _tag: 'NeedsApproval', reason: error.reason } satisfies ToolOutcome
          if (error._tag === 'SchemaError') return yield* Effect.die(error)
          const output = yield* Effect.orDie(Effect.flatMap(encodeWireError(error), toJson))
          return { _tag: 'Done', output, isError: true } satisfies ToolOutcome
        }),
      ),
    )
    return withFeedback(outcome, yield* Ref.get(notes))
  })

/** The body of an `agent.turn` run: model call, tool calls, repeat, each step journaled so a resume skips what committed. */
export const turnBody = (deps: TurnDeps) => (input: TurnInput) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const scope = yield* RunScope
    const runId = scope.runId
    // Read once per turn: a thread setting changed mid-turn applies from the next turn.
    const overrides = yield* ThreadSettings.overrides(input.threadId)
    const agent: ResolvedAgent = AgentPresets.withPreset(ThreadSettings.agentFor(yield* deps.settings.agent(input.agent), overrides), input.preset)
    const user: Participant = input.user
    const project = input.project ?? undefined
    const as = agentInvocation({ agent, user, threadId: input.threadId, project, correlationId: runId })
    const compaction = ThreadSettings.compactionFor(deps.settings, overrides)
    const mode = ThreadSettings.modeFor(deps.settings, overrides)
    const reasoningEffort = yield* ThreadSettings.reasoningEffortFor(input.threadId)
    const cache = deps.settings.promptCache
    const promptOptions = {
      threadId: input.threadId,
      agent,
      model: input.model,
      memory: deps.settings.memory,
      project,
      mode,
      dropTools: deps.settings.droppedTools(agent, input.model),
      frozen: cache.enabled ? deps.prefixes : undefined,
    }
    // A replay never calls the model, and must not take over the abort a live drive of the same run registered.
    const replaying = scope.mode === 'replay'
    const abort = replaying ? yield* Deferred.make<void>() : yield* deps.registerAbort(runId)
    if (!replaying) yield* Effect.addFinalizer(() => deps.unregisterAbort(runId))
    const base = { runId, threadId: input.threadId }
    const recorder = makeStepRecorder()
    /**
     * Declares where this turn can be continued from, right after the receipt the journal already holds: step 1's model
     * answer, then its tool results. A move parks the turn after one of them (`runs.movePark`) and a resume replays it
     * instead of calling the model or the tool again.
     */
    const declareSafePoint = (step: number, promptThrough: number) =>
      scope.mode === 'forward' ? scope.record(agentSafePointRecord, { step, promptThrough }) : Effect.void
    // Set once a compaction this turn could not bring the prompt under the threshold: a retry each step would only burn
    // a summary per step for the same result, so the turn stops asking.
    const stalledCompaction = yield* Ref.make<string | undefined>(undefined)
    // The thread's last recorded model, read once per turn on the first answer: undefined until then.
    const lastModel = yield* Ref.make<ModelChange | null | undefined>(undefined)
    const modelChangeFor = (finish: Finish) =>
      Effect.gen(function* () {
        const known = yield* Ref.get(lastModel)
        const last = known === undefined ? yield* ModelRecord.latest(input.threadId) : known
        const change = ModelRecord.next({ last, finish, requested: input.model, by: input.user.id, runId })
        yield* Ref.set(lastModel, change ?? last)
        return change
      })
    const params = { cache: cache.enabled ? { key: input.threadId, ttl: cache.ttl ?? null } : null, maxSteps: agent.maxSteps, approvalMode: agent.approvalMode }

    const modelStep = (step: number, key: string) =>
      Effect.gen(function* () {
        yield* deps.publish({ _tag: 'StepStarted', ...base, step })
        const readMemory = yield* Effect.cached(memoryForPrompt({ threadId: input.threadId, project, maxBytes: deps.settings.memory.maxBytes }))
        const options = { ...promptOptions, readMemory }
        let assembled = yield* assemblePrompt(options)
        const window = yield* invoke(modelsLimits, { model: input.model })
        const windowTokens = compaction.windowOf(input.model, window?.contextWindow ?? null)
        const limit = Math.floor(windowTokens * compaction.threshold)
        if (compaction.enabled && assembled.prompt.estimatedTokens > limit && (yield* Ref.get(stalledCompaction)) === undefined) {
          const result = yield* kernel
            .invoke(contextCompact, { threadId: input.threadId, agent: agent.id, model: input.model, idempotencyKey: `${key}/compact` })
            .pipe(withInvocation(as))
          if (result.compacted) {
            yield* deps.publish({ _tag: 'Compacted', ...base, step, pruned: result.pruned.length, summarizedThrough: result.summarizedThrough })
            assembled = yield* assemblePrompt(options)
          }
          if (result.refusal !== undefined || assembled.prompt.estimatedTokens > limit)
            yield* Ref.set(
              stalledCompaction,
              result.refusal ??
                `Compaction left about ${assembled.prompt.estimatedTokens} tokens, over the ${limit}-token threshold. Next: start a new thread with a handoff, or switch to a model with a larger context window.`,
            )
        }
        const stalled = yield* Ref.get(stalledCompaction)
        // With no history at all the request would still not fit: no provider accepts it, so the turn stops here.
        const fixedTokens = Conversation.estimateTokens({ system: assembled.prompt.system, messages: [], tools: assembled.prompt.tools })
        if (stalled !== undefined && fixedTokens > windowTokens)
          return yield* new AgentLoopFailure({
            message: `The system prompt and tool specs alone take about ${fixedTokens} tokens, more than the ${windowTokens}-token context window of ${input.model}.`,
            hint: stalled,
          })
        const currentMemory = cache.enabled && deps.settings.memory.enabled ? (yield* readMemory)?.text : undefined
        const frozenMemory = assembled.prompt.systemParts.memory
        const updatedMemory = cache.enabled && deps.settings.memory.enabled && frozenMemory !== currentMemory
        const injected = yield* StoredContextInjection.post({
          threadId: input.threadId,
          agent: agent.id,
          step,
          key: `${key}/context`,
          as,
          after: assembled.prompt.history.summary?.throughSeq ?? 0,
          messages: assembled.messages,
          memory: updatedMemory
            ? {
                kind: 'memory',
                key: 'digest',
                text: currentMemory ?? 'No notes are currently in scope. Disregard the earlier memory digest.',
                source: 'agent-loop/memory',
              }
            : undefined,
        })
        if (injected) assembled = yield* assemblePrompt(options)
        const { prompt, toolset } = assembled
        yield* deps.steering.delivered({ ...base, step, through: prompt.through })
        const cut = yield* deps.steering.arm({ threadId: input.threadId, step, through: prompt.through })
        const stepRequest = {
          model: input.model,
          system: prompt.system,
          messages: prompt.messages,
          tools: prompt.tools,
          ...(cache.enabled ? { cache: cache.ttl === undefined ? { key: input.threadId } : { key: input.threadId, ttl: cache.ttl } } : {}),
        }
        const answer = yield* callModel({
          // An effort nothing set sends no field at all, so the provider keeps its own default.
          request: reasoningEffort === undefined ? stepRequest : { ...stepRequest, reasoningEffort },
          as,
          onText: delta => deps.publish({ _tag: 'TextDelta', ...base, step, delta }),
          onReasoning: delta => deps.publish({ _tag: 'ReasoningDelta', ...base, step, delta }),
          abort,
          cut,
        }).pipe(Effect.ensuring(deps.steering.disarm({ threadId: input.threadId, cut })))
        if (!answer.interrupted && !answer.steered) yield* deps.steering.applied({ ...base, step })
        // A cut step keeps its partial text; its tool calls were never complete, so none of them runs.
        const toolCalls: Array<ToolCallRecord> =
          answer.interrupted || answer.steered
            ? []
            : answer.toolCalls.map(call => ({
                callId: call.id,
                toolName: call.name,
                operationId: toolset.operationOf.get(call.name)?.id ?? null,
                input: call.params,
              }))
        const stamp: StepMeta = { runId, step, promptThrough: prompt.through }
        const answered = answer.finish
        const meta: StepMeta =
          answered === undefined ? stamp : { ...stamp, model: { model: answered.model, provider: answered.provider, effort: answered.reasoningEffort ?? null } }
        const content: Array<MessagePart> = []
        if (answer.reasoning.length > 0) content.push({ _tag: 'Extension', kind: partKinds.reasoning, data: { text: answer.reasoning } })
        if (answer.text.length > 0) content.push({ _tag: 'Text', text: answer.text })
        for (const call of toolCalls) content.push({ _tag: 'ToolCall', callId: call.callId, tool: call.operationId ?? call.toolName, input: call.input })
        const change = answer.finish === undefined ? undefined : yield* modelChangeFor(answer.finish)
        if (change !== undefined) content.unshift({ _tag: 'Extension', kind: modelChangePartKind, data: change })
        const posted =
          content.length === 0
            ? null
            : yield* postOnce({ threadId: input.threadId, parts: [{ _tag: 'Extension', kind: partKinds.step, data: meta }, ...content], key, as })
        yield* recorder.record({ name: `step:${step}:model`, prompt, toolset, calls: toolCalls, threadId: input.threadId, params, as })
        for (const call of toolCalls)
          yield* deps.publish({ _tag: 'ToolCalled', ...base, step, callId: call.callId, operationId: call.operationId ?? call.toolName, input: call.input })
        yield* deps.publish({
          _tag: 'StepFinished',
          ...base,
          step,
          finishReason: answer.finishReason ?? (answer.steered ? 'steered' : 'interrupted'),
          messageSeq: posted?.seq ?? null,
        })
        return {
          interrupted: answer.interrupted,
          toolCalls,
          finishReason: answer.finishReason ?? null,
          promptThrough: prompt.through,
          messageSeq: posted?.seq ?? null,
        }
      })

    /** Runs a call, unless a `now` steer arrived after the step's prompt; an interruptible one is cancelled by a later one. */
    const steerableTool = (call: ToolCallRecord, operation: AnyOperation | undefined, at: { readonly step: number; readonly through: number }) =>
      Effect.gen(function* () {
        if (yield* deps.steering.nowPending({ threadId: input.threadId, through: at.through })) return steeredAway(false)
        if (operation === undefined || !deps.settings.steering.interruptible(operation)) return yield* runTool(call, as, agent, mode)
        const cut = yield* deps.steering.arm({ threadId: input.threadId, step: at.step, through: at.through })
        return yield* Effect.raceFirst(runTool(call, as, agent, mode), Effect.as(Deferred.await(cut), steeredAway(true))).pipe(
          Effect.ensuring(deps.steering.disarm({ threadId: input.threadId, cut })),
        )
      })

    const toolStep = (step: number, index: number, call: ToolCallRecord, through: number, slot: ToolSlot) =>
      Effect.gen(function* () {
        // The activity keeps the call it ran in its name, beside its step: the index alone repeats across steps, so a
        // journal that named the call `step:<n>:tool:<i>` could not tell two tools' failures apart (runs.timeline groups
        // repeated failures by activity). It is the tool's operation when the kernel knows one, its name otherwise.
        const name = `step:${step}:tool:${index}:${call.operationId ?? call.toolName}`
        const operation = call.operationId === null ? undefined : yield* kernel.operation(call.operationId)
        // Plan mode refuses mutations outright, so asking for approval first would only make the user answer for nothing.
        const asksFirst = mode === 'build' && agent.approvalMode === 'ask' && operation !== undefined && operation.kind === 'mutation'
        const first = yield* activity(
          name,
          Effect.gen(function* () {
            yield* slot.started
            const tried: ToolOutcome = asksFirst
              ? { _tag: 'NeedsApproval', reason: `agent ${agent.id} asks before every change` }
              : yield* steerableTool(call, operation, { step, through })
            yield* slot.ready(tried._tag === 'NeedsApproval')
            const outcome: ToolOutcome = tried._tag === 'NeedsApproval' ? ((yield* viaEnvelope(call, as)) ?? tried) : tried
            if (outcome._tag === 'NeedsApproval') yield* deps.publish({ _tag: 'ApprovalNeeded', ...base, step, callId: call.callId, reason: outcome.reason })
            return outcome
          }),
          { output: ToolOutcome },
        )
        yield* slot.ready(first._tag === 'NeedsApproval')
        if (first._tag === 'Done') return first
        if (operation === undefined)
          return {
            _tag: 'Done' as const,
            output: { error: `unknown tool ${call.toolName}; call one of the offered tools` },
            isError: true,
          } satisfies ToolOutcome
        // A guard that already names the call (tools-core: "shell.run runs: …") is quoted as is; any other reason says which
        // operation the agent wants to run, so the person approving always knows what they approve.
        const sentence = first.reason.includes(operation.id) ? `${agent.id} — ${first.reason}` : `${agent.id} wants to run ${operation.id}: ${first.reason}`
        const approval = yield* awaitApproval(sentence, { key: name, onReject: 'return' })
        if (approval._tag === 'Rejected') {
          // The rejection is an answer to the model, not the end of the turn: an error result it can read and react to.
          const reason = approval.reason === undefined ? '' : `: ${approval.reason}`
          const output = { error: `the user rejected ${operation.id}${reason}; do not retry this call unless the user asks`, rejectedBy: approval.by }
          return { _tag: 'Done' as const, output, isError: true } satisfies ToolOutcome
        }
        if (deps.approvals === undefined)
          return {
            _tag: 'Done' as const,
            output: {
              error: `approved, but this kernel does not let agent-loop issue approval grants, so ${operation.id} cannot run as the agent; add agent-loop to the kernel's approvalIssuers, or run the call yourself`,
            },
            isError: true,
          } satisfies ToolOutcome
        // The grant admits the guard's Ask for this exact call only, so the call keeps the agent as its participant.
        const grant = deps.approvals.issue({ operationId: operation.id, input: yield* grantInputOf(operation, call.input), by: approval.by })
        const second = yield* activity(`${name}:approved`, runTool(call, as, agent, mode).pipe(withApproval(grant)), { output: ToolOutcome })
        return second._tag === 'Done'
          ? second
          : { _tag: 'Done' as const, output: { error: `still not allowed after approval: ${second.reason}` }, isError: true }
      })

    /**
     * The review gate: when a reviews plugin holds this turn, wait for its decision. A forged or early event finds the
     * review still open and waits again. Returns the decided status, or `undefined` when no gate applies.
     */
    const reviewGate = (step: number, round: number) =>
      Effect.gen(function* () {
        if (!(yield* registered('reviews.open'))) return undefined
        const opened = yield* activity(
          `step:${step}:review`,
          kernel
            .invokeEncoded('reviews.open', {
              runId,
              threadId: input.threadId,
              agent: agent.id,
              startedBy: { id: input.user.id, kind: input.user.kind },
              project: input.project,
              round,
            })
            .pipe(withInvocation(as), Effect.flatMap(decodeGate)),
          { output: GateOutcome },
        )
        if (opened._tag === 'Off') return undefined
        // Read the stored decision before each wait, and wake every few minutes: an event delivered before the run parked
        // is not buffered, so a lost wake costs a short delay instead of a run held forever.
        for (let attempt = 1; ; attempt++) {
          const decided = yield* activity(
            `step:${step}:review:${attempt}:decision`,
            kernel.invokeEncoded('reviews.decision', { reviewId: opened.reviewId }).pipe(withInvocation(as), Effect.flatMap(decodeReviewStatus)),
            { output: ReviewStatus },
          )
          if (decided.status !== 'pending' && decided.status !== 'reviewing') return decided.status
          yield* awaitEvent(opened.event, { key: `step:${step}:review:${attempt}`, timeout: reviewRecheck })
        }
      })

    let seenThrough = 0
    let reviewRound = 0
    let stopContinues = 0
    // A stop check's reason is posted by the loop itself, so the model reads it as input rather than as its own words.
    const stopper: Invocation = { ...as, participant: { id: 'agent-loop/stop-check', kind: 'service' } }
    for (let step = 1; ; step++) {
      if (step > agent.maxSteps) {
        yield* activity(
          `step:${step}:limit`,
          ({ idempotencyKey }) =>
            postOnce({
              threadId: input.threadId,
              parts: [{ _tag: 'Text', text: `Stopped after ${agent.maxSteps} model calls (maxSteps). Send a message or call agent.run to continue.` }],
              key: idempotencyKey,
              as,
            }).pipe(Effect.map(message => message.seq)),
          { output: Seq },
        )
        yield* StepRecords.outsideReplay(Effect.andThen(deps.markEnded(runId), deps.publish({ _tag: 'TurnFinished', ...base, step, stopReason: 'max-steps' })))
        return { steps: agent.maxSteps, stopReason: 'max-steps', seenThrough } satisfies TurnOutput
      }
      const answer = yield* activity(`step:${step}:model`, ({ idempotencyKey }) => modelStep(step, idempotencyKey), {
        output: ModelStep,
        replayCheck: replayModelStep(promptOptions),
      })
      seenThrough = Math.max(seenThrough, answer.promptThrough)
      // The model answer is committed: a move requested during the call stops here, not mid-stream.
      yield* declareSafePoint(step, answer.promptThrough)
      if (answer.interrupted) {
        // The cancel recorded by agent.interrupt applies at this boundary and suspends the run as cancelled.
        yield* activity(`step:${step}:interrupted`, deps.publish({ _tag: 'TurnFinished', ...base, step, stopReason: 'interrupted' }).pipe(Effect.as({})), {
          output: Nothing,
        })
        continue
      }
      if (answer.toolCalls.length === 0) {
        const pending = yield* activity(`step:${step}:pending`, hasPending({ threadId: input.threadId, seenThrough, selfId: agent.participantId }), {
          output: Schema.Boolean,
        })
        if (pending) continue
        reviewRound++
        const reviewed = yield* reviewGate(step, reviewRound)
        // Changes requested: the request is a thread message after this step, so the next model call answers it.
        if (reviewed === 'changes-requested') continue
        if (reviewed === 'rejected') {
          yield* StepRecords.outsideReplay(Effect.andThen(deps.markEnded(runId), deps.publish({ _tag: 'TurnFinished', ...base, step, stopReason: 'rejected' })))
          return { steps: step, stopReason: 'rejected', seenThrough } satisfies TurnOutput
        }
        if (stopContinues < deps.settings.maxStopContinues && (yield* stopCheckContributed(as))) {
          const check = yield* activity(
            `step:${step}:stop-check`,
            kernel
              .invoke(agentStopCheck, { runId, threadId: input.threadId, agent: agent.id, step, stopHookActive: stopContinues > 0 })
              .pipe(withInvocation(as)),
            { output: StopCheckOutput },
          )
          if (check.continue) {
            stopContinues++
            yield* activity(
              `step:${step}:stop-feedback`,
              ({ idempotencyKey }) =>
                postOnce({
                  threadId: input.threadId,
                  parts: [{ _tag: 'Text', text: `A stop hook kept this turn going: ${check.reason ?? 'continue the task'}` }],
                  key: idempotencyKey,
                  as: stopper,
                }).pipe(Effect.map(message => message.seq)),
              { output: Seq },
            )
            continue
          }
        }
        // The last look for input, under the thread lock agent.run claims with: a message that lands after it starts a
        // new turn; one that landed before it is answered by this one.
        const reopened = yield* activity(`step:${step}:close`, deps.closeTurn({ runId, threadId: input.threadId, seenThrough, selfId: agent.participantId }), {
          output: Schema.Boolean,
        })
        if (reopened) continue
        yield* StepRecords.outsideReplay(Effect.andThen(deps.markEnded(runId), deps.publish({ _tag: 'TurnFinished', ...base, step, stopReason: 'stop' })))
        return { steps: step, stopReason: 'stop', seenThrough } satisfies TurnOutput
      }
      const results: Array<MessagePart> = []
      yield* scheduleTools({
        calls: answer.toolCalls,
        concurrency: deps.settings.toolConcurrency,
        isRead: call =>
          Effect.gen(function* () {
            if (call.operationId === null) return false
            const pin = yield* CurrentPin
            const generation = yield* kernel.generation
            // The registry describes the current generation, but the tool itself executes on the run's pin.
            if (pin === undefined || pin.identity !== generation.identity) return false
            const read = yield* kernel.operation(call.operationId).pipe(
              Effect.map(operation => operation.kind === 'query' && operation.approval !== true),
              Effect.catchTag('ResolutionError', () => Effect.succeed(false)),
            )
            return read && (yield* kernel.generation).id === generation.id
          }),
        run: (call, index, slot) =>
          Effect.gen(function* () {
            const outcome = yield* toolStep(step, index, call, answer.promptThrough, slot)
            if (outcome._tag !== 'Done') return
            results.push({ _tag: 'ToolResult', callId: call.callId, output: outcome.output, isError: outcome.isError })
            yield* StepRecords.outsideReplay(deps.publish({ _tag: 'ToolFinished', ...base, step, callId: call.callId, isError: outcome.isError }))
          }),
      })
      const meta: StepMeta = { runId, step, promptThrough: answer.promptThrough }
      yield* activity(
        `step:${step}:results`,
        ({ idempotencyKey }) =>
          postOnce({ threadId: input.threadId, parts: [{ _tag: 'Extension', kind: partKinds.step, data: meta }, ...results], key: idempotencyKey, as }).pipe(
            Effect.map(message => message.seq),
          ),
        { output: Seq },
      )
      // The tool results are committed: the step is complete, and a move requested during the calls stops here.
      yield* declareSafePoint(step, answer.promptThrough)
    }
  }).pipe(Effect.scoped)
