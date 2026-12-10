import { contribute, Kernel, whenLoaded } from '@maocode/kernel'
import { runsGet, runsList } from '@maocode/runs/contracts'
import { messagesList, threadsGet } from '@maocode/threads/contracts'
import { type ThreadFacts, threadsCounts, threadsFacts } from '@maocode/threads/facts'
import { Effect, Option, Schema } from 'effect'
import { turnRunKind } from './contracts.ts'

/** The thread list row's state and activity (`threads.facts`): what the thread's last turn is doing, in a few words. */

const working: ReadonlyArray<string> = ['queued', 'running']
const waiting: ReadonlyArray<string> = ['waitingApproval', 'waiting', 'paused']

/** `Using fs.read` while a tool call has no result yet, `Thinking` otherwise. */
const activityOf = (threadId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const page = yield* kernel.invoke(messagesList, { thread: threadId, order: 'desc', limit: 4 })
    const answered = new Set(page.messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'ToolResult' ? [part.callId] : []))))
    for (const message of page.messages)
      for (const part of message.parts.toReversed()) if (part._tag === 'ToolCall' && !answered.has(part.callId)) return `Using ${part.tool}`
    return 'Thinking'
  }).pipe(Effect.orElseSucceed(() => 'Thinking'))

/** The fleet worker a turn was bound to (`agent.run { execution }`), or `''` when it ran here. */
const BoundTurn = Schema.Struct({ execution: Schema.optionalKey(Schema.Struct({ workerId: Schema.String })) })
const workerOf = (input: typeof Schema.Json.Type) =>
  Option.match(Schema.decodeUnknownOption(BoundTurn)(input), { onNone: () => '', onSome: bound => bound.execution?.workerId ?? '' })

/**
 * The tool each thread's run waits on the person for, by thread: any run kind (a turn, a CLI's question, a workflow), so a
 * row waiting on someone is grouped under Needs you whatever parked it. One read for the whole page.
 */
const personWaits = Effect.gen(function* () {
  const kernel = yield* Kernel
  const parked = yield* kernel.invoke(runsList, { states: ['waitingApproval'], limit: 500 })
  return new Map(
    parked.flatMap(run =>
      run.threadId === null || run.pendingApproval === null ? [] : [[run.threadId, run.pendingApproval.request?.tool ?? 'approval'] as const],
    ),
  )
}).pipe(Effect.orElseSucceed(() => new Map<string, string>()))

const factsOf = (base: ThreadFacts, waits: ReadonlyMap<string, string>) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const waitingOn = waits.get(base.thread)
    const [last] = yield* kernel.invoke(runsList, { kind: turnRunKind, threadId: base.thread, limit: 1 })
    if (waitingOn !== undefined && (last === undefined || !working.includes(last.state)))
      return { ...base, state: 'waiting' as const, activity: 'Waiting for you', waitingOn }
    if (last === undefined) return base
    // The binding is the turn's input, which the summary leaves out: one read of the last turn per row.
    const detail = yield* kernel.invoke(runsGet, { runId: last.runId }).pipe(Effect.option)
    const facts = { ...base, host: Option.match(detail, { onNone: () => '', onSome: found => workerOf(found.input) }) }
    if (working.includes(last.state)) return { ...facts, state: 'working' as const, activity: yield* activityOf(facts.thread) }
    if (waiting.includes(last.state))
      return { ...facts, state: 'waiting' as const, activity: last.pendingApproval === null ? 'Waiting' : 'Waiting for approval' }
    if (last.state === 'failed') return { ...facts, state: 'failed' as const }
    return facts
  }).pipe(Effect.orElseSucceed(() => base))

const threadFactsContribution = whenLoaded(
  contribute(threadsFacts).finalize({
    name: 'agent-loop-state',
    map: output =>
      Effect.gen(function* () {
        const waits = yield* personWaits
        return { facts: yield* Effect.forEach(output.facts, base => factsOf(base, waits), { concurrency: 8 }) }
      }),
  }),
)

/**
 * The thread list's Working count (`threads.counts`): threads with a turn queued, running, waiting, parked or waiting on
 * the person; the list draws that last kind under Needs you and takes it out of Active itself.
 */
const workingCount = (project: string | undefined) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const active = yield* kernel.invoke(runsList, { kind: turnRunKind, states: ['queued', 'running', 'waiting', 'waitingApproval', 'parked'], limit: 500 })
    const threads = [...new Set(active.flatMap(run => (run.threadId === null ? [] : [run.threadId])))]
    if (project === undefined) return threads.length
    const inProject = yield* Effect.forEach(
      threads,
      thread =>
        kernel.invoke(threadsGet, { thread }).pipe(
          Effect.map(found => found.project === project),
          Effect.orElseSucceed(() => false),
        ),
      { concurrency: 8 },
    )
    return inProject.filter(Boolean).length
  }).pipe(Effect.orElseSucceed(() => 0))

const threadCountsContribution = whenLoaded(
  contribute(threadsCounts).finalize({
    name: 'agent-loop-working',
    map: (output, input) => Effect.map(workingCount(input.project), working => ({ ...output, working })),
  }),
)

export const threadListContributions = [threadFactsContribution, threadCountsContribution]
