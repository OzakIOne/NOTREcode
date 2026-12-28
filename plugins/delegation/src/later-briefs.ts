import { type Contribution, contributeEach, type EachContribution } from '@notrecode/kernel/contribution'
import { CurrentInvocation, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsGet, RunStates } from '@notrecode/runs/contracts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { type Message, messagesList } from '@notrecode/threads/contracts'
import { triggersList, wakeThreadOf } from '@notrecode/triggers/contracts'
import { Clock, Effect, Option, Schema } from 'effect'
import type { SqlClient } from 'effect/sql'

/**
 * A coordinator that sends its finished child more work (`agents.send`, `agent.steer`, `agent.run`) starts a turn the
 * child's report trigger never watched. The child's row then follows that turn and the same trigger is armed for it, so
 * its end reports as the first one did: one mechanism, and a restart in between changes nothing.
 *
 * A message steered into a running turn of a CLI starts none, but a turn that ends without reading it puts it back in the
 * child's queue under its own id, from the child's thread. That id is kept, so the turn it starts then reports as well.
 *
 * Built by operation id: the agent loop and its queue are other plugins, and a kernel may run delegation without them.
 */

/** What this needs of a child's row. */
interface BriefedRow {
  readonly child_thread: string
  readonly parent_thread: string
  readonly run_id: string
  readonly trigger_id: string | null
  readonly reported_at: number | null
  readonly stalled_at: number | null
  readonly late_run: string | null
  readonly time_limit_ends_at: number | null
}

export interface LaterBriefsDeps {
  readonly sql: SqlClient.SqlClient
  readonly byChild: (child: string) => Effect.Effect<Option.Option<BriefedRow>, { readonly _tag: string }>
  /** Creates the trigger that reports this run to the coordinator, and answers its id. */
  readonly watch: (input: { readonly parentId: string; readonly runId: string }) => Effect.Effect<string, { readonly _tag: string }, Kernel>
}

const RunInput = Schema.Struct({ threadId: Schema.String, wait: Schema.optionalKey(Schema.Boolean) })
const decodeRunInput = Schema.decodeUnknownOption(RunInput)
const RunStarted = Schema.Struct({ runId: Schema.String, started: Schema.Boolean })
const decodeRunStarted = Schema.decodeUnknownOption(RunStarted)
const Steered = Schema.Struct({ runId: Schema.String, delivered: Schema.String, messageId: Schema.optionalKey(Schema.String) })
const decodeSteered = Schema.decodeUnknownOption(Steered)
const QueueInput = Schema.Struct({ threadId: Schema.String, clientId: Schema.optionalKey(Schema.String) })
const decodeQueueInput = Schema.decodeUnknownOption(QueueInput)
const decodeBriefs = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: Schema.String, steered_into: Schema.NullOr(Schema.String) })))
const decodeRunSource = Schema.decodeUnknownOption(
  Schema.Struct({ runIds: Schema.Array(Schema.String), states: Schema.optionalKey(Schema.Array(Schema.String)) }),
)
const decodeMails = Schema.decodeUnknownOption(
  Schema.Array(
    Schema.Struct({
      fromThread: Schema.NullOr(Schema.String),
      thread: Schema.NullOr(Schema.String),
      runId: Schema.NullOr(Schema.String),
      createdAt: Schema.Number,
    }),
  ),
)

/** An agent's own kind, or `mcp`: a CLI agent (Claude Code, Codex) calls through the MCP server, on behalf of its person. */
const agentKinds: ReadonlySet<string> = new Set(['agent', 'mcp'])

/** An agent, or a mail it sent. A person who writes to the child, and a plain automation, are nobody's coordinator. */
const actsForAgent = ({ kind, onBehalfOf }: Participant) =>
  agentKinds.has(kind) || (kind === 'automation' && onBehalfOf !== undefined && agentKinds.has(onBehalfOf.kind))

/** `agents.send` as each runtime names it: `agents_send`, `mcp__notrecode__agents_send`. */
const sendsMail = (tool: string) => /(^|_)agents[._]send$/.test(tool)

const quietly = <A, E, R>(what: string, effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.asVoid,
    Effect.catchCause(cause => Effect.logWarning(`delegation: ${what}`, { cause: String(cause) })),
  )

export const makeLaterBriefs = ({ sql, byChild, watch }: LaterBriefsDeps) => {
  /**
   * A time limit is for the work it was set on, and that was reported: without this the look at the limits, which spares
   * reported work, would end the new turn at the old limit. Work that failed keeps its limit, as `TimeLimits.settle` has it.
   */
  const dropSpentLimit = Effect.fnUntraced(function* (row: BriefedRow) {
    if (row.time_limit_ends_at === null) return
    const before = yield* (yield* Kernel).invoke(runsGet, { runId: row.run_id })
    if (before.state !== 'completed' && before.state !== 'cancelled') return
    // Only the limit read with the row: one set since is for the new work, and one being carried out ends by itself.
    yield* sql`UPDATE delegations SET time_limit_ends_at = NULL, time_limit_minutes = NULL
      WHERE child_thread = ${row.child_thread} AND time_limit_ends_at = ${row.time_limit_ends_at} AND time_limit_hit_at IS NULL`
  })

  /** The row follows this turn from now on, and its end reports. A turn the row already names, or already told, is left. */
  const follow = Effect.fn('delegation later brief')(function* (row: BriefedRow, runId: string) {
    if (row.run_id === runId || row.late_run === runId) return
    // Its last turn is still to be reported: that report sees this newer turn, and follows it.
    if (row.reported_at === null && row.stalled_at === null && row.trigger_id !== null) return
    const invocation = yield* CurrentInvocation
    const now = yield* Clock.currentTimeMillis
    // The row before its trigger: a turn that already ended fires the trigger at once, and the report looks for the row.
    // Stopped in between, the row has no trigger and the stalled sweep reports it.
    const taken = yield* sql`UPDATE delegations SET run_id = ${runId}, trigger_id = NULL, later_brief_at = ${now}, reported_at = NULL,
      woken_at = NULL, resumed_at = NULL, waiting_at = NULL, stalled_at = NULL, late_run = NULL
      WHERE child_thread = ${row.child_thread} AND run_id = ${row.run_id} AND late_run IS NOT ${runId} RETURNING child_thread`
    if (taken.length === 0) return
    yield* dropSpentLimit(row)
    const triggerId = yield* watch({ parentId: row.parent_thread, runId }).pipe(
      withInvocation({
        ...invocation,
        participant: { id: `delegation:${row.parent_thread}`, kind: 'automation', onBehalfOf: invocation.participant },
      }),
    )
    yield* sql`UPDATE delegations SET trigger_id = ${triggerId} WHERE child_thread = ${row.child_thread} AND run_id = ${runId}`
  })

  const fromCoordinator = Effect.fnUntraced(function* (row: BriefedRow) {
    const { participant, scope } = yield* CurrentInvocation

    return scope.thread === row.parent_thread && actsForAgent(participant)
  })

  const isBrief = (id: string) => Effect.map(sql`SELECT id FROM delegation_briefs WHERE id = ${id}`, rows => rows.length > 0)
  const forget = (id: string) => sql`DELETE FROM delegation_briefs WHERE id = ${id}`

  /** Whether the turn starting now reads a brief of the coordinator that waited in the child's queue; those are taken out. */
  const takeQueued = Effect.fnUntraced(function* (threadId: string, runId: string) {
    const kernel = yield* Kernel
    const { correlationId } = yield* CurrentInvocation
    // A turn before this one read what was steered into it, or put it back; what an earlier turn read is told by now.
    yield* sql`DELETE FROM delegation_briefs WHERE child_thread = ${threadId} AND (
      (steered_into <> ${runId} AND returned_at IS NULL)
      OR (read_by <> ${runId} AND NOT EXISTS (SELECT 1 FROM delegations WHERE child_thread = ${threadId} AND run_id = read_by AND reported_at IS NULL)))`
    const waiting = yield* Effect.flatMap(
      sql`SELECT id, steered_into FROM delegation_briefs
        WHERE child_thread = ${threadId} AND read_by IS NULL AND (steered_into IS NULL OR returned_at IS NOT NULL)`,
      decodeBriefs,
    )
    // The queue starts a turn under the id of its last message, and posts the ones before it under theirs.
    const read = yield* Effect.filter(waiting, brief =>
      brief.id === correlationId
        ? Effect.succeed(true)
        : Effect.map(kernel.invoke(messagesList, { thread: threadId, correlationId: brief.id, limit: 1 }), page => page.messages.length > 0),
    )
    yield* Effect.forEach(
      read,
      brief => (brief.steered_into === null ? forget(brief.id) : sql`UPDATE delegation_briefs SET read_by = ${runId} WHERE id = ${brief.id}`),
      { discard: true },
    )

    return read.length > 0
  })

  /** Whether this turn of the child read a brief that the turn before it had put back unread. */
  const readReturned = (child: string, runId: string) =>
    Effect.map(sql`SELECT id FROM delegation_briefs WHERE child_thread = ${child} AND read_by = ${runId} LIMIT 1`, rows => rows.length > 0)

  const started = Effect.fnUntraced(function* (turn: { readonly threadId: string; readonly runId: string; readonly awaited: boolean }) {
    const row = yield* byChild(turn.threadId)
    if (Option.isNone(row)) return
    const queued = yield* takeQueued(turn.threadId, turn.runId)
    if (queued || (!turn.awaited && (yield* fromCoordinator(row.value)))) yield* follow(row.value, turn.runId)
  })

  const afterRun = Effect.fnUntraced(function* (asked: Option.Option<typeof RunInput.Type>, run: Option.Option<typeof RunStarted.Type>) {
    if (Option.isNone(asked) || Option.isNone(run) || !run.value.started) return
    // A caller that waits for the turn reads its end in its own turn.
    yield* started({ threadId: asked.value.threadId, runId: run.value.runId, awaited: asked.value.wait === true })
  })

  /** Keeps the id of a coordinator's message that a running turn was handed: that turn may still put it back unread. */
  const keepSteered = Effect.fnUntraced(function* (steered: typeof Steered.Type, queued: boolean) {
    if (steered.messageId === undefined) return
    const { threadId } = yield* (yield* Kernel).invoke(runsGet, { runId: steered.runId })
    const row = threadId === null ? Option.none() : yield* byChild(threadId)
    if (Option.isNone(row) || (!queued && !(yield* fromCoordinator(row.value)))) return
    yield* sql`INSERT OR IGNORE INTO delegation_briefs (id, child_thread, steered_into) VALUES (${steered.messageId}, ${threadId}, ${steered.runId})`
  })

  const afterSteer = Effect.fnUntraced(function* (steered: Option.Option<typeof Steered.Type>) {
    if (Option.isNone(steered)) return
    const { correlationId } = yield* CurrentInvocation
    if (steered.value.delivered !== 'new-run') {
      // A queued brief that joined a running turn started none.
      const queued = yield* isBrief(correlationId)
      if (queued) yield* forget(correlationId)
      if (steered.value.delivered === 'next-step') yield* keepSteered(steered.value, queued)
      return
    }
    const run = yield* (yield* Kernel).invoke(runsGet, { runId: steered.value.runId })
    if (run.threadId !== null) yield* started({ threadId: run.threadId, runId: run.runId, awaited: false })
  })

  /** Keeps the id of a coordinator's message that waits in the child's queue: the turn it starts carries only that id. */
  const keepQueued = Effect.fnUntraced(function* (input: typeof QueueInput.Type) {
    const row = yield* byChild(input.threadId)
    if (Option.isNone(row)) return null
    if (input.clientId !== undefined) {
      const now = yield* Clock.currentTimeMillis
      const returned = yield* sql`UPDATE delegation_briefs SET returned_at = ${now}
        WHERE id = ${input.clientId} AND child_thread = ${input.threadId} AND steered_into IS NOT NULL RETURNING id`
      if (returned.length > 0) return input.clientId
    }
    const { correlationId } = yield* CurrentInvocation
    if (!(yield* fromCoordinator(row.value)) && !(yield* isBrief(correlationId))) return null
    // Named and kept before it is queued: an idle child's queue sends it at once.
    const id = input.clientId ?? WallClock.randomId()
    yield* sql`INSERT OR IGNORE INTO delegation_briefs (id, child_thread) VALUES (${id}, ${input.threadId})`

    return id
  })

  const around = (operation: string, wrap: Extract<Contribution['spec'], { readonly phase: 'around' }>['wrap']): EachContribution =>
    contributeEach({
      only: operation,
      select: candidate => candidate.id === operation,
      build: () => ({ phase: 'around', name: 'later-briefs', band: 'outermost', wrap }),
    })

  const contributions = [
    around('agent.run', next => input => {
      const run = next(input)
      return Effect.isEffect(run)
        ? Effect.tap(run, output => Effect.uninterruptible(quietly('a later brief will not report', afterRun(decodeRunInput(input), decodeRunStarted(output)))))
        : run
    }),
    around('agent.steer', next => input => {
      const run = next(input)
      return Effect.isEffect(run)
        ? Effect.tap(run, output => Effect.uninterruptible(quietly('a later brief will not report', afterSteer(decodeSteered(output)))))
        : run
    }),
    around(
      'agent.queue.add',
      next => input =>
        Effect.gen(function* () {
          const asked = decodeQueueInput(input)
          const id = Option.isNone(asked)
            ? null
            : yield* keepQueued(asked.value).pipe(
                Effect.catchCause(cause => Effect.as(Effect.logWarning('delegation: a queued brief will not report', { cause: String(cause) }), null)),
              )
          const add = next(id === null ? input : { ...input, clientId: id })
          if (!Effect.isEffect(add)) return yield* Effect.die('agent.queue.add answers once')

          return yield* id === null ? add : Effect.onError(add, () => quietly('a refused brief was not forgotten', forget(id)))
        }),
    ),
  ]

  return { contributions, readReturned }
}

/** Whether the coordinator set its own wake on this run (`wake.me`): it is woken by that one, whether it fired already or not. */
export const wakesItself = Effect.fn('coordinator own wake')(function* (input: { readonly parentId: string; readonly runId: string; readonly state: string }) {
  const kernel = yield* Kernel
  const triggers = yield* kernel.invoke(triggersList, { threadId: input.parentId }).pipe(Effect.orElseSucceed(() => []))

  return triggers.some(trigger => {
    if (trigger.source.type !== 'run' || wakeThreadOf(trigger.action) !== input.parentId || (!trigger.enabled && trigger.fires === 0)) return false
    const source = decodeRunSource(trigger.source.config)
    return (
      Option.isSome(source) && source.value.runIds.includes(input.runId) && (source.value.states ?? RunStates.terminal).some(state => state === input.state)
    )
  })
})

/**
 * Whether the child ended this turn by mailing its coordinator, and that mail reached a turn: a report would say it a
 * second time. A mail sent with `wake: false` names no turn, so the report still comes. `messages` are newest first.
 * With `anywhere` a mail earlier in the turn counts too: its coordinator was never told that this turn began.
 */
export const toldByMail = Effect.fn('child told by mail')(function* (input: {
  readonly parentId: string
  readonly childId: string
  readonly since: number
  readonly messages: ReadonlyArray<Message>
  readonly anywhere: boolean
}) {
  const lastCall = input.messages.flatMap(message => message.parts.toReversed()).find(part => part._tag === 'ToolCall')
  if (!input.anywhere && (lastCall === undefined || !sendsMail(lastCall.tool))) return false
  const kernel = yield* Kernel
  const invocation = yield* CurrentInvocation
  // By id, and as the coordinator's thread: its box holds what it was sent. A kernel without agent mail has none.
  const mails = yield* kernel.invokeEncoded('agents.read', { thread: input.childId, limit: 10 }).pipe(
    withInvocation({ ...invocation, scope: { ...invocation.scope, thread: input.parentId } }),
    Effect.map(encoded => Option.getOrElse(decodeMails(encoded), () => [])),
    Effect.orElseSucceed(() => []),
  )

  return mails.some(mail => mail.fromThread === input.childId && mail.thread === input.parentId && mail.runId !== null && mail.createdAt >= input.since)
})
