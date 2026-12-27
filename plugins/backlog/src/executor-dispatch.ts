import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation, Participants } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { fleetWorkers } from '@notrecode/fleet/contracts'
import { type OrdersPreview, plansPreviewOrders, OrdersRequest } from '@notrecode/plans/contracts'
import { settingKindKey } from '@notrecode/runtime-contracts/settings'
import { activity, runKind, RunScope } from '@notrecode/runs/authoring'
import { runsGet, runsResume, runsStart } from '@notrecode/runs/contracts'
import { Clock, Effect, Option, Schema } from 'effect'
import { backlogDispatchOrder, DispatchFailure, DispatchReport, type DispatchState, backlogGet, backlogReady, backlogStart, type Link } from './contracts.ts'

/** A `provider/model` id (`models.list` names them): a settings form draws the model picker for it. */
const ModelId = Schema.NonEmptyString.annotate({ [settingKindKey]: 'model' })

/**
 * One reviewed executor packet, dispatched from a named lane: a single bounded tick that starts at most one order, from
 * the config the owner approved, through the backlog's own `backlog.start`.
 *
 * The packet is not passed with the call. A lane holds the exact `plans.previewOrders` request it was reviewed for, the
 * digest and base the owner approved, the project the attempts belong to, and one execution binding per order (the
 * worker, account and model that may run it). The action only names the lane and, optionally, an order; it can never
 * carry agent arguments, another packet or another base. The digest is recomputed from the landed plans contract, so a
 * packet edited after review (a new base included) is held instead of silently dispatched.
 *
 * An order's start is journaled as a durable run before `backlog.start` is invoked, keyed by lane, digest and order. A
 * crash between the intent and its receipt leaves the run without a start step: the next tick reconciles the item's own
 * attempt link, and when there is none it parks for the owner instead of replaying the start by elapsed time.
 */

export { backlogDispatchOrder, DispatchReport } from './contracts.ts'

/** The free disk a worker must still report before an attempt lands on it: room for a workspace and its runs. */
const dispatchDiskFloorBytes = 8 * 1024 ** 3

/** The run kind one order's dispatch is journaled as: `intent` then `start`, never the start alone. */
const dispatchRunKind = 'backlog.dispatchOrder'

/** The exact account and worker one order may run as; a binding, never an argument. */
const DispatchExecution = Schema.Struct({
  workerId: Schema.NonEmptyString.annotate({ description: 'The fleet worker whose CLI profile holds `account`.' }),
  account: Schema.NonEmptyString.annotate({ description: 'The exact account the attempt runs as, never a profile path.' }),
  model: Schema.optionalKey(ModelId).annotate({ description: 'The model the attempt runs on; omitted means its own.' }),
})
type DispatchExecution = typeof DispatchExecution.Type

/** One order of the packet, bound to the exact executor allowed to run it. */
const DispatchOrderBinding = Schema.Struct({
  key: Schema.String.annotate({ description: 'The packet order this binding is for; every packet order needs exactly one.' }),
  execution: DispatchExecution,
})
type DispatchOrderBinding = typeof DispatchOrderBinding.Type

/**
 * One opt-in lane: a reviewed packet, the digest and base the owner approved, the project the attempts live in, one
 * execution binding per order, and optionally a timer. Nothing here is a suggestion: the dispatch refuses a lane whose
 * packet no longer digests to the approved value, whose base moved, or whose orders are not all bound.
 */
export const DispatchLane = Schema.Struct({
  lane: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,31}$/u)).annotate({
    description: 'The lane name `backlog.dispatchOrder` takes. `automation:backlog-dispatch:<lane>` is the timer’s caller id.',
  }),
  request: OrdersRequest.annotate({ description: 'The exact `plans.previewOrders` request the packet was reviewed from.' }),
  digest: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)).annotate({
    description: 'The digest `plans.previewOrders` answered for `request`, as the owner approved it.',
  }),
  base: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u)).annotate({
    description: 'The full base commit the packet was approved against; the dispatch refuses a packet whose base moved.',
  }),
  project: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1_024)).annotate({
    description: 'Absolute path of the project every attempt is started in.',
  }),
  orders: Schema.Array(DispatchOrderBinding)
    .check(Schema.isMinLength(1), Schema.isMaxLength(32))
    .annotate({ description: 'One execution binding per packet order; the keys must be exactly the packet’s.' }),
  tickMinutes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_440 }))).annotate({
    description: 'Dispatch one order every this many minutes, off by default. A timer invokes the operation; no process polls.',
  }),
})
export type DispatchLane = typeof DispatchLane.Type

/** One order's journaled intent: exactly what may be started, so a resumed run never trusts a later config. */
const DispatchIntent = Schema.Struct({
  lane: Schema.String,
  digest: Schema.String,
  orderKey: Schema.String,
  itemId: Schema.String,
  project: Schema.String,
  base: Schema.String,
  execution: DispatchExecution,
  instructions: Schema.String,
})
type DispatchIntent = typeof DispatchIntent.Type

/** What the start step journaled: the receipt, or the pre-launch refusal that makes the intent final. */
const StartOutcome = Schema.Union([
  Schema.Struct({ _tag: Schema.Literal('started'), threadId: Schema.String, attemptRunId: Schema.String, workspace: Schema.NullOr(Schema.String) }),
  Schema.Struct({ _tag: Schema.Literal('refused'), reason: Schema.String }),
])
type StartOutcome = typeof StartOutcome.Type

const toRunInput = Schema.encodeSync(Schema.toCodecJson(DispatchIntent))

const decodeReport = Schema.decodeUnknownOption(Schema.toCodecJson(DispatchReport))

const reasonText = (error: { readonly _tag?: string; readonly message?: string }) => `${error._tag ?? 'error'}: ${error.message ?? 'no message'}`

/** The one deterministic run id one lane/digest/order is journaled under: the same key on every tick and after a restart. */
const dispatchRunId = (lane: string, digest: string, orderKey: string) => `dispatch-${lane}-${digest.slice(0, 16)}-${orderKey}`

/** The attempt link `backlog.start` writes onto its item: a thread started for it, at or after the intent. */
const attemptAt = (links: ReadonlyArray<Link>, at: number) => links.find(link => link.type === 'thread' && link.relation === 'attempt' && link.at >= at)

const attemptRunOf = (links: ReadonlyArray<Link>) => links.find(link => link.type === 'run' && link.relation === 'attempt')?.target ?? null

const reportOf = (input: {
  readonly lane: string
  readonly digest?: string | null | undefined
  readonly orderKey?: string | null | undefined
  readonly itemId?: string | null | undefined
  readonly state: DispatchState
  readonly reason?: string | null | undefined
  readonly threadId?: string | null | undefined
  readonly attemptRunId?: string | null | undefined
  readonly intentRunId?: string | null | undefined
  readonly starts?: number | undefined
}): DispatchReport => ({
  lane: input.lane,
  digest: input.digest ?? null,
  orderKey: input.orderKey ?? null,
  itemId: input.itemId ?? null,
  state: input.state,
  reason: input.reason ?? null,
  threadId: input.threadId ?? null,
  attemptRunId: input.attemptRunId ?? null,
  intentRunId: input.intentRunId ?? null,
  starts: input.starts ?? 0,
})

const held = (input: {
  readonly lane: string
  readonly digest?: string | null | undefined
  readonly orderKey?: string | null | undefined
  readonly itemId?: string | null | undefined
  readonly intentRunId?: string | null | undefined
  readonly reason: string
}) => reportOf({ ...input, state: 'held', reason: input.reason })

const runningStates = new Set(['queued', 'running', 'waiting', 'waitingApproval', 'paused'])
const isFinal = (state: string) => !runningStates.has(state)

/** One packet check's answer: the packet, or the held report that replaces the tick. */
type Previewed = { readonly _tag: 'packet'; readonly packet: OrdersPreview } | { readonly _tag: 'held'; readonly report: DispatchReport }

const packetPreview = (packet: OrdersPreview): Previewed => ({ _tag: 'packet', packet })
const heldPreview = (report: DispatchReport): Previewed => ({ _tag: 'held', report })

/** The sequence the dispatch runs every tick: read the packet, reconcile what a crash left, start at most one order. */
const makeExecutorDispatch = (options: { readonly lanes: ReadonlyArray<DispatchLane> }) => {
  const laneOf = (name: string) => options.lanes.find(lane => lane.lane === name)

  /**
   * The requester: the installation owner at the keyboard (`local`), or the exact automation a lane's own timer runs
   * under. A peer, an agent, a paired device and any other trigger are refused before a packet is even read.
   */
  const authorized = (lane: string) =>
    Effect.gen(function* () {
      const invocation = yield* CurrentInvocation

      return (
        (Participants.actsAsPerson(invocation.participant) && invocation.participant.id === 'local') ||
        (invocation.participant.kind === 'automation' && invocation.participant.id === `automation:backlog-dispatch:${lane}`)
      )
    })

  /** The packet a lane was approved for, re-derived from the landed plans contract on every tick. */
  const previewOf = (lane: DispatchLane): Effect.Effect<Previewed, never, Kernel> =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const preview = yield* Effect.result(kernel.invoke(plansPreviewOrders, lane.request))

      if (preview._tag === 'Failure') return heldPreview(held({ lane: lane.lane, reason: `the packet does not preview: ${reasonText(preview.failure)}` }))
      const packet = preview.success
      if (packet.digest !== lane.digest)
        return heldPreview(
          held({
            lane: lane.lane,
            digest: packet.digest,
            reason: 'the packet changed since the owner approved it: re-preview it, re-approve the digest and base, and configure the new lane',
          }),
        )
      if (packet.base !== lane.base)
        return heldPreview(
          held({
            lane: lane.lane,
            digest: packet.digest,
            reason: `the packet's base moved to ${packet.base}; a new main needs a new reviewed packet, not a refreshed base`,
          }),
        )
      if (!lane.project.startsWith('/'))
        return heldPreview(held({ lane: lane.lane, digest: lane.digest, reason: `the lane's project is not an absolute path: ${lane.project}` }))
      const bound = new Set(lane.orders.map(binding => binding.key))
      const unbound = packet.orders.filter(order => !bound.has(order.key)).map(order => order.key)
      if (unbound.length > 0) return heldPreview(held({ lane: lane.lane, digest: lane.digest, reason: `no execution binding for ${unbound.join(', ')}` }))
      const foreign = lane.orders.filter(binding => !packet.orders.some(order => order.key === binding.key))
      if (foreign.length > 0)
        return heldPreview(
          held({
            lane: lane.lane,
            digest: lane.digest,
            reason: `the lane binds ${foreign.map(binding => binding.key).join(', ')}, which the packet does not carry`,
          }),
        )
      return packetPreview(packet)
    })

  /** Whether the item's own readiness rules allow a start: no bypass, the same query the board shows. */
  const readyOf = (itemId: string) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const readiness = yield* Effect.result(kernel.invoke(backlogReady, { id: itemId }))

      if (readiness._tag === 'Failure') return `the item's readiness could not be read: ${reasonText(readiness.failure)}`
      const entry = readiness.success.find(candidate => candidate.id === itemId)
      if (entry === undefined) return `b:${itemId} is not on the board`
      if (!entry.ready) return `b:${itemId} is not ready: ${entry.reasons.map(reason => reason._tag).join(', ')}`
      return undefined
    })

  /** The live evidence the attempt would land on: the exact bound worker's disk, slots and drain state. */
  const workerOf = (execution: DispatchExecution) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const workers = yield* Effect.result(kernel.invoke(fleetWorkers, {}))

      if (workers._tag === 'Failure') return { _tag: 'held' as const, reason: `the fleet could not be read: ${reasonText(workers.failure)}` }
      const worker = workers.success.find(candidate => candidate.id === execution.workerId)
      if (worker === undefined) return { _tag: 'held' as const, reason: `worker ${execution.workerId} is not connected` }
      if (worker.draining) return { _tag: 'held' as const, reason: `worker ${execution.workerId} is draining` }
      if (worker.outstanding >= worker.slots)
        return { _tag: 'held' as const, reason: `worker ${execution.workerId} is at its slot cap (${worker.outstanding}/${worker.slots} in flight)` }
      if (worker.freeDiskBytes === null)
        return { _tag: 'held' as const, reason: `worker ${execution.workerId} reported no free disk, so the 8 GB floor cannot be proven` }
      if (worker.freeDiskBytes < dispatchDiskFloorBytes)
        return {
          _tag: 'held' as const,
          reason: `worker ${execution.workerId} has ${(worker.freeDiskBytes / 1024 ** 3).toFixed(1)} GB free disk, under the 8.0 GB floor`,
        }
      return { _tag: 'clear' as const }
    })

  /** The durable body: journal the intent, then either replay the start it recorded or run it once. */
  const runOf = (input: DispatchIntent) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const scope = yield* RunScope
      const before = yield* kernel.invoke(runsGet, { runId: scope.runId })
      const committed = new Set(before.activities.map(entry => entry.name))
      const intent = yield* activity(
        'intent',
        Effect.gen(function* () {
          const at = yield* Clock.currentTimeMillis

          return { at }
        }),
        { output: Schema.Struct({ at: Schema.Number }) },
      )
      const base = {
        lane: input.lane,
        digest: input.digest,
        orderKey: input.orderKey,
        itemId: input.itemId,
        intentRunId: scope.runId,
      }
      // The intent is committed and no start was: the process died between them. The item's own attempt link is the only
      // receipt that counts; without it the intent is held for a person, never replayed because time passed.
      if (committed.has('intent') && !committed.has('start')) {
        const item = yield* Effect.option(kernel.invoke(backlogGet, { id: input.itemId }))
        const attempt = Option.isSome(item) ? attemptAt(item.value.item.links, intent.at) : undefined
        if (attempt === undefined)
          return reportOf({
            ...base,
            state: 'held',
            reason: `an intent from ${new Date(intent.at).toISOString()} has no receipt and no attempt link: a person must check the item before it starts again`,
          })
        yield* activity('receipt', Effect.succeed({ threadId: attempt.target }), { output: Schema.Struct({ threadId: Schema.String }) })
        return reportOf({
          ...base,
          state: 'already-started',
          threadId: attempt.target,
          attemptRunId: Option.isSome(item) ? attemptRunOf(item.value.item.links) : null,
        })
      }
      // A lane whose config or packet changed after the intent was journaled is not the reviewed one anymore.
      const lane = laneOf(input.lane)
      if (lane === undefined || lane.digest !== input.digest || lane.base !== input.base)
        return reportOf({ ...base, state: 'held', reason: 'the lane changed after this intent was journaled; re-approve the packet before it continues' })
      const outcome: StartOutcome = yield* activity(
        'start',
        Effect.gen(function* () {
          const started = yield* Effect.result(
            kernel.invoke(backlogStart, {
              id: input.itemId,
              project: input.project,
              base: input.base,
              instructions: input.instructions,
              execution: input.execution,
              wait: false,
            }),
          )

          if (started._tag === 'Failure') return { _tag: 'refused' as const, reason: reasonText(started.failure) }
          return {
            _tag: 'started' as const,
            threadId: started.success.threadId,
            attemptRunId: started.success.runId,
            workspace: started.success.workspace,
          }
        }),
        { output: StartOutcome, idempotencyKey: `${scope.runId}/start` },
      )
      if (outcome._tag === 'refused') {
        yield* activity('refused', Effect.succeed({ reason: outcome.reason }), { output: Schema.Struct({ reason: Schema.String }) })
        return reportOf({ ...base, state: 'held', reason: `backlog.start refused before launching: ${outcome.reason}` })
      }

      const replayed = committed.has('start')
      return reportOf({
        ...base,
        state: replayed ? 'already-started' : 'started',
        threadId: outcome.threadId,
        attemptRunId: outcome.attemptRunId,
        starts: replayed ? 0 : 1,
      })
    })

  /** What one existing intent run answers now, driving it first when it is still open. */
  const settled = (runId: string, lane: string, digest: string, startsOf: 'keep' | 'zero') =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const open = yield* Effect.option(kernel.invoke(runsGet, { runId }))
      if (Option.isNone(open)) return Option.none<{ readonly report: DispatchReport; readonly wasOpen: boolean }>()
      const wasOpen = !isFinal(open.value.state)
      if (wasOpen) {
        const driven = yield* Effect.result(kernel.invoke(runsResume, { runId, rePin: false }))
        if (driven._tag === 'Failure')
          return Option.some({
            report: held({ lane, digest, intentRunId: runId, reason: `the intent could not be resumed: ${reasonText(driven.failure)}` }),
            wasOpen: true,
          })
      }
      const after = yield* Effect.option(kernel.invoke(runsGet, { runId }))

      if (Option.isNone(after) || !isFinal(after.value.state))
        return Option.some({
          report: held({ lane, digest, intentRunId: runId, reason: 'the intent run is still open; its own driver owns it' }),
          wasOpen: true,
        })
      const decoded = after.value.output === null ? Option.none() : decodeReport(after.value.output)
      if (Option.isNone(decoded))
        return Option.some({
          report: held({ lane, digest, intentRunId: runId, reason: 'the intent run carries no dispatch report' }),
          wasOpen,
        })
      return Option.some({ report: startsOf === 'keep' ? decoded.value : { ...decoded.value, starts: 0 }, wasOpen })
    })

  /** One bounded tick: at most one order is started, and every earlier intent is reconciled first. */
  const dispatch = (input: { readonly lane: string; readonly orderKey?: string | undefined }) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const lane = laneOf(input.lane)
      if (lane === undefined) return held({ lane: input.lane, reason: 'no lane is configured with this name' })
      if (!(yield* authorized(lane.lane))) return held({ lane: lane.lane, reason: 'only the installation owner or this lane’s own timer may dispatch orders' })
      const previewed = yield* previewOf(lane)
      if (previewed._tag === 'held') return previewed.report
      const packet = previewed.packet
      const manual = input.orderKey !== undefined
      if (manual && !packet.orders.some(order => order.key === input.orderKey))
        return held({ lane: lane.lane, digest: packet.digest, orderKey: input.orderKey, reason: `the packet carries no order ${input.orderKey}` })
      const candidates = manual ? packet.orders.filter(order => order.key === input.orderKey) : packet.orders
      for (const order of candidates) {
        const binding = lane.orders.find(candidate => candidate.key === order.key)
        if (binding === undefined)
          return held({ lane: lane.lane, digest: packet.digest, orderKey: order.key, itemId: order.itemId, reason: 'the order has no execution binding' })
        const runId = dispatchRunId(lane.lane, packet.digest, order.key)
        const existing = yield* settled(runId, lane.lane, packet.digest, 'zero')
        if (Option.isSome(existing)) {
          const { report } = existing.value
          // A refusal is final for this packet: the tick answers with it instead of starting a later order around it.
          if (report.state === 'held' || report.state === 'in-flight') return report
          // A started order is past; the next order waits for the next tick.
          if (manual) return report
          continue
        }
        const notReady = yield* readyOf(order.itemId)
        if (notReady !== undefined) {
          if (manual) return held({ lane: lane.lane, digest: packet.digest, orderKey: order.key, itemId: order.itemId, reason: notReady })
          // The default is the first *ready* order in packet order: a not-ready one waits its turn, it does not block.
          continue
        }
        const worker = yield* workerOf(binding.execution)
        if (worker._tag === 'held') return held({ lane: lane.lane, digest: packet.digest, orderKey: order.key, itemId: order.itemId, reason: worker.reason })
        const intent: DispatchIntent = {
          lane: lane.lane,
          digest: packet.digest,
          orderKey: order.key,
          itemId: order.itemId,
          project: lane.project,
          base: lane.base,
          execution: binding.execution,
          instructions: order.instructions,
        }
        const started = yield* Effect.result(kernel.invoke(runsStart, { kind: dispatchRunKind, runId, input: toRunInput(intent) }))
        if (started._tag === 'Failure')
          return yield* new DispatchFailure({
            message: `the dispatch intent for ${order.key} could not be journaled: ${reasonText(started.failure)}`,
            hint: 'Check that the runs plugin is loaded and its database is writable (`notre doctor`), then retry the dispatch.',
          })
        const after = yield* settled(runId, lane.lane, packet.digest, 'keep')
        if (Option.isSome(after)) return after.value.report
        return held({
          lane: lane.lane,
          digest: packet.digest,
          orderKey: order.key,
          itemId: order.itemId,
          intentRunId: runId,
          reason: 'the intent run left no report',
        })
      }

      return reportOf({
        lane: lane.lane,
        digest: packet.digest,
        state: 'idle',
        reason: 'every packet order is already started, refused or not ready',
      })
    })

  return { dispatch, runOf }
}

/** The contributions the plugin adds: the operation and the run kind its intents are journaled as. */
export const executorDispatchContributions = (options: { readonly lanes: ReadonlyArray<DispatchLane> }) => {
  const dispatch = makeExecutorDispatch(options)
  return [
    contribute(backlogDispatchOrder).impl({ name: 'reviewed-packet', strength: 'default', run: dispatch.dispatch }),
    ...runKind({
      kind: dispatchRunKind,
      description: 'One reviewed executor order dispatched from an approved lane: the intent, then the backlog.start receipt or refusal.',
      startOperation: backlogDispatchOrder.id,
      input: DispatchIntent,
      output: DispatchReport,
      run: dispatch.runOf,
    }),
  ]
}
