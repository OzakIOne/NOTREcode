import { agentEvents, isAgentProgress, type AgentEvent } from '@maocode/agent-loop/contracts'
import { type RunEvent, RunStates, runsGet, runsWatch } from '@maocode/runs/contracts'
import { KernelClient } from '@maocode/web-plugin/client'
import type { TurnStep } from '@maocode/web-plugin/page-sources'
import { Effect, Queue, Stream } from 'effect'

/** What one `agent.events` step says a thread is doing: a turn that ended is idle again, one parked on an approval waits. */
const stateOf = (event: AgentEvent): TurnStep['state'] => (event._tag === 'TurnFinished' ? null : event._tag === 'ApprovalNeeded' ? 'waiting' : 'running')

/**
 * Whether a step changes the thread list itself: a thread is created before its run starts, so the first step of a turn
 * lists it while it runs; a finished turn also moves its age and order. Other steps change nothing the list shows.
 */
const refreshes = (event: AgentEvent): boolean => event._tag === 'TurnFinished' || (event._tag === 'StepStarted' && event.step === 1)

/** One `agent.events` step as the thread list reads it. */
const turnStepOf = (event: AgentEvent): TurnStep => ({ threadId: event.threadId, state: stateOf(event), refresh: refreshes(event) })

/**
 * The step a run's lifecycle is for a run whose thread this page knows. A run that ended leaves its row idle and reads the facts
 * again: a stopped or failed turn publishes no `TurnFinished`, and a row kept reading "Thinking" until a reload. An
 * answered approval (multiplayer M6) moves the row the moment anyone decides, while the turn's own next step may be a
 * long tool call away. `undefined` for any other lifecycle change, or for a run whose thread is unknown.
 */
const lifecycleStepOf = (entry: RunEvent, threadOf: (runId: string) => string | undefined): TurnStep | undefined => {
  const threadId = threadOf(entry.runId)
  const event = entry.event
  if (threadId === undefined || event._tag !== 'Lifecycle') return undefined
  if (RunStates.isTerminal(event.state)) return { threadId, state: null, refresh: true }
  // A run parked on work that still goes on (a CLI session's background tasks, a timer) is working, never idle.
  if (event.state === 'waiting') return { threadId, state: 'running', refresh: false }
  if (event.answered === undefined) return undefined
  return { threadId, state: event.state === 'waitingApproval' ? 'waiting' : 'running', refresh: false }
}

/** Whether a lifecycle change moves a row: the run ended, or someone answered its approval. */
const movesRow = (entry: RunEvent): boolean =>
  entry.event._tag === 'Lifecycle' && (RunStates.isTerminal(entry.event.state) || entry.event.state === 'waiting' || entry.event.answered !== undefined)

/**
 * The rows the runs' lifecycle moves. A run this page saw no turn step of (it parked before the page opened, or it is
 * not an agent turn) is looked up once (`threadOf`) when an answer or its end would move a row: otherwise a question
 * answered on a fresh page left its thread under "Needs you" after the run went on.
 */
const lifecycleSteps = <E, R>(options: {
  readonly entries: Stream.Stream<RunEvent, E, R>
  readonly threads: Map<string, string>
  readonly threadOf: (runId: string) => Effect.Effect<string | null>
}): Stream.Stream<TurnStep, E, R> =>
  options.entries.pipe(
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
    Stream.map(entry => lifecycleStepOf(entry, runId => options.threads.get(runId))),
    Stream.filter((step): step is TurnStep => step !== undefined),
  )

const answeredListeners = new Set<(threadId: string) => void>()

/**
 * A question this page answered moves its thread's row out of "Needs you" in the frame the answer is accepted, as the
 * header does (S1, optimistic): the run's own `answered` lifecycle follows once its driver hears the answer, and a run
 * that parks again moves the row back.
 */
const answeredHere = Stream.callback<TurnStep>(queue =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const listener = (threadId: string) => void Queue.offerUnsafe(queue, { threadId, state: 'running', refresh: false })
      answeredListeners.add(listener)
      return listener
    }),
    listener => Effect.sync(() => answeredListeners.delete(listener)),
  ),
)

/** How the page reads a turn's steps and its run's lifecycle as the thread list's rows. */
export class TurnSteps {
  static readonly ofEvent = turnStepOf
  static readonly ofLifecycle = lifecycleStepOf
  static readonly ofLifecycles = lifecycleSteps
  static readonly answeredHere = answeredHere
  /** `questions.answer` took this page's answer for a question a run on `threadId` waits on. */
  static readonly answered = (threadId: string): void => {
    for (const listener of answeredListeners) listener(threadId)
  }
}

/**
 * The page's turn steps (`@maocode/web-plugin/page-sources`), read from `agent.events` once a view follows them, and the
 * lifecycle of every run on a thread: an answered approval, and the end of the run.
 */
export const turnSteps = Stream.unwrap(
  KernelClient.use(client =>
    Effect.sync(() => {
      const threads = new Map<string, string>()
      const turns = client.stream(agentEvents, {}).pipe(
        Stream.filter(isAgentProgress),
        Stream.map(delivery => {
          threads.set(delivery.event.runId, delivery.event.threadId)
          return turnStepOf(delivery.event)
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
      return Stream.merge(Stream.merge(turns, answers), answeredHere)
    }),
  ),
)
