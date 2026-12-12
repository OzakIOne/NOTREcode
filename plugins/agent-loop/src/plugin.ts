import { contributeUi } from '@notrecode/runtime-contracts/ui'
import {
  claimApprovalIssuer,
  contribute,
  contributeEach,
  CurrentInvocation,
  definePlugin,
  isUnaryOperation,
  Kernel,
  type ResolutionError,
  Verdict,
  whenLoaded,
  withInvocation,
} from '@notrecode/kernel'
import { makeApprovalGrants } from '@notrecode/runs'
import { runKind } from '@notrecode/runs/authoring'
import { runsApprove, runsCancel, runsGet, runsList, runsStart, type RunSummary } from '@notrecode/runs/contracts'
import {
  messagesSend,
  type ThreadArchived,
  threadsArchiveHolds,
  type ThreadNotFound,
  type ThreadsStorageFailure,
  threadsGet,
} from '@notrecode/threads/contracts'
import { EventBus, EventTopic } from '@notrecode/events-bus'
import { Cause, Deferred, Effect, Option, Schema, Semaphore, Stream } from 'effect'
import { exposeTools } from '@notrecode/mcp/contracts'
import { modelsRecommend } from '@notrecode/models/contracts'
import { memorySearch } from '@notrecode/memory/contracts'
import { compactThread } from './compaction.ts'
import { assemblePrompt, threadMessages } from './context.ts'
import { contextReport } from './context-report.ts'
import { contextInjectionContributions } from './context-injection.ts'
/** A value with its optional `parentRunId` added only when the caller named one. */
const withParent = <T extends object>(base: T, parentRunId: string | undefined): T & { parentRunId?: string } =>
  parentRunId === undefined ? base : { ...base, parentRunId }

type MutableRunStart = { -readonly [Key in keyof typeof runsStart.input.Type]: (typeof runsStart.input.Type)[Key] }

import { AgentLoopSettings } from './settings-contracts.ts'
import { agentContext } from './context-contracts.ts'
import { agentMode, agentPlanApprove, PlanNotFound, TurnActive } from './mode-contracts.ts'
import { agentLoopExposures } from './exposures.ts'
import { PromptPrefix } from './prompt-prefix.ts'
import {
  AgentEvent,
  agentEvents,
  type AgentInfo,
  agentInterrupt,
  AgentLoopFailure,
  type AgentModelMissing,
  AgentRunNotFound,
  agentRun,
  agentsGet,
  agentsOfThread,
  agentSteer,
  agentsList,
  agentTools,
  type AgentToolset,
  contextCompact,
  NothingToRun,
  operations,
  turnRunKind,
} from './contracts.ts'
import { Conversation } from './history.ts'
import { type ResolvedAgent, resolveSettings } from './settings.ts'
import { ThreadSettings } from './thread-settings.ts'
import { toolsFor } from './default-tools.ts'
import { DeferredTools } from './deferred.ts'
import { toolNameOf } from './tools.ts'
import { makeSteering } from './steering.ts'
import { agentStopCheck } from './seams.ts'
import { AgentPresets } from './presets.ts'
import { hasPending, turnBody, TurnInput, TurnOutput } from './turn.ts'
import { makeCacheWarmer } from './cache-warm.ts'
import { makePreExpiryCompactor } from './pre-expiry-compaction.ts'
import { followInterrupts } from './interrupt-notice.ts'
import { forkTurn } from './turn-fork.ts'
import { questionOperations } from './question-contracts.ts'
import { queueOperations } from './queue-contracts.ts'
import { queueContributions } from './queue.ts'
import { threadListContributions } from './thread-facts.ts'
import { questionContributions } from './questions.ts'
import { turnOperations } from './turn-summary-contracts.ts'
import { turnSummaryContributions } from './turn-summary.ts'
import { WebUi } from './web-views.ts'

/** How an approved plan reaches the agent: the user's instruction, so the build turn treats it as the task. */
const planApprovedPreface = 'The plan below is approved. Switch to building: implement it now, step by step, and verify it.'

/** Partial turn updates on the event bus: every process sharing the bus backend sees them. */
export const agentEventsTopic = EventTopic.make({ name: 'agent.events', schema: AgentEvent })

const activeStates = ['queued', 'running', 'waitingApproval', 'waiting', 'paused'] as const
const decodeTurnInput = Schema.decodeUnknownEffect(Schema.toCodecJson(TurnInput))
const decodeTurnOutput = Schema.decodeUnknownEffect(Schema.toCodecJson(TurnOutput))

const runsFailure = (error: { readonly _tag: string; readonly message: string }) =>
  new AgentLoopFailure({ message: `${error._tag}: ${error.message}`, hint: 'Inspect the run with runs.get or runs.list, then retry.' })

const runErrorTags = ['RunNotFound', 'UnknownRunKind', 'RunStateConflict', 'JournalError', 'StaleEpoch'] as const

const threadErrorTags: ReadonlyArray<string> = ['ThreadNotFound', 'ThreadArchived', 'ThreadsStorageFailure']
/** Thread errors pass through as the contract declares them; anything else a dependency adds becomes an `AgentLoopFailure`. */
const isThreadError = <E extends { readonly _tag: string }>(error: E): error is Extract<E, ThreadNotFound | ThreadArchived | ThreadsStorageFailure> =>
  threadErrorTags.includes(error._tag)

/**
 * The native agent loop: the first implementation of `agent.run`. A turn is a durable `agent.turn` run whose body calls
 * `models.invoke`, runs tool calls as kernel operations and repeats; it registers the run kind, the agent operations,
 * the default `context.compact` and a guard that keeps agents from approving their own runs.
 */
export const agentLoopPlugin = (options: AgentLoopSettings = {}) =>
  definePlugin({
    id: 'agent-loop',
    version: '0.2.0',
    operations: [
      ...operations,
      agentContext,
      agentMode,
      agentPlanApprove,
      agentStopCheck,
      ...turnOperations,
      ...(options.questions?.enabled === false ? [] : questionOperations),
      ...(options.queue?.enabled === false ? [] : queueOperations),
    ],
    setup: Effect.gen(function* () {
      const decoded = yield* Schema.decodeUnknownEffect(AgentLoopSettings)(options)
      const settings = resolveSettings(decoded)
      /**
       * A turn naming no model, on an agent with no default, starts on what `models.recommend` names: the cheapest
       * usable model. The choice lives here so every channel (CLI, REPL, TUI, web, MCP) answers a first message the same
       * way; with nothing to name (no account yet) or no `models.recommend`, the AgentModelMissing hint says how to add one.
       */
      const recommendedModel = (missing: AgentModelMissing) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const recommendation = yield* kernel
            .invoke(modelsRecommend, {})
            .pipe(
              Effect.catchTag('ResolutionError', error =>
                Effect.fail<AgentModelMissing | ResolutionError>(error.kind === 'UnknownOperation' || error.kind === 'MissingImpl' ? missing : error),
              ),
            )
          if (recommendation.recommended === null) return yield* missing
          return recommendation.recommended
        })
      /** The first signed-in subscription's agent, when its runtime is loaded; undefined without one or without models. */
      const subscriptionAgent = Effect.gen(function* () {
        const kernel = yield* Kernel
        return yield* kernel.invoke(modelsRecommend, {}).pipe(
          Effect.map(recommendation => recommendation.agents?.find(agent => !settings.servesAgent(agent))),
          Effect.orElseSucceed(() => undefined),
        )
      })
      const modelFor = (agent: ResolvedAgent, requested: string | undefined) => {
        const named: Effect.Effect<string, AgentModelMissing> = settings.modelFor(agent, requested)
        return Effect.catchTag(named, 'AgentModelMissing', recommendedModel)
      }
      const bus = yield* EventBus
      const forkScope = yield* Effect.scope
      const aborts = new Map<string, Deferred.Deferred<void>>()
      /** Turns this process started and whose follow-up check has not finished, by thread. */
      const active = new Map<string, string>()
      const locks = new Map<string, Semaphore.Semaphore>()
      const lockFor = (threadId: string) => {
        const lock = locks.get(threadId) ?? Semaphore.makeUnsafe(1)
        locks.set(threadId, lock)
        return lock
      }

      const publish = (event: AgentEvent) => bus.publish(agentEventsTopic, event)
      const steering = makeSteering(publish)
      const approvals = Option.getOrUndefined(yield* claimApprovalIssuer)
      const prefixes = PromptPrefix.frozen()
      // Turns whose journal ended (their body is returning): agent.run never joins them, even before the run settles.
      const ended = new Set<string>()
      const body = turnBody({
        closeTurn: input =>
          lockFor(input.threadId).withPermit(
            Effect.gen(function* () {
              const pending = yield* hasPending({ threadId: input.threadId, seenThrough: input.seenThrough, selfId: input.selfId })
              if (!pending) ended.add(input.runId)
              return pending
            }),
          ),
        markEnded: runId => Effect.sync(() => ended.add(runId)),
        remembered: yield* makeApprovalGrants,
        // Nothing is made while warming is off: an install that never turns it on pays no fiber map.
        warmer: settings.promptCache.warmOn ? yield* makeCacheWarmer : undefined,
        // The pre-expiry compaction runs as the turn that armed it, on the thread's own agent and model.
        compactor: settings.promptCache.preExpiryOn
          ? yield* makePreExpiryCompactor(input =>
              Effect.gen(function* () {
                const kernel = yield* Kernel
                yield* kernel.invoke(contextCompact, {
                  threadId: input.threadId,
                  agent: input.agent,
                  model: input.model,
                  force: true,
                  idempotencyKey: `${input.as.correlationId}/pre-expiry-compact`,
                })
              }).pipe(withInvocation(input.as)),
            )
          : undefined,
        settings,
        approvals,
        prefixes,
        publish,
        steering,
        registerAbort: runId =>
          Effect.map(Deferred.make<void>(), deferred => {
            aborts.set(runId, deferred)
            return deferred
          }),
        unregisterAbort: runId => Effect.sync(() => aborts.delete(runId)),
      })

      /** Drops a thread's claim only when it is still this turn's: a newer turn may have claimed it after this one ended. */
      const releaseClaim = (threadId: string, runId: string) => {
        if (active.get(threadId) === runId) active.delete(threadId)
      }

      const lastOwnSeq = (threadId: string, agent: ResolvedAgent) =>
        Effect.map(threadMessages(threadId), messages =>
          messages.reduce(
            (max, message) =>
              message.author.kind === 'agent' && message.author.id === agent.participantId && Conversation.markerOf(message) === undefined
                ? Math.max(max, message.seq)
                : max,
            0,
          ),
        )

      const runningTurn = (threadId: string) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const local = active.get(threadId)
          if (local !== undefined && !ended.has(local)) {
            // Claimed but not created yet reads as queued; one that already ended no longer holds the thread.
            const state = yield* kernel.invoke(runsGet, { runId: local }).pipe(
              Effect.map(run => run.state),
              Effect.catchTag('RunNotFound', () => Effect.succeed<RunSummary['state']>('queued')),
            )
            if (activeStates.some(candidate => candidate === state)) return Option.some({ runId: local, state })
          }
          const runs = yield* kernel.invoke(runsList, { kind: turnRunKind, threadId, states: [...activeStates], limit: 5 })
          return Option.map(Option.fromNullishOr(runs.find(run => !ended.has(run.runId))), run => ({ runId: run.runId, state: run.state }))
        })

      /** After a turn completes: start the next one when messages arrived that it did not see, else release the thread. */
      const continueOrRelease = (threadId: string, run: RunSummary, agent: ResolvedAgent) =>
        lockFor(threadId).withPermit(
          Effect.gen(function* () {
            const kernel = yield* Kernel
            ended.delete(run.runId)
            // agent.run already claimed a newer turn once this one's journal ended: that turn owns the thread now.
            if (active.get(threadId) !== run.runId) return Option.none<string>()
            if (run.state === 'completed') {
              const detail = yield* kernel.invoke(runsGet, { runId: run.runId })
              const output = yield* decodeTurnOutput(detail.output)
              if (yield* hasPending({ threadId, seenThrough: output.seenThrough, selfId: agent.participantId })) {
                const next = crypto.randomUUID()
                active.set(threadId, next)
                return Option.some(next)
              }
            }
            releaseClaim(threadId, run.runId)
            return Option.none<string>()
          }),
        )

      const follow = (input: { readonly runId: string; readonly turn: TurnInput; readonly agent: ResolvedAgent; readonly parentRunId?: string }) => {
        let runId = input.runId
        return Effect.gen(function* () {
          const kernel = yield* Kernel
          let turn = input.turn
          while (true) {
            const startInput: MutableRunStart = { kind: turnRunKind, input: turn, threadId: turn.threadId, runId }
            if (input.parentRunId !== undefined) startInput.parentRunId = input.parentRunId
            const run = yield* kernel.invoke(runsStart, startInput)
            const next = yield* continueOrRelease(input.turn.threadId, run, input.agent)
            if (Option.isNone(next)) return
            runId = next.value
            // A follow-up is a new turn: it runs with the preset the thread has now, and with that preset's model when the
            // preset changed (a model the caller named stays).
            const { preset: previous, ...rest } = turn
            const fresh = yield* turnChoice({ threadId: turn.threadId, agent: input.agent, requested: turn.requestedModel ?? undefined })
            const changed = fresh.preset?.id !== previous?.id || fresh.preset?.model !== previous?.model
            const model = changed && turn.requestedModel !== undefined ? fresh.model : turn.model
            turn = fresh.preset === undefined ? { ...rest, model } : { ...rest, model, preset: fresh.preset }
          }
        }).pipe(
          Effect.onExit(() => Effect.sync(() => releaseClaim(input.turn.threadId, runId))),
          Effect.catchCause(cause => Effect.logWarning('agent turn failed outside its run; inspect it with runs.get', cause)),
        )
      }

      /**
       * The preset and model a new turn of a thread runs with: the caller's model, else the thread's own, else the
       * preset's, else the agent's.
       */
      const turnChoice = (input: { readonly threadId: string; readonly agent: ResolvedAgent; readonly requested: string | undefined }) =>
        Effect.gen(function* () {
          const overrides = yield* ThreadSettings.overrides(input.threadId)
          const preset = yield* AgentPresets.presetFor(input.threadId, input.agent.presetId)
          const model = yield* modelFor(input.agent, input.requested ?? Option.getOrUndefined(overrides.model) ?? preset?.model ?? undefined)
          return { preset, model }
        })

      /**
       * The runtime a model id names (`claude-code/claude-opus-5-5` names `claude-code`): its namespace, when that is the id
       * of an agent another plugin runs. A model of the native loop's own providers names none.
       */
      const runtimeOfModel = (model: string) =>
        Effect.gen(function* () {
          const namespace = model.split('/', 1)[0] ?? ''
          if (namespace === model || namespace === '' || settings.servesAgent(namespace)) return undefined
          const kernel = yield* Kernel
          const agents = yield* kernel.invoke(agentsList, {}).pipe(Effect.orElseSucceed(() => []))
          return agents.some(agent => agent.id === namespace) ? namespace : undefined
        })

      /**
       * The CLI runtimes whose catalog lists a bare model id (`gpt-6.1-sol`, the label a picker shows), as the namespaced
       * id each runs it under. The catalogs the runtimes already know first; when none lists it, each CLI is read once
       * (no tokens), since this process may never have read one and the turn fails without it.
       */
      const runtimesListing = (model: string) =>
        Effect.gen(function* () {
          const known = yield* listingIn(model, false)
          return known.length > 0 ? known : yield* listingIn(model, true)
        })
      const listingIn = (model: string, readModels: boolean) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const agents = yield* kernel.invoke(agentsList, { includeModels: true, readModels }).pipe(Effect.orElseSucceed(() => []))
          return agents
            .filter(
              agent =>
                agent.external === true &&
                agent.enabled !== false &&
                agent.available !== false &&
                (agent.modelChoices ?? []).some(choice => choice.id === model || choice.id === `${agent.id}/${model}`),
            )
            .map(agent => ({ agent: agent.id, model: `${agent.id}/${model}` }))
        })

      /** The thread's own role (`agent-loop.defaultAgent --thread`) when it is a profile of this loop, not a CLI's id. */
      const threadRole = (threadId: string) =>
        Effect.map(ThreadSettings.overrides(threadId), overrides => {
          const id = Option.getOrUndefined(overrides.agent)
          return settings.agents.some(agent => agent.id === id && agent.harness === undefined) ? id : undefined
        })

      const startTurn = (input: typeof agentRun.input.Type) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const caller = yield* CurrentInvocation
          // A model id names its runtime: an unnamed turn that asks for `claude-code/…` runs on claude-code, whatever the
          // thread's or the installation's default agent is (a codex default would refuse that model at once). So does a
          // turn naming a role of this loop's own (the composer's agent select), whose model the model picker chose apart.
          // A thread's own agent and model (`config.set --thread`) apply unless the caller names one; its preset's model
          // comes after both, before the agent's own.
          const overrides = yield* ThreadSettings.overrides(input.threadId)
          const savedRoute = Option.getOrUndefined(overrides.route)
          const threadAgent = Option.getOrUndefined(overrides.agent)
          // So does a thread whose own route or model names a runtime, when nobody names an agent of a CLI (QR#12: a bare
          // `agent.run {threadId}` on a claude-code/haiku thread ran on the native loop, which cannot serve that model).
          const threadModel =
            input.agent === undefined && (threadAgent === undefined || settings.agents.some(agent => agent.id === threadAgent && agent.harness === undefined))
              ? (savedRoute?.model ?? Option.getOrUndefined(overrides.model))
              : undefined
          const askedModel = input.route?.model ?? input.model
          const fromThread = askedModel === undefined && threadModel !== undefined
          const runtimeModel = askedModel ?? threadModel
          const role = input.agent === undefined ? undefined : settings.agents.find(agent => agent.id === input.agent)
          const roleOnly = role !== undefined && role.harness === undefined
          const runtime = (input.agent === undefined || roleOnly) && runtimeModel !== undefined ? yield* runtimeOfModel(runtimeModel) : undefined
          if (runtime !== undefined) {
            // The CLI carries the role's brief: the one named, else the thread's own (`agent-loop.defaultAgent --thread`).
            const carried = roleOnly ? input.agent : yield* threadRole(input.threadId)
            const handed = fromThread
              ? { ...input, agent: runtime, ...(savedRoute === undefined ? { model: threadModel } : { route: savedRoute }) }
              : { ...input, agent: runtime }
            return yield* kernel.invoke(agentRun, carried === undefined || carried === settings.defaultAgentId ? handed : { ...handed, profile: carried })
          }
          const named = input.agent ?? threadAgent
          // No native provider serves a bare id: one a single CLI lists runs there, several name the ids to pick from.
          if (named === undefined && askedModel !== undefined && !askedModel.includes('/') && settings.servesAgent(settings.defaultAgentId)) {
            const listing = yield* runtimesListing(askedModel)
            const [only] = listing
            if (listing.length === 1 && only !== undefined) {
              const asked = input.model === undefined ? { ...input, agent: only.agent } : { ...input, agent: only.agent, model: only.model }
              return yield* kernel.invoke(agentRun, input.route === undefined ? asked : { ...asked, route: { ...input.route, model: only.model } })
            }
            if (listing.length > 1)
              return yield* new AgentLoopFailure({
                message: `${askedModel} is a model of several CLIs (${listing.map(entry => entry.agent).join(', ')}), so no turn was started`,
                hint: `Name the one to run: ${listing.map(entry => `--model ${entry.model}`).join(' or ')}.`,
              })
          }
          // Naming the default agent when it has no model, preset or harness of its own picks nothing: a caller echoing
          // what agents.list marked default (a composer before any pick) gets the same start as one naming no agent.
          const ownsNothing = (id: string) => {
            const entry = settings.agents.find(agent => agent.id === id)
            return (
              id === settings.defaultAgentId && entry !== undefined && entry.model === undefined && entry.presetId === undefined && entry.harness === undefined
            )
          }
          // A thread nobody picked anything for starts on the installation's route ("Use for new threads").
          const unchosen =
            input.route === undefined &&
            savedRoute === undefined &&
            input.model === undefined &&
            (named === undefined || ownsNothing(named)) &&
            Option.isNone(overrides.model)
          const startRoute = unchosen ? yield* ThreadSettings.startRoute : undefined
          if (startRoute !== undefined) {
            // A CLI's model (`codex/gpt-6-sol`) runs on that CLI: its runtime serves the turn on that route.
            const runtime = (yield* kernel.invoke(agentsList, {})).find(agent => agent.external === true && startRoute.model.startsWith(`${agent.id}/`))
            if (runtime !== undefined) return yield* kernel.invoke(agentRun, { ...input, agent: runtime.id, route: startRoute })
          }
          const route = input.route ?? (input.model === undefined || input.model === savedRoute?.model ? savedRoute : undefined) ?? startRoute
          const request = route === undefined ? input : { ...input, route }
          // `agent-loop.defaultAgent` selects an agent by id: a runtime agent (codex, claude-code) is served by its own
          // plugin, so hand the turn to it instead of failing not-found or answering as the native loop in its name.
          if (named === undefined && route === undefined && !settings.servesAgent(settings.defaultAgentId))
            return yield* kernel.invoke(agentRun, { ...input, agent: settings.defaultAgentId })
          // Owner round 37: no setup step picks a model. With nothing chosen, a turn starts on the first signed-in
          // subscription `models.recommend` names, on its CLI's own default model; an API key alone keeps the native loop.
          if (
            named === undefined &&
            settings.nothingChosen &&
            input.model === undefined &&
            input.execution === undefined &&
            route === undefined &&
            Option.isNone(overrides.model)
          ) {
            const subscription = yield* subscriptionAgent
            if (subscription !== undefined) return yield* kernel.invoke(agentRun, { ...input, agent: subscription })
          }
          // A profile on an external harness: the runtime serving that id runs the turn (a binding included), on its CLI's
          // own login and model.
          const harness = settings.agents.find(entry => entry.id === (named ?? settings.defaultAgentId))?.harness
          if (harness !== undefined) return yield* kernel.invoke(agentRun, { ...request, agent: harness, profile: named ?? settings.defaultAgentId })
          // A binding names one CLI profile on one worker: the native loop has neither, so it refuses the turn instead of
          // running it here under a login nobody checked.
          if (input.execution !== undefined)
            return yield* new AgentLoopFailure({
              message: `the native loop cannot run a turn bound to ${input.execution.account} on worker ${input.execution.workerId}`,
              hint: `Name the external runtime that runs that CLI (agent.run with agent: "vibe" or "codex" plus the same execution), or drop \`execution\` to run the turn natively here.`,
            })
          const agent = yield* settings.agent(named)
          const { preset, model } = yield* turnChoice({ threadId: input.threadId, agent, requested: route?.model ?? input.model })
          const thread = yield* kernel.invoke(threadsGet, { thread: input.threadId })
          // The caller's message is posted under the claim, once nothing refuses the turn: a refused run leaves no message.
          const post = (message: NonNullable<typeof input.message>) =>
            Effect.map(kernel.invoke(messagesSend, { thread: thread.id, parts: message.parts }), posted => ({ messageId: posted.id }))
          const claimed = yield* lockFor(thread.id).withPermit(
            Effect.gen(function* () {
              const running = yield* runningTurn(thread.id)
              const posted = input.message === undefined ? {} : yield* post(input.message)
              if (Option.isSome(running)) return { _tag: 'Joined' as const, ...running.value, posted }
              const since = yield* lastOwnSeq(thread.id, agent)
              if (!(yield* hasPending({ threadId: thread.id, seenThrough: since, selfId: agent.participantId })))
                return yield* new NothingToRun({ thread: thread.id, hint: 'Post a message with messages.send (or agent.steer), then call agent.run.' })
              const runId = input.runId ?? crypto.randomUUID()
              active.set(thread.id, runId)
              return { _tag: 'Claimed' as const, runId, posted }
            }),
          )
          if (claimed._tag === 'Joined') return { runId: claimed.runId, started: false, state: claimed.state, ...claimed.posted }
          const plain: TurnInput = {
            threadId: thread.id,
            agent: agent.id,
            model,
            user: caller.participant,
            project: thread.project,
            requestedModel: route?.model ?? input.model ?? null,
            ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }),
          }
          const routed: TurnInput = route === undefined ? plain : { ...plain, route }
          const turn: TurnInput = preset === undefined ? routed : { ...routed, preset }
          if (input.wait !== true) {
            // Journal the run row here, before the drive is forked: a fan-out caller reads the children it started from
            // `runs.children` in the same breath as this call, and a row only the forked drive creates was missing there
            // (plans/work/swarm.md G12). `follow` then finds the row and drives it.
            const created: MutableRunStart = { kind: turnRunKind, input: turn, threadId: thread.id, runId: claimed.runId, deferDrive: true }
            if (input.parentRunId !== undefined) created.parentRunId = input.parentRunId
            yield* kernel.invoke(runsStart, created)
            yield* Effect.forkIn(follow(withParent({ runId: claimed.runId, turn, agent }, input.parentRunId)), forkScope)
            return { runId: claimed.runId, started: true, state: 'queued' as const, ...claimed.posted }
          }
          const waitInput: MutableRunStart = { kind: turnRunKind, input: turn, threadId: thread.id, runId: claimed.runId }
          if (input.parentRunId !== undefined) waitInput.parentRunId = input.parentRunId
          const run = yield* kernel.invoke(runsStart, waitInput).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                ended.delete(claimed.runId)
                releaseClaim(thread.id, claimed.runId)
              }),
            ),
          )
          return { runId: run.runId, started: true, state: run.state, ...claimed.posted }
        }).pipe(Effect.catchTag(runErrorTags, runsFailure))

      const loadTurn = (runId: string) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const detail = yield* kernel.invoke(runsGet, { runId })
          if (detail.kind !== turnRunKind)
            return yield* new AgentRunNotFound({ runId, hint: `run ${runId} is a ${detail.kind} run, not an agent turn; use runs.* for it` })
          return { detail, turn: yield* decodeTurnInput(detail.input) }
        }).pipe(
          Effect.catchTag('RunNotFound', () => Effect.fail(new AgentRunNotFound({ runId, hint: 'List agent turns with runs.list { kind: "agent.turn" }.' }))),
          Effect.catchTag('SchemaError', error =>
            Effect.fail(new AgentLoopFailure({ message: `run ${runId} has an unreadable input: ${error.message}`, hint: 'Start a new turn with agent.run.' })),
          ),
          Effect.catchTag(['UnknownRunKind', 'RunStateConflict', 'JournalError', 'StaleEpoch'], runsFailure),
        )

      const describeAgent = (agent: ResolvedAgent) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const tools = yield* Effect.forEach(yield* toolsFor(agent), operationId =>
            Effect.map(Effect.option(kernel.operation(operationId)), operation => ({
              operationId,
              toolName: toolNameOf(operationId),
              available: Option.isSome(operation) && isUnaryOperation(operation.value),
            })),
          )
          const info: AgentInfo = {
            id: agent.id,
            name: agent.name,
            glyph: agent.glyph,
            tone: agent.tone ?? null,
            enabled: agent.enabled,
            instructions: agent.instructions,
            reasoningEffort: agent.reasoningEffort ?? null,
            preset: agent.presetId ?? null,
            harness: agent.harness ?? null,
            description: agent.description,
            model: agent.model ?? null,
            account: agent.account ?? null,
            fallbacks: agent.fallbacks,
            systemPrompt: agent.systemPrompt,
            tools,
            approvalMode: agent.approvalMode,
            maxSteps: agent.maxSteps ?? null,
            isDefault: agent.isDefault,
          }
          return info
        })

      /** A thread's mode is its `agent-loop.mode` setting, written like `notre config set --thread` does. */
      const setThreadMode = (threadId: string, mode: 'build' | 'plan') =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const hint = 'Load the config built-in (it serves config.set), or run `notre config set agent-loop.mode <build|plan> --thread <id>`.'
          if (Option.isNone(yield* Effect.option(kernel.operation('config.set'))))
            return yield* new AgentLoopFailure({ message: 'config.set is not loaded, so the thread mode cannot be saved', hint })
          yield* kernel
            .invokeEncoded('config.set', { key: 'agent-loop.mode', value: mode, scope: 'thread', thread: threadId })
            .pipe(Effect.mapError(error => new AgentLoopFailure({ message: `saving the thread mode failed: ${error._tag}`, hint })))
        })

      const dependencyFailure = (what: string) => (error: { readonly _tag: string; readonly message: string }) =>
        new AgentLoopFailure({ message: `${what} failed: ${error._tag}: ${error.message}`, hint: `Check the plugin that provides ${what}, then retry.` })

      const turnSummary = yield* turnSummaryContributions(decoded.turnSummary ?? {})
      const questions = decoded.questions?.enabled === false ? [] : yield* questionContributions(decoded.questions ?? {})
      const queue = decoded.queue?.enabled === false ? undefined : yield* queueContributions
      // The queue's follower sends a thread's next queued message when its turn completes; it lives as long as the plugin.
      if (queue !== undefined)
        yield* Effect.forkScoped(queue.follow.pipe(Effect.catchCause(cause => Effect.logWarning(`the message queue stopped: ${Cause.pretty(cause)}`))))
      yield* Effect.forkScoped(
        followInterrupts(publish).pipe(Effect.catchCause(cause => Effect.logWarning(`the stop notices stopped: ${Cause.pretty(cause)}`))),
      )

      /** A thread whose last turn failed has work nobody finished: auto-archive would hide the failure. */
      const failedTurnHold = whenLoaded(
        contribute(threadsArchiveHolds).finalize({
          name: 'agent-loop-failed-turn',
          map: (output, input) =>
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const [last] = yield* kernel.invoke(runsList, { kind: turnRunKind, threadId: input.thread, limit: 1 })
              if (last === undefined || last.state !== 'failed') return output
              return {
                holds: [
                  ...output.holds,
                  {
                    by: 'agent-loop',
                    reason: `the last turn (${last.runId}) failed${last.reason === null ? '' : `: ${last.reason.slice(0, 300)}`}`,
                    hint: 'Read it with notre runs inspect, then send the thread a message to retry, or archive it by hand.',
                  },
                ],
              }
            }).pipe(
              Effect.catchTag(['JournalError', 'RunNotFound', 'RunStateConflict', 'StaleEpoch', 'UnknownRunKind'], error =>
                Effect.succeed({
                  holds: [
                    ...output.holds,
                    { by: 'agent-loop', reason: `the last turn could not be read: ${error._tag}`, hint: 'Check it with notre runs list.' },
                  ],
                }),
              ),
            ),
        }),
      )

      const contributions = [
        ...turnSummary,
        ...questions,
        ...(queue?.contributions ?? []),
        failedTurnHold,
        ...threadListContributions,
        // DSH's `/plan` and `/compact` in the composer's menus.
        contributeUi({
          plugin: 'agent-loop',
          part: 'commands',
          entries: [
            // The composer's `@` lists the agents the Agents panel shows (`available` not false: a CLI agent whose CLI this
            // machine lacks is left out of both), minus the ones turned off there; each row wears its agent's glyph.
            {
              _tag: 'MentionSource',
              plugin: 'agent-loop',
              id: 'agent-loop.agents',
              kind: 'agent',
              title: 'Agents',
              icon: 'bot',
              iconField: 'glyph',
              rank: 40,
              operation: 'agents.list',
              input: {},
              target: 'id',
              // The Agents panel's row: its name, its @handle beside it, then its description.
              label: ['{name}', '{id}'],
              handle: ['@{id}'],
              detail: ['{description}'],
              search: ['{id} {name} {description}'],
              skip: [
                { field: 'enabled', equals: false },
                { field: 'available', equals: false },
              ],
              chip: {
                read: { operation: 'agents.list', input: {}, match: 'id' },
                label: ['{name}', '{id}'],
                prefix: '@',
                card: ['{description}', '{model}'],
                tone: 'tone',
              },
            },
            {
              _tag: 'ComposerCommand',
              plugin: 'agent-loop',
              id: 'agent-loop.plan',
              slash: 'plan',
              title: 'Plan mode',
              description: 'Enter or leave plan mode',
              icon: 'plan',
              section: 'commands',
              run: { _tag: 'Operation', operation: 'agent.mode', input: { threadId: '{threadId}', mode: 'toggle' } },
              needsThread: true,
              more: true,
            },
            {
              _tag: 'ComposerCommand',
              plugin: 'agent-loop',
              id: 'agent-loop.compact',
              slash: 'compact',
              title: 'Compact',
              description: 'Compact older conversation history',
              icon: 'compact',
              section: 'commands',
              // Asked for by name, so it compacts now: below the threshold `context.compact` would do nothing.
              run: { _tag: 'Operation', operation: 'context.compact', input: { threadId: '{threadId}', force: true } },
              needsThread: true,
            },
          ],
        }),
        ...runKind({
          kind: turnRunKind,
          description: 'One native agent turn: model calls and tool calls on a thread until the model stops.',
          input: TurnInput,
          output: TurnOutput,
          startOperation: agentRun.id,
          run: body,
          fork: forkTurn,
        }),
        contribute(agentRun).impl({ name: 'native', strength: 'default', run: startTurn }),
        contribute(agentSteer).impl({
          name: 'native',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const { detail, turn } = yield* loadTurn(input.runId)
              const mode = input.mode ?? 'next-step'
              const message = yield* kernel.invoke(messagesSend, { thread: turn.threadId, parts: [{ _tag: 'Text', text: input.text }] })
              const sent = { messageSeq: message.seq, messageId: message.id, mode }
              // Queued before any turn can read it, so the turn that does always reports it delivered.
              yield* steering.queue({ runId: detail.runId, threadId: turn.threadId, messageId: message.id, seq: message.seq, mode })
              const state = (yield* kernel.invoke(runsGet, { runId: detail.runId })).state
              if (activeStates.some(candidate => candidate === state)) return { runId: detail.runId, ...sent, delivered: 'next-step' as const }
              // A new turn: a model the caller named stays; otherwise the thread's current choice (its preset's model
              // included) applies. Turns recorded before presets keep their model.
              const model = turn.requestedModel === undefined ? turn.model : (turn.requestedModel ?? undefined)
              const started = yield* kernel.invoke(
                agentRun,
                model === undefined ? { threadId: turn.threadId, agent: turn.agent } : { threadId: turn.threadId, agent: turn.agent, model },
              )
              return {
                runId: started.runId,
                ...sent,
                delivered: started.runId === detail.runId ? ('next-step' as const) : ('new-run' as const),
              }
            }).pipe(Effect.catchTag(runErrorTags, runsFailure)),
        }),
        contribute(agentInterrupt).impl({
          name: 'native',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const kernel = yield* Kernel
              yield* loadTurn(input.runId)
              const cancelled = yield* kernel.invoke(
                runsCancel,
                input.reason === undefined ? { runId: input.runId } : { runId: input.runId, reason: input.reason },
              )
              const abort = aborts.get(input.runId)
              if (abort !== undefined) yield* Deferred.succeed(abort, undefined)
              return { runId: input.runId, state: cancelled.run.state }
            }).pipe(Effect.catchTag(runErrorTags, runsFailure)),
        }),
        contribute(agentsList).impl({ name: 'configured', strength: 'default', run: () => Effect.forEach(settings.agents, describeAgent) }),
        ...contextInjectionContributions,
        // An agent running an `own`-memory preset recalls its own role's notes first when it did not name a role itself.
        whenLoaded(
          contribute(memorySearch).prepare({
            name: 'preset-role',
            map: input =>
              Effect.gen(function* () {
                if (input.role !== undefined) return input
                const invocation = yield* CurrentInvocation
                const threadId = invocation.scope.thread
                // A person searching memory names the role themselves; only the agent's own recall is scoped by its preset.
                if (threadId === undefined || invocation.participant.kind !== 'agent') return input
                // A broken preset must not break a search: the ranking falls back to every note.
                const preset = yield* AgentPresets.presetFor(threadId).pipe(Effect.orElseSucceed(() => undefined))
                return preset?.memory === 'own' ? { ...input, role: preset.id } : input
              }),
          }),
        ),
        contribute(agentStopCheck).impl({ name: 'stop', strength: 'default', run: () => Effect.succeed({ continue: false, reason: null }) }),
        contribute(agentsGet).impl({
          name: 'configured',
          strength: 'default',
          run: input => Effect.flatMap(settings.agent(input.id), describeAgent),
        }),
        contribute(agentsOfThread).impl({
          name: 'configured',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const kernel = yield* Kernel
              yield* kernel.invoke(threadsGet, { thread: input.thread })
              // The agent `agent.run` picks when the caller names none: the thread's own, else the installation's default,
              // which may be another runtime's agent the loop does not hold and so names by id alone.
              const id = Option.getOrUndefined((yield* ThreadSettings.overrides(input.thread)).agent) ?? settings.defaultAgentId
              const held = settings.agents.find(agent => agent.id === id)
              return held === undefined ? { id } : { id, name: held.name, glyph: held.glyph, tone: held.tone ?? null }
            }),
        }),
        contribute(agentContext).impl({
          name: 'native',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const kernel = yield* Kernel
              // The prompt this thread's next turn would send: its own agent, model, mode and compaction settings.
              const overrides = yield* ThreadSettings.overrides(input.threadId)
              const named = ThreadSettings.agentFor(yield* settings.agent(input.agent ?? Option.getOrUndefined(overrides.agent)), overrides)
              const preset = yield* AgentPresets.presetFor(input.threadId, named.presetId)
              const agent = AgentPresets.withPreset(named, preset)
              // The route a turn would take too: the thread's own, else the installation's for an agent with no model of its own.
              const chosen =
                input.model ?? Option.getOrUndefined(overrides.model) ?? Option.getOrUndefined(overrides.route)?.model ?? preset?.model ?? undefined
              const started = chosen === undefined && agent.model === undefined ? (yield* ThreadSettings.startRoute)?.model : undefined
              const model = yield* modelFor(agent, chosen ?? started)
              const thread = yield* kernel.invoke(threadsGet, { thread: input.threadId })
              const { prompt, messages } = yield* assemblePrompt({
                threadId: input.threadId,
                agent,
                model,
                memory: settings.memory,
                project: thread.project ?? undefined,
                role: preset?.memory === 'own' ? preset.id : undefined,
                mode: ThreadSettings.modeFor(settings, overrides),
                dropTools: settings.droppedTools(agent, model),
                frozen: settings.promptCache.enabled ? prefixes : undefined,
              })
              return yield* contextReport({ threadId: input.threadId, prompt, messages, compaction: ThreadSettings.compactionFor(settings, overrides) })
            }).pipe(Effect.catchTag('InstructionsError', dependencyFailure('instructions.resolve'))),
        }),
        contribute(agentTools).impl({
          name: 'native',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              // On a thread, the agent its next turn runs: the thread's own agent and its preset's tool policy.
              const threadId = input.threadId
              const overrides = threadId === undefined ? undefined : yield* ThreadSettings.overrides(threadId)
              const preset = threadId === undefined ? undefined : yield* AgentPresets.presetFor(threadId)
              const named = yield* settings.agent(input.agent ?? (overrides === undefined ? undefined : Option.getOrUndefined(overrides.agent)))
              const agent = overrides === undefined ? named : AgentPresets.withPreset(ThreadSettings.agentFor(named, overrides), preset)
              const messages = threadId === undefined ? [] : yield* threadMessages(threadId)
              const resolved = yield* DeferredTools.resolve(agent, messages)
              const toolset: AgentToolset = {
                agent: agent.id,
                mode: resolved.mode,
                alwaysLoaded: DeferredTools.refsOf(resolved.alwaysLoaded),
                loaded: DeferredTools.refsOf(resolved.loaded),
                catalog: {
                  size: resolved.catalogSize,
                  estimatedTokens: resolved.catalogTokens,
                  ...(input.catalog === true ? { operations: resolved.catalogIds } : {}),
                },
                offered: { tools: resolved.toolset.specs.length, estimatedTokens: DeferredTools.estimateTokens(resolved.toolset.specs) },
              }
              return toolset
            }),
        }),
        contribute(contextCompact).impl({
          name: 'summarize',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const overrides = yield* ThreadSettings.overrides(input.threadId)
              const named = yield* settings.agent(input.agent ?? Option.getOrUndefined(overrides.agent))
              const preset = yield* AgentPresets.presetFor(input.threadId, named.presetId)
              const agent = AgentPresets.withPreset(named, preset)
              const model = yield* modelFor(agent, input.model ?? Option.getOrUndefined(overrides.model) ?? preset?.model ?? undefined)
              const cache = settings.promptCache.ttl === undefined ? { key: input.threadId } : { key: input.threadId, ttl: settings.promptCache.ttl }
              return yield* compactThread({
                threadId: input.threadId,
                agent,
                model,
                settings: ThreadSettings.compactionFor(settings, overrides),
                memory: settings.memory,
                force: input.force ?? false,
                idempotencyKey: input.idempotencyKey,
                role: preset?.memory === 'own' ? preset.id : undefined,
                mode: ThreadSettings.modeFor(settings, overrides),
                dropTools: settings.droppedTools(agent, model),
                frozen: settings.promptCache.enabled ? prefixes : undefined,
                // The summary sends the thread's prefix, so it reads the cache the thread's last step wrote.
                cache: settings.promptCache.enabled ? cache : undefined,
              })
            }).pipe(Effect.catchTag(['InstructionsError', 'ModelError'], dependencyFailure('the compaction model call'))),
        }),
        contribute(agentMode).impl({
          name: 'thread-setting',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const kernel = yield* Kernel
              yield* kernel.invoke(threadsGet, { thread: input.threadId })
              const previous = ThreadSettings.modeFor(settings, yield* ThreadSettings.overrides(input.threadId))
              const mode = input.mode === 'toggle' ? (previous === 'plan' ? 'build' : 'plan') : input.mode
              if (mode === undefined || mode === previous) return { threadId: input.threadId, mode: previous, previous }
              yield* setThreadMode(input.threadId, mode)
              return { threadId: input.threadId, mode, previous }
            }),
        }),
        contribute(agentPlanApprove).impl({
          name: 'native',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const kernel = yield* Kernel
              yield* kernel.invoke(threadsGet, { thread: input.threadId })
              const overrides = yield* ThreadSettings.overrides(input.threadId)
              const agent = yield* settings.agent(input.agent ?? Option.getOrUndefined(overrides.agent))
              const running = yield* runningTurn(input.threadId)
              if (Option.isSome(running))
                return yield* new TurnActive({
                  thread: input.threadId,
                  runId: running.value.runId,
                  hint: 'The planning turn is still running: wait for its plan (agent.events), or stop it with agent.interrupt, then approve.',
                })
              const plan = Conversation.latestText(yield* threadMessages(input.threadId), agent.participantId)
              if (plan === undefined)
                return yield* new PlanNotFound({
                  thread: input.threadId,
                  hint: `Agent ${agent.id} has not answered on this thread yet: ask for a plan in plan mode (agent.mode { mode: "plan" }, then agent.run).`,
                })
              if (ThreadSettings.modeFor(settings, overrides) !== 'build') yield* setThreadMode(input.threadId, 'build')
              const message = yield* kernel
                .invoke(messagesSend, { thread: input.threadId, parts: [{ _tag: 'Text', text: `${planApprovedPreface}\n\n${plan.text}` }] })
                .pipe(Effect.mapError(error => (isThreadError(error) ? error : dependencyFailure('messages.send')(error))))
              if (input.run === false) return { threadId: input.threadId, mode: 'build' as const, planSeq: plan.seq, messageSeq: message.seq, runId: null }
              const started = yield* kernel.invoke(agentRun, {
                threadId: input.threadId,
                agent: agent.id,
                ...(input.model === undefined ? {} : { model: input.model }),
              })
              return { threadId: input.threadId, mode: 'build' as const, planSeq: plan.seq, messageSeq: message.seq, runId: started.runId }
            }).pipe(Effect.catchTag(runErrorTags, runsFailure)),
        }),
        // Exposure marks apply only when the mcp plugin (tools.exposed) is loaded.
        ...[exposeTools({ name: 'agent-loop', entries: agentLoopExposures })].map(contribution =>
          contributeEach({ select: operation => operation.id === contribution.operationId, build: () => contribution.spec }),
        ),
        contribute(agentEvents).impl({
          name: 'live',
          run: input =>
            Stream.unwrap(
              Effect.map(bus.subscribe(agentEventsTopic, input.after === undefined ? undefined : { after: input.after }), deliveries =>
                deliveries.pipe(
                  Stream.filter(
                    delivery =>
                      delivery._tag === 'Lagged' ||
                      ((input.runId === undefined || delivery.value.runId === input.runId) &&
                        (input.threadId === undefined || delivery.value.threadId === input.threadId)),
                  ),
                  Stream.map(delivery =>
                    delivery._tag === 'Lagged' ? delivery : { _tag: 'Delivery' as const, cursor: delivery.offset, event: delivery.value },
                  ),
                ),
              ),
            ),
        }),
        // An agent that may call runs.approve would approve its own tool calls; approvals come from people.
        contribute(runsApprove).admit({
          name: 'humans-approve',
          guard: () =>
            Effect.map(Effect.service(CurrentInvocation), invocation =>
              invocation.participant.kind === 'agent'
                ? Verdict.deny('agents cannot approve runs; ask the user to approve it with runs.approve')
                : Verdict.allow,
            ),
        }),
      ]

      // A headless runtime (a server, a Durable Object, a CLI) has no web shell, so it loads no views for one: its setup
      // needs no FileSystem and no Path to run a turn.
      const web = yield* Effect.serviceOption(WebUi)
      if (Option.isNone(web)) return contributions
      const entries = web.value.entries.filter(entry => (entry.id === 'questions.card' ? questions.length > 0 : turnSummary.length > 0))
      return [...contributions, ...(yield* web.value.views({ root: web.value.root, entries }))]
    }),
  })
