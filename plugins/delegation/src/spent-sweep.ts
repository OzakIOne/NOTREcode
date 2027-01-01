import { Kernel } from '@notrecode/kernel/kernel-service'
import type { Stagger } from '@notrecode/fanout'
import { type RunSummary, runsGet, runsList } from '@notrecode/runs/contracts'
import { actingForTurn } from '@notrecode/runs/turn-user'
import { resolveSetting } from '@notrecode/runtime-contracts/config-resolve'
import { QuotaWait } from '@notrecode/runtime-contracts/quota-wait'
import { threadsGet } from '@notrecode/threads/contracts'
import { triggersCreate } from '@notrecode/triggers/contracts'
import { Cause, Clock, Effect, Option, Schema } from 'effect'
import type { SqlClient } from 'effect/sql'
import type { DelegationFailure, DelegationResults } from './contracts.ts'
import { SpentChildren, type SpentOutcome, type SpentStop, type SpentTarget } from './spent-children.ts'

/** The delegation a stopped child belongs to, as the limit sweep reads it. */
interface SpentRow {
  readonly child_thread: string
  readonly parent_thread: string
  readonly title: string
  readonly run_id: string
  /** The coordinator's turn that delegated it. */
  readonly parent_run: string | null
  readonly trigger_id: string | null
  readonly reported_at: number | null
  readonly spent_stop: string | null
  readonly spent_moved_run: string | null
}

/** Asked by operation id: delegation depends on none of the plugins that answer, and works without each of them. */
const decodeRoom = Schema.decodeUnknownOption(Schema.Struct({ waitsUntil: Schema.NullOr(Schema.Finite), proven: Schema.Boolean }))
const decodeMoved = Schema.decodeUnknownEffect(Schema.Struct({ runId: Schema.NullOr(Schema.String) }))
const decodeAgents = Schema.decodeUnknownOption(Schema.Array(Schema.Struct({ id: Schema.String, external: Schema.optionalKey(Schema.Boolean) })))
const decodePins = Schema.decodeUnknownEffect(
  Schema.Struct({
    accounts: Schema.Array(Schema.Struct({ kind: Schema.String, pinned: Schema.Boolean, setBy: Schema.Literals(['person', 'agent']) })),
  }),
)
const decodeChanges = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      key: Schema.String,
      thread: Schema.optionalKey(Schema.String),
      by: Schema.Struct({ kind: Schema.String }),
      after: Schema.optionalKey(Schema.Json),
    }),
  ),
)
const decodeTurnPick = Schema.decodeUnknownOption(Schema.Struct({ accountPickedBy: Schema.Literals(['person']) }))
const StoredPick = Schema.Struct({ pickedBy: Schema.optionalKey(Schema.String) })
const FailureText = Schema.Struct({
  _tag: Schema.String,
  message: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.Struct({ message: Schema.optionalKey(Schema.String) })),
})
const decodeFailure = Schema.decodeUnknownOption(FailureText)

const routeSetting = 'agent-loop.modelRoute'
/** How many parked turns, and how many remembered route changes, one sweep reads. */
const readAtMost = 500

const whyOf = (error: unknown) =>
  Option.match(decodeFailure(error), { onNone: () => 'it could not be started', onSome: found => found.error?.message ?? found.message ?? found._tag })

interface Found {
  readonly row: SpentRow
  readonly stop: SpentStop
}
interface Told extends Found {
  readonly outcome: SpentOutcome
  readonly to: SpentTarget | null
  readonly runId: string
}

/**
 * Moves the children of agent CLIs that a spent limit stopped to a program with room, and tells their coordinator once
 * (`SpentChildren` holds the rule).
 */
export class SpentSweep {
  private readonly deps: {
    readonly sql: SqlClient.SqlClient
    readonly stagger: Stagger
    /** Whether this server gave its port to a next one while the sweep ran. */
    readonly handedOver: Effect.Effect<boolean>
    readonly goesOnWith: ReadonlyArray<string>
    readonly reportTrigger: (input: {
      readonly parentId: string
      readonly watched: ReadonlyArray<string>
      readonly each: boolean
    }) => typeof triggersCreate.input.Type
    readonly deliver: (input: {
      readonly thread: string
      readonly text: string
      readonly results: DelegationResults
    }) => Effect.Effect<{ readonly thread: string }, DelegationFailure, Kernel>
    readonly wakeReader: (input: {
      readonly thread: string
      readonly delegatedBy: ReadonlyArray<string | null>
      readonly text: string
      readonly results: DelegationResults
    }) => Effect.Effect<string | null, DelegationFailure, Kernel>
  }

  constructor(deps: SpentSweep['deps']) {
    this.deps = deps
  }

  /** The children it moved: their failed turn is answered, so nothing starts them again. */
  sweep(input: {
    readonly rows: ReadonlyArray<SpentRow>
    readonly turns: ReadonlyMap<string, RunSummary | undefined>
    readonly turnKinds: ReadonlySet<string>
  }) {
    return Effect.gen({ self: this }, function* () {
      const found = yield* this.stopped(input)
      const told: Array<Told> = []
      let previous: string | null = null
      // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- each start waits for the one before to answer, or for the longest wait of a batch
      for (const child of found) {
        if (previous !== null) yield* this.deps.stagger.waitFor(previous)
        const outcome = yield* this.answer(child).pipe(
          Effect.catchCause(cause =>
            Effect.as(Effect.logWarning('delegation: a child stopped by a spent limit was not looked at', { child: child.row.child_thread, cause }), null),
          ),
        )
        if (outcome === null) continue
        told.push(outcome)
        if (previous !== null) yield* this.deps.stagger.forget(previous)
        previous = outcome.outcome._tag === 'moved' ? outcome.runId : null
        if (previous !== null) yield* this.deps.stagger.track(previous)
      }
      if (previous !== null) yield* this.deps.stagger.forget(previous)
      yield* Effect.forEach(
        Map.groupBy(told, child => child.row.parent_thread),
        ([parent, children]) => this.tell(parent, children),
        { discard: true },
      )

      return new Set(told.flatMap(child => (child.outcome._tag === 'moved' ? [child.row.child_thread] : [])))
    }).pipe(Effect.withSpan('delegation spent children'))
  }

  /** Every child whose newest turn stopped at a spent limit nobody handled yet. */
  stopped(input: Parameters<SpentSweep['sweep']>[0]) {
    return Effect.gen(function* () {
      const kernel = yield* Kernel
      const kinds = [...input.turnKinds].filter(kind => kind.startsWith(SpentChildren.externalKind))
      if (kinds.length === 0) return []
      const now = yield* Clock.currentTimeMillis
      const parked = new Map(
        (yield* kernel.invoke(runsList, { kinds, states: ['waiting'], limit: readAtMost })).flatMap(run =>
          run.threadId !== null && QuotaWait.until(run) !== null ? [[run.threadId, run] as const] : [],
        ),
      )

      return input.rows.flatMap((row): ReadonlyArray<Found> => {
        const run = parked.get(row.child_thread) ?? input.turns.get(row.child_thread)
        const stop = run === undefined ? null : SpentChildren.stopOf(run, now)
        return stop === null || stop.id === row.spent_stop || SpentChildren.resetsSoon(stop.resetAt, now) ? [] : [{ row, stop }]
      })
    })
  }

  /** Moves one child or says why it stays; null when it is not this sweep's to answer. */
  answer({ row, stop: seen }: Found) {
    const { sql, goesOnWith, handedOver } = this.deps
    return Effect.gen({ self: this }, function* () {
      const kernel = yield* Kernel
      const child = yield* kernel.invoke(threadsGet, { thread: row.child_thread })
      if (child.archivedAt !== null) return null
      // Every server on this database sweeps the same rows: the one whose write still finds the row as it read it acts.
      const claimed = yield* sql`UPDATE delegations SET spent_stop = ${seen.id}
        WHERE child_thread = ${row.child_thread} AND spent_stop IS ${row.spent_stop} RETURNING child_thread`
      if (claimed.length === 0) return null
      const own = yield* this.room(row.child_thread, seen.ran)
      const stop = { ...seen, resetAt: seen.resetAt ?? own?.waitsUntil ?? null }
      const said = (outcome: SpentOutcome, to: SpentTarget | null, runId = stop.runId): Told => ({ row, stop, outcome, to, runId })
      if (yield* this.personPicked(row.child_thread, stop)) return said({ _tag: 'picked' }, null)
      const movable = Option.isSome(yield* Effect.option(kernel.operation('threads.handoff')))
      const roomy = movable ? yield* this.roomy(row.child_thread, SpentChildren.targets({ ran: stop.ran, list: goesOnWith })) : null
      // A child the sweep moved already stays where it is, so it never goes back and forth.
      if (roomy === null || stop.id === row.spent_moved_run)
        return said({ _tag: 'waits' }, roomy ?? (movable ? yield* this.anyRoomy(row.child_thread, stop) : null))

      return yield* this.move({ row, stop, to: roomy }).pipe(
        Effect.map(runId => said({ _tag: 'moved', to: SpentChildren.nameOf(roomy) }, roomy, runId)),
        Effect.catch(error =>
          Effect.gen(function* () {
            if (!(yield* handedOver)) return said({ _tag: 'failed', to: SpentChildren.nameOf(roomy), why: whyOf(error) }, roomy)
            // Refused because this server is on its way out: the next one finds the child as this sweep did, and moves it.
            yield* sql`UPDATE delegations SET spent_stop = ${row.spent_stop} WHERE child_thread = ${row.child_thread} AND spent_stop = ${seen.id}`

            return null
          }),
        ),
      )
    })
  }

  move({ row, stop, to }: Found & { readonly to: SpentTarget }) {
    const { sql, reportTrigger } = this.deps
    return Effect.gen(function* () {
      const kernel = yield* Kernel
      // The end of the turn it replaces is no news: the coordinator hears of the move.
      yield* sql`UPDATE delegations SET waiting_at = COALESCE(waiting_at, ${yield* Clock.currentTimeMillis}) WHERE child_thread = ${row.child_thread}`
      const { runId } = yield* kernel
        .invokeEncoded('threads.handoff', {
          threadId: row.child_thread,
          to: { agent: to.agent, ...(to.model === null ? {} : { model: to.model }) },
          mode: 'continue',
          note: SpentChildren.note({ from: stop.ran, resetAt: stop.resetAt }),
        })
        .pipe(Effect.flatMap(decodeMoved), actingForTurn([stop.runId]))
      if (runId === null) return yield* Effect.fail({ _tag: 'NotStarted', message: `${SpentChildren.nameOf(to)} started no turn` })
      yield* sql`UPDATE delegations SET run_id = ${runId}, agent = ${to.agent}, spent_moved_run = ${runId},
        reported_at = NULL, stalled_at = NULL, late_run = NULL, limit_resumed_run = NULL
        WHERE child_thread = ${row.child_thread}`
      // It runs by now: without this report the stalled sweep still tells its end.
      yield* kernel.invoke(triggersCreate, reportTrigger({ parentId: row.parent_thread, watched: [runId], each: false })).pipe(
        actingForTurn([row.parent_run, row.run_id]),
        Effect.flatMap(armed => sql`UPDATE delegations SET trigger_id = ${armed.id} WHERE child_thread = ${row.child_thread} AND run_id = ${runId}`),
        Effect.catch(error => Effect.logWarning('delegation: the end of a moved child is not watched', { child: row.child_thread, error })),
      )

      return runId
    })
  }

  /** What the accounts of a program say about a turn of this thread; null when nobody answers. */
  room(threadId: string, target: SpentTarget) {
    return Effect.gen(function* () {
      const kernel = yield* Kernel

      return Option.getOrNull(decodeRoom(yield* kernel.invokeEncoded('agent.external.room', { agent: target.agent, threadId, model: target.model })))
    }).pipe(Effect.orElseSucceed(() => null))
  }

  roomy(threadId: string, targets: ReadonlyArray<SpentTarget>) {
    return Effect.gen({ self: this }, function* () {
      for (const target of targets) if ((yield* this.room(threadId, target))?.proven === true) return target

      return null
    })
  }

  /** With nothing on the list, the program the command names: another agent CLI that has room now. */
  anyRoomy(threadId: string, stop: SpentStop) {
    return Effect.gen({ self: this }, function* () {
      const kernel = yield* Kernel
      const listed = yield* kernel.invokeEncoded('agents.list', {}).pipe(Effect.map(decodeAgents), Effect.orElseSucceed(Option.none))
      const others = Option.getOrElse(listed, () => []).filter(agent => agent.external === true && agent.id !== stop.ran.agent)

      return yield* this.roomy(
        threadId,
        others.map(agent => ({ agent: agent.id, model: null })),
      )
    })
  }

  /** Whether a person chose what this thread runs on. A read that fails counts as yes: nothing moves on a guess. */
  personPicked(threadId: string, stop: SpentStop) {
    return Effect.gen(function* () {
      const kernel = yield* Kernel
      const has = (id: string) => Effect.map(Effect.option(kernel.operation(id)), Option.isSome)
      if (Option.isSome(decodeTurnPick((yield* kernel.invoke(runsGet, { runId: stop.runId })).input))) return true
      const route = yield* resolveSetting({ key: routeSetting, threadId, schema: StoredPick, threadOnly: true })
      if (Option.exists(route, kept => kept.pickedBy === 'person')) return true
      if (yield* has('accounts.thread')) {
        const pins = yield* Effect.flatMap(kernel.invokeEncoded('accounts.thread', { thread: threadId }), decodePins)
        // Only a pin a person set holds the child: an agent's pin is a routing choice the sweep may move past.
        if (pins.accounts.some(each => each.pinned && each.setBy === 'person' && stop.ran.agent.startsWith(each.kind))) return true
      }
      // The route says who picked its account, not who picked its model: the change that wrote it does.
      if (!(yield* has('config.history'))) return false
      const changes = yield* Effect.flatMap(kernel.invokeEncoded('config.history', { key: routeSetting, scope: 'thread', limit: readAtMost }), decodeChanges)
      const last = changes.find(change => change.thread === threadId && change.key === routeSetting)

      return last?.by.kind === 'human' && last.after !== undefined && last.after !== null
    }).pipe(
      Effect.catchCause(cause =>
        Effect.as(Effect.logWarning('delegation: who picked the model of a stopped child is unknown', { child: threadId, cause }), true),
      ),
    )
  }

  tell(parent: string, children: ReadonlyArray<Told>) {
    const { deliver, wakeReader } = this.deps
    return Effect.gen(function* () {
      const text = SpentChildren.report(children.map(({ row, stop, outcome, to }) => ({ title: row.title, threadId: row.child_thread, stop, outcome, to })))
      const results: DelegationResults = {
        children: children.map(({ row, outcome, runId, stop }) => ({
          threadId: row.child_thread,
          runId,
          title: row.title,
          state: 'waiting',
          text: '',
          reason: outcome._tag === 'moved' ? `goes on with ${outcome.to}` : `${stop.ran.agent} is spent`,
        })),
        resumed: [],
      }
      const posted = yield* deliver({ thread: parent, text, results })
      yield* wakeReader({ thread: posted.thread, text, results, delegatedBy: children.flatMap(({ row }) => [row.parent_run, row.run_id]) })
    }).pipe(
      Effect.catchCause(cause =>
        Effect.logWarning('delegation: a coordinator was not told about its stopped children', { parent, cause: Cause.pretty(cause) }),
      ),
    )
  }
}
