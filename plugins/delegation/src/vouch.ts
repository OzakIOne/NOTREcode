import { contribute } from '@notrecode/kernel/contribution'
import { localParticipant, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { agentTurnPerson, agentTurnVouches } from '@notrecode/runtime-contracts/turn-admission'
import { Context, Effect, Option } from 'effect'
import type { SqlClient } from 'effect/sql'

/**
 * A helper a turn of the owner started counts as the owner's own agent: a brief the coordinator posts in the helper's
 * thread is the owner's words passed on (`delegation:<parent thread>`, an automation). Each brief is judged by the
 * coordinator's run that posted that very brief, as it stood when it posted it: the answer holds only when the helper's
 * delegation row names that parent, that run runs for the same person, and only they wrote what it had read. A brief whose
 * run is not known is refused. The run's answer asks the same question of its own briefs, so every hop up to the root
 * turn is judged the same way.
 */

/** How many hops up a delegation chain the answer follows before it says no. */
export const maxVouchHops = 8

/** The hops the answer being given has already followed: a nested read sees the count its caller was answered under. */
const VouchHops = Context.Reference<number>('notrecode/DelegationVouchHops', { defaultValue: () => 0 })

const automationPrefix = 'delegation:'

/** The reads run as the server, so the caller's own rights never hide the delegation rows. */
const asServer = withInvocation({ participant: localParticipant, scope: {}, correlationId: 'delegation-vouch' })

const samePerson = (one: Participant, other: Participant) =>
  one.id === other.id && one.kind === other.kind && one.installation === undefined && other.installation === undefined

/** Which run of the coordinator posted each brief, and when: the table a helper's turn judges its briefs by. */
export class BriefRuns {
  /** Creates the table; a migration of the plugin runs it. */
  static readonly create = (sql: SqlClient.SqlClient) =>
    sql`CREATE TABLE delegation_brief_runs (message_id TEXT PRIMARY KEY, child_thread TEXT NOT NULL, parent_thread TEXT NOT NULL,
      parent_run TEXT, at INTEGER NOT NULL)`

  /**
   * Keeps which run of the coordinator posted a brief, and when. `parentRun` is null when no turn of the coordinator made
   * the call: that brief passes on nobody's turn. A row that cannot be written leaves the brief unknown, so refused.
   */
  static readonly record = (
    sql: SqlClient.SqlClient,
    input: {
      readonly message: { readonly id: string; readonly thread: string; readonly at: number }
      readonly parent: string
      readonly parentRun: string | null
    },
  ) =>
    sql`INSERT OR IGNORE INTO delegation_brief_runs (message_id, child_thread, parent_thread, parent_run, at)
      VALUES (${input.message.id}, ${input.message.thread}, ${input.parent}, ${input.parentRun}, ${input.message.at})`.pipe(
      Effect.asVoid,
      Effect.catchCause(cause => Effect.logWarning('delegation: which turn posted a brief was not kept', { message: input.message.id, cause: String(cause) })),
    )
}

/**
 * Whether `writer`'s message passes on `person`'s own turn: a brief the coordinator's run of that person posted, down a
 * chain of at most `maxVouchHops`.
 */
const vouches = (
  sql: SqlClient.SqlClient,
  input: { readonly threadId: string; readonly writer: Participant; readonly person: Participant; readonly messageId: string },
) =>
  Effect.gen(function* () {
    const hops = yield* VouchHops
    if (hops >= maxVouchHops) return false
    if (input.writer.kind !== 'automation' || !input.writer.id.startsWith(automationPrefix)) return false
    const parent = input.writer.id.slice(automationPrefix.length)
    if (parent === '') return false
    const linked = yield* sql`SELECT child_thread FROM delegations WHERE parent_thread = ${parent} AND child_thread = ${input.threadId}`
    if (linked.length === 0) return false
    const posted = yield* sql<{ readonly parent_run: string | null; readonly at: number }>`SELECT parent_run, at FROM delegation_brief_runs
      WHERE message_id = ${input.messageId} AND child_thread = ${input.threadId} AND parent_thread = ${parent}`
    const run = posted[0]
    if (run === undefined || run.parent_run === null) return false
    const kernel = yield* Kernel
    if (Option.isNone(yield* Effect.option(kernel.operation(agentTurnPerson.id)))) return false
    const turn = yield* kernel
      .invoke(agentTurnPerson, { threadId: parent, runId: run.parent_run, until: run.at })
      .pipe(Effect.provideService(VouchHops, hops + 1))

    return turn._tag === 'Person' && turn.runId === run.parent_run && turn.onlyPerson && samePerson(turn.person, input.person)
  }).pipe(
    asServer,
    Effect.orElseSucceed(() => false),
  )

/** The `agent.turn.vouches` answer of the delegation plugin: a helper's brief passes on the coordinator's run that posted it. */
export const vouchContribution = (sql: SqlClient.SqlClient) =>
  contribute(agentTurnVouches).impl({
    name: 'threads',
    run: input => Effect.map(vouches(sql, input), vouched => ({ vouched })),
  })
