import { agentEvents, isAgentProgress, type AgentEvent } from '@notrecode/agent-loop/contracts'
import { type RunEvent, RunStates, runsGet, runsWatch } from '@notrecode/runs/contracts'
import { webServerTurns } from '@notrecode/paired-servers/contracts'
import { threadsPersonWaits } from '@notrecode/threads/facts'
import { Connection, KernelClient } from '@notrecode/web-plugin/client'
import { pageTurns, type TurnStep } from '@notrecode/web-plugin/page-sources'
import { Effect, Result, Stream } from 'effect'

/** A fleet row sees only agent events, not the paired server's cancelled run lifecycle. */
const ended = (event: AgentEvent) => event._tag === 'TurnFinished' || event._tag === 'Interrupted'

/** What one `agent.events` step says a thread is doing: a turn that ended is idle again, one parked on an approval waits. */
const stateOf = (event: AgentEvent): TurnStep['state'] => (ended(event) ? null : event._tag === 'ApprovalNeeded' ? 'waiting' : 'running')

/** One `agent.events` step as the thread list reads it. */
const turnStepOf = (event: AgentEvent): TurnStep => ({ threadId: event.threadId, state: stateOf(event) })

/** Whether a waiting event is a CLI session's background work waiting for its jobs (not a turn's own park). */
const isBackgroundWait = (event: Extract<RunEvent['event'], { readonly _tag: 'Lifecycle' }>): boolean => {
  const wait = event.pendingWait
  return wait !== undefined && wait !== null && wait.kind === 'event' && wait.event?.startsWith('agent.background:') === true
}

/**
 * The step a run's lifecycle is for a run whose thread this page knows. A run that ended leaves its row idle and reads the facts
 * again: a stopped or failed turn publishes no `TurnFinished`, and a row kept reading "Thinking" until a reload. An
 * answered approval (multiplayer M6) moves the row the moment anyone decides, while the turn's own next step may be a
 * long tool call away. `undefined` for any other lifecycle change, or for a run whose thread is unknown. A CLI session's
 * background wait is read from `threads.facts` (`backgroundJobs`), not shown as a working turn.
 */
const lifecycleStepOf = (entry: RunEvent, threadOf: (runId: string) => string | undefined): TurnStep | undefined => {
  const threadId = threadOf(entry.runId)
  const event = entry.event
  if (threadId === undefined || event._tag !== 'Lifecycle') return undefined
  // A run held back for its project's settings works no more: the row reads the facts again, which say what it waits for.
  if (RunStates.isTerminal(event.state) || event.held !== undefined) return { threadId, state: null }
  if (event.state === 'waiting' && isBackgroundWait(event)) return undefined
  // A run parked on work that still goes on (a CLI session's background tasks, a timer) works; an answer moves any run.
  // The same reading as `ThreadSections.rowStateOfRun` (what `threads.facts` makes of these states), so the counts agree;
  // spelled here because an app reaches a plugin only through the kernel (composition guard G1).
  if (event.state !== 'waiting' && event.answered === undefined) return undefined
  return { threadId, state: event.state === 'waitingApproval' || event.state === 'paused' || event.state === 'queued' ? 'waiting' : 'running' }
}

/** A row's step and the run it came from. */
interface RunStep {
  readonly runId: string
  readonly step: TurnStep
}

/** A plugin's question that starts or stops holding a thread's turn, which goes on running meanwhile (`threads.personWaits`). */
interface PersonWait {
  readonly threadId: string
  readonly waits: boolean
}

/** The connection is back after a drop: a turn may have ended meanwhile, and a paired server's turns are not said again. */
const returned = 'returned' as const

/**
 * The steps as the rows take them: a run that ends clears its row only when no other run on that thread moved it since.
 * A CLI session's background run that ends mid-turn would otherwise drop a working lead to Idle until its next step.
 * When the connection is back every held row is let go: its row reads the facts again, which say what still works.
 * While a plugin's question holds the turn, a step told late or by a second tool leaves the row waiting; once it is
 * answered the row reads the facts again.
 */
const heldSteps = <E, R>(steps: Stream.Stream<RunStep | PersonWait | typeof returned, E, R>): Stream.Stream<TurnStep, E, R> =>
  Stream.suspend(() => {
    const movedBy = new Map<string, string>()
    const asking = new Set<string>()
    const taken = (entry: RunStep | PersonWait | typeof returned): ReadonlyArray<TurnStep> => {
      if (entry === returned) {
        const held = new Set([...movedBy.keys(), ...asking])
        movedBy.clear()
        asking.clear()
        return [...held].map(threadId => ({ threadId, state: null }))
      }
      if ('waits' in entry) {
        if (entry.waits) asking.add(entry.threadId)
        else asking.delete(entry.threadId)
        return [{ threadId: entry.threadId, state: entry.waits ? 'waiting' : null }]
      }
      const threadId = entry.step.threadId
      if (entry.step.state !== null) {
        movedBy.set(threadId, entry.runId)
        return asking.has(threadId) ? [] : [entry.step]
      }
      if ((movedBy.get(threadId) ?? entry.runId) !== entry.runId) return []
      movedBy.delete(threadId)
      return [entry.step]
    }
    return steps.pipe(Stream.flatMap(entry => Stream.fromIterable(taken(entry))))
  })

/** Whether a lifecycle change moves a row: the run ended, a run parked (not a background wait), or someone answered its approval. */
const movesRow = (entry: RunEvent): boolean =>
  entry.event._tag === 'Lifecycle' &&
  (RunStates.isTerminal(entry.event.state) ||
    entry.event.held !== undefined ||
    (entry.event.state === 'waiting' && !isBackgroundWait(entry.event)) ||
    entry.event.answered !== undefined)

/**
 * The rows the runs' lifecycle moves. A run this page saw no turn step of (it parked before the page opened, or it is
 * not an agent turn) is looked up once (`threadOf`) when an answer or its end would move a row: otherwise a question
 * answered on a fresh page left its thread under "Needs you" after the run went on.
 */
const lifecycleSteps = <E, R>(options: {
  readonly entries: Stream.Stream<RunEvent, E, R>
  readonly threads: Map<string, string>
  readonly threadOf: (runId: string) => Effect.Effect<string | null>
}): Stream.Stream<RunStep, E, R> => {
  /** The runs last seen held back: their next lifecycle change says the hold is over, so the row reads the facts again. */
  const held = new Set<string>()
  const released = (entry: RunEvent): TurnStep | undefined => {
    if (entry.event._tag !== 'Lifecycle') return undefined
    if (entry.event.held !== undefined) {
      held.add(entry.runId)
      return undefined
    }
    const threadId = options.threads.get(entry.runId)
    return held.delete(entry.runId) && threadId !== undefined ? { threadId, state: null } : undefined
  }
  return options.entries.pipe(
    Stream.mapEffect(entry =>
      options.threads.has(entry.runId) || !movesRow(entry)
        ? Effect.succeed(entry)
        : options.threadOf(entry.runId).pipe(
            Effect.map(threadId => {
              if (threadId !== null) options.threads.set(entry.runId, threadId)
              return entry
            }),
          ),
    ),
    Stream.filterMap(entry => {
      const release = released(entry)
      const step = lifecycleStepOf(entry, runId => options.threads.get(runId)) ?? release
      return step === undefined ? Result.failVoid : Result.succeed({ runId: entry.runId, step })
    }),
  )
}

/** How the page reads a turn's steps and its run's lifecycle as the thread list's rows. */
export class TurnSteps {
  static readonly ofEvent = turnStepOf
  static readonly ofLifecycle = lifecycleStepOf
  static readonly ofLifecycles = lifecycleSteps
  static readonly held = heldSteps
  static readonly returned = returned
}

/**
 * The page's turn steps (`@notrecode/web-plugin/page-sources`), read from `agent.events` once a view follows them, and the
 * lifecycle of every run on a thread: an answered approval, and the end of the run. A paired server's turns come from
 * `web.serverTurns` (QR#5: a fleet row read Idle while its turn waited); a server without web-app adds none.
 */
export const turnSteps = Stream.unwrap(
  KernelClient.use(client =>
    Effect.sync(() => {
      const threads = new Map<string, string>()
      const turns = client.stream(agentEvents, { detail: 'steps' }).pipe(
        Stream.filter(isAgentProgress),
        Stream.map(delivery => {
          threads.set(delivery.event.runId, delivery.event.threadId)
          return { runId: delivery.event.runId, step: turnStepOf(delivery.event) }
        }),
      )
      const answers = lifecycleSteps({
        entries: client.stream(runsWatch, { fromNow: true }),
        threads,
        threadOf: runId =>
          client.invoke(runsGet, { runId }).pipe(
            Effect.map(run => run.threadId),
            Effect.orElseSucceed(() => null),
          ),
      })
      const fleet = client.stream(webServerTurns, {}).pipe(
        Stream.map(event => ({ runId: event.runId, step: turnStepOf(event) })),
        Stream.catch(() => Stream.empty),
      )
      const waits = client.stream(threadsPersonWaits, {}).pipe(Stream.catch(() => Stream.empty))
      const returns = Connection.returns(client).pipe(Stream.as(returned))
      return Stream.merge(heldSteps(Stream.merge(Stream.merge(Stream.merge(Stream.merge(turns, answers), fleet), waits), returns)), pageTurns.answeredHere)
    }),
  ),
)
