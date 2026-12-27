import { agentInterrupt, agentRun } from '@notrecode/agent-loop/contracts'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { ownCleanup } from '@notrecode/runtime-contracts/force-stop'
import type { ReasoningEffort } from '@notrecode/runtime-contracts/reasoning-effort'
import type { TurnIsolation } from '@notrecode/runtime-contracts/turn-isolation'
import { usageReport } from '@notrecode/runtime-contracts/usage'
import { runsGet } from '@notrecode/runs/contracts'
import { messagesList, threadsArchive, threadsCreate, threadsPurge } from '@notrecode/threads/contracts'
import { Data, Duration, Effect, Fiber, type FileSystem, Option, type Path } from 'effect'

/** The agent that runs each subscription account kind through its official CLI. */
export const agentOfKind = { claude: 'claude-code', codex: 'codex', opencode: 'opencode' } as const
export type CliKind = keyof typeof agentOfKind
export const isCliKind = (kind: string): kind is CliKind => Object.hasOwn(agentOfKind, kind)

/** A subscription account listed for evals, as this installation's account plugin knows it. */
export interface CliSeat {
  readonly id: string
  readonly kind: CliKind
  /** The login it signs in with, by its profile's real path: two ids on one profile are one login. */
  readonly login: string
}

/** The turn did not start, or could not be read back; the message says why in one line. */
class AccountTurnFailed extends Data.TaggedError('AccountTurnFailed')<{ readonly message: string }> {}

const noUsage = { costMicros: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, reasoningTokens: 0 }

/** Every refusal of the thread and turn operations carries what to do next, and most say what went wrong too. */
const said = (error: { readonly _tag: string; readonly message?: string | undefined; readonly hint?: string | undefined }) =>
  new AccountTurnFailed({ message: [error.message, error.hint].filter(part => part !== undefined && part !== '').join(' ') || error._tag })

/** How long a stopped turn gets to end on its own, so what it spent is recorded, before it is cancelled. */
const stopGrace = Duration.seconds(10)

/**
 * A folder of its own for one turn, outside every repository: a CLI that finds a repository above its folder reads that
 * project's instructions and may work in all of it. Removed with the caller's scope, whatever happened.
 */
export const throwawayFolder = (input: {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly scratchRoot: string | undefined
  readonly prefix: string
}) =>
  Effect.gen(function* () {
    const { fs, path } = input
    // The real path: a CLI sandbox compares real paths, and macOS links its temporary directory.
    const folder = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: input.prefix, directory: input.scratchRoot }))
    for (let at = folder; at !== path.dirname(at); at = path.dirname(at))
      for (const marker of ['.git', '.jj'])
        if (yield* fs.exists(path.join(at, marker)))
          return yield* new AccountTurnFailed({
            message: `eval runs would start inside the repository ${at}: point \`evals.scratchRoot\` at a folder outside it, or unset it (\`notre config unset evals.scratchRoot\`)`,
          })

    return folder
  })

/**
 * One turn on a subscription account, as every other agent turn of this installation runs: `agent.run` on a thread of its
 * own, routed to exactly that account, so the account's lease, its plan guard and the check while the turn runs all apply
 * and the CLI signs in from its own profile. Nothing here reads, copies or links a login. The turn is stopped and its
 * thread deleted when the caller's scope closes.
 */
export const accountTurn = Effect.fn('eval account turn')(function* (input: {
  readonly kernel: KernelShape
  readonly seat: CliSeat
  readonly model: string
  readonly effort: ReasoningEffort | null
  readonly isolation: TurnIsolation
  readonly folder: string
  readonly title: string
  readonly prompt: string
  readonly timeoutSeconds: number
}) {
  const { kernel } = input
  const agent = agentOfKind[input.seat.kind]
  if (Option.isNone(yield* Effect.option(kernel.operation(agentRun.id))))
    return yield* new AccountTurnFailed({ message: 'the agent-loop plugin is off, so no account can run a turn: `notre plugins enable agent-loop`' })
  const thread = yield* Effect.acquireRelease(
    kernel.invoke(threadsCreate, { title: input.title, project: input.folder, notifyCreator: false }).pipe(Effect.mapError(said)),
    created =>
      kernel.invoke(threadsArchive, { thread: created.id }).pipe(
        Effect.andThen(kernel.invoke(threadsPurge, { threads: [created.id], confirm: true })),
        Effect.catchCause(cause => Effect.logWarning('an eval thread could not be deleted; `notre threads archive` hides it', { thread: created.id, cause })),
      ),
  )
  const runId = `eval-${globalThis.crypto.randomUUID()}`
  const interrupt = (force: boolean) => kernel.invoke(agentInterrupt, { runId, reason: 'the eval stopped this turn', force }).pipe(ownCleanup, Effect.ignore)
  // Also when the turn parked or the whole eval was cancelled: nothing may go on spending in a folder about to go.
  yield* Effect.addFinalizer(() => interrupt(true))
  const turn = yield* Effect.forkScoped(
    kernel
      .invoke(agentRun, {
        threadId: thread.id,
        runId,
        agent,
        route: { model: `${agent}/${input.model}`, account: input.seat.id, effort: input.effort },
        isolation: input.isolation,
        message: { parts: [{ _tag: 'Text', text: input.prompt }] },
        wait: true,
      })
      .pipe(Effect.mapError(said)),
  )
  const settled = yield* Fiber.join(turn).pipe(Effect.timeoutOption(Duration.seconds(input.timeoutSeconds)))
  if (Option.isNone(settled)) {
    yield* interrupt(false)
    yield* Fiber.await(turn).pipe(Effect.timeoutOption(stopGrace))
    yield* interrupt(true)
  }
  const run = yield* kernel.invoke(runsGet, { runId }).pipe(Effect.mapError(said))
  const report = yield* kernel.invoke(usageReport, { groupBy: 'thread', thread: thread.id }).pipe(Effect.orElseSucceed(() => ({ groups: [] })))
  const spent = report.groups.reduce(
    (sum, group) => ({
      costMicros: sum.costMicros + group.costMicros,
      inputTokens: sum.inputTokens + group.inputTokens,
      outputTokens: sum.outputTokens + group.outputTokens,
      cachedTokens: sum.cachedTokens + group.cachedTokens,
      reasoningTokens: sum.reasoningTokens + group.reasoningTokens,
    }),
    noUsage,
  )
  const page = yield* kernel.invoke(messagesList, { thread: thread.id, order: 'desc', limit: 500 }).pipe(Effect.mapError(said))
  const written = page.messages.filter(message => message.author.kind === 'agent')

  return {
    stopped: Option.isNone(settled) ? ('timeout' as const) : null,
    state: run.state,
    reason: run.reason,
    /** The text of the newest message that has any. */
    reply: written.map(message => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join('\n')).find(text => text !== '') ?? '',
    toolCalls: written.reduce((sum, message) => sum + message.parts.filter(part => part._tag === 'ToolCall').length, 0),
    usage: spent,
  }
})
