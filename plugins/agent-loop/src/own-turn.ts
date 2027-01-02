import { localParticipant, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsGet, runsList, type RunSummary } from '@notrecode/runs/contracts'
import { turnUserOf } from '@notrecode/runs/turn-user'
import { agentTurnAdmits, agentTurnVouches, type agentTurnPerson } from '@notrecode/runtime-contracts/turn-admission'
import { type Message, messagesList } from '@notrecode/threads/contracts'
import { Effect, Option } from 'effect'
import { activeStates } from './contributions/run-common.ts'
import { contextInjectionRecipient } from './context-injection-delta.ts'
import { LastTurn } from './last-turn.ts'
import { registered } from './registry.ts'
import { TurnMessages } from './turn-messages.ts'

/**
 * Whose words the turn that runs on a thread may read (owner 2026-12-26): a turn acts for the person it runs for, so a
 * message of someone who may do less waits and starts the next turn, for its writer.
 */

/** The person a turn runs for; a turn that names nobody readable counts as the installation's own. */
const userOf = (input: (typeof runsGet.output.Type)['input']): Participant => Option.getOrElse(turnUserOf(input), () => localParticipant)

const samePerson = (one: Participant, other: Participant) =>
  one.id === other.id && one.kind === other.kind && one.installation === other.installation && one.onBehalfOf === undefined && other.onBehalfOf === undefined

/**
 * Whether what `writer` writes may join the turn that runs for `user`. Where nothing compares rights everyone joins;
 * rights that could not be read keep the message out.
 */
export const joinsTurn = Effect.fn('own-turn admits')(function* (input: {
  readonly threadId: string
  readonly writer: Participant
  readonly user: Participant
}) {
  if (samePerson(input.writer, input.user)) return true
  if (!(yield* registered(agentTurnAdmits.id))) return true
  const kernel = yield* Kernel

  return yield* kernel.invoke(agentTurnAdmits, input).pipe(
    Effect.map(answer => answer.joins),
    Effect.orElseSucceed(() => false),
  )
})

/** Who the turn that answers `writer` runs for: the writer, or whoever speaks for them here. */
export const answersAs = Effect.fn('own-turn answers as')(function* (input: { readonly threadId: string; readonly writer: Participant }) {
  if (!(yield* registered(agentTurnAdmits.id))) return input.writer
  const kernel = yield* Kernel

  return yield* kernel.invoke(agentTurnAdmits, { ...input, user: input.writer }).pipe(
    Effect.map(answer => answer.startsAs ?? input.writer),
    Effect.orElseSucceed(() => input.writer),
  )
})

const isActive = (state: RunSummary['state']) => activeStates.some(candidate => candidate === state)

/** The run as the server reads it: whether a message waits must not depend on what its writer may see. */
const asServer = withInvocation({ participant: localParticipant, scope: {}, correlationId: 'own-turn' })

/**
 * The turn that runs on a thread and does not take `writer`'s words, or none: nothing runs (or no plugin keeps
 * runs), or they may join it. The turn is `runId` while that one is active, else the thread's newest.
 */
export const turnClosedTo = Effect.fn('own-turn closed to')(function* (input: {
  readonly threadId: string
  readonly writer: Participant
  readonly runId?: string | undefined
}) {
  if (!(yield* registered(runsGet.id))) return Option.none()
  const kernel = yield* Kernel
  const named = input.runId === undefined ? undefined : yield* kernel.invoke(runsGet, { runId: input.runId }).pipe(asServer)
  const last = named !== undefined && isActive(named.state) ? undefined : Option.getOrUndefined(yield* LastTurn.of(input.threadId).pipe(asServer))
  const newest = last !== undefined && isActive(last.state) ? yield* kernel.invoke(runsGet, { runId: last.runId }).pipe(asServer) : undefined
  const turn = named !== undefined && isActive(named.state) ? named : newest
  if (turn === undefined) return Option.none()
  const joins = yield* joinsTurn({ threadId: input.threadId, writer: input.writer, user: userOf(turn.input) })

  return joins ? Option.none() : Option.some({ runId: turn.runId, state: turn.state })
})

type TurnPerson = typeof agentTurnPerson.output.Type

/** The newest messages one read of a thread's turn looks at: the page `messages.list` returns at its largest. */
const readPage = 500

/** Whether a correlation id belongs to the run: the run's id itself, or a key that starts with `<run id>/` or `<run id>:`. */
export const postedBy = (correlationId: string, runId: string) =>
  correlationId === runId || correlationId.startsWith(`${runId}/`) || correlationId.startsWith(`${runId}:`)

/**
 * The messages a turn reads, newest first, or `undefined` when the messages do not reach far enough to say. The turn reads
 * from the newest message of an earlier run of the thread (or the thread's first message) to the newest. The messages of
 * the thread's runs are the agent's own, wakes included, and what the loop injected is skipped; every other message is
 * input. `complete` says whether `messages` (newest first) reach the thread's first message: without an earlier own
 * message in them, a reading that does not reach the start is not taken.
 */
const inputsOf = (input: {
  readonly messages: ReadonlyArray<Message>
  readonly complete: boolean
  readonly runs: ReadonlyArray<RunSummary>
  readonly turn: RunSummary
  /** Only messages written at or before this time (ms) count; the run is taken to have read nothing later. */
  readonly until?: number | undefined
}): ReadonlyArray<Message> | undefined => {
  const runOf = (message: Message) => input.runs.find(run => postedBy(message.correlationId, run.runId))
  const until = input.until
  const known = until === undefined ? input.messages : input.messages.filter(message => message.at <= until)
  const ordered = [...known].sort((one, other) => other.seq - one.seq)
  const earlier = ordered.find(message => {
    const run = runOf(message)

    return run !== undefined && run.createdAt < input.turn.createdAt
  })
  if (earlier === undefined && !input.complete) return undefined
  const start = earlier?.seq ?? 0

  return ordered.filter(message => message.seq > start && runOf(message) === undefined && contextInjectionRecipient(message) === undefined)
}

/**
 * Whether every input a turn reads was written by `person` directly, or is a message `vouched` passes on the person's own
 * turn (a helper the person's turn started). A message that cannot be read says no.
 */
export const onlyPersonWrote = (input: {
  readonly messages: ReadonlyArray<Message>
  readonly complete: boolean
  readonly runs: ReadonlyArray<RunSummary>
  readonly turn: RunSummary
  readonly person: Participant
  readonly until?: number | undefined
  readonly vouched: (message: Message) => boolean
}): boolean => {
  const inputs = inputsOf(input)
  if (inputs === undefined) return false

  return inputs.every(message => {
    const writer = TurnMessages.writerOf(message)

    return samePerson(writer, input.person) || input.vouched(message)
  })
}

/** Whether `writer` passes on `person`'s own turn for this one message (`agent.turn.vouches`): no answerer, or a failed one, says no. */
const vouchedWriter = Effect.fn('own-turn vouches')(function* (input: {
  readonly threadId: string
  readonly writer: Participant
  readonly person: Participant
  readonly messageId: string
}) {
  if (!(yield* registered(agentTurnVouches.id))) return false
  const kernel = yield* Kernel

  return yield* kernel.invoke(agentTurnVouches, input).pipe(
    Effect.map(answer => answer.vouched),
    Effect.orElseSucceed(() => false),
  )
})

/**
 * Reads the thread's newest messages and the runs that wrote them; a read that fails answers `false`: someone else wrote.
 * Each message another writer than the person wrote is asked once whether it passes on the person's own turn.
 */
const onlyPersonOf = Effect.fn('own-turn only person')(function* (input: {
  readonly threadId: string
  readonly turn: RunSummary
  readonly person: Participant
  readonly until?: number | undefined
}) {
  const kernel = yield* Kernel

  return yield* Effect.gen(function* () {
    const kinds = yield* LastTurn.kinds
    const runs = yield* kernel.invoke(runsList, { kinds, threadId: input.threadId, limit: 1000 })
    const page = yield* kernel.invoke(messagesList, { thread: input.threadId, order: 'desc', limit: readPage, view: 'full' })
    const read = { messages: page.messages, complete: page.next === null, runs, turn: input.turn, until: input.until }
    const inputs = inputsOf(read)
    if (inputs === undefined) return false
    const others = inputs.filter(message => !samePerson(TurnMessages.writerOf(message), input.person))
    const vouched = new Map(
      yield* Effect.forEach(others, message =>
        Effect.map(
          vouchedWriter({ threadId: input.threadId, writer: TurnMessages.writerOf(message), person: input.person, messageId: message.id }),
          (ok): [string, boolean] => [message.id, ok],
        ),
      ),
    )

    return onlyPersonWrote({ ...read, person: input.person, vouched: message => vouched.get(message.id) === true })
  }).pipe(Effect.orElseSucceed(() => false))
})

/**
 * Whose turn a call from the thread's agent serves; what cannot be read is said, never taken for the owner's. With `runId`,
 * the person of that one run of the thread (a run of another thread is `Unknown`), read as it stood at `until` (ms).
 */
export const turnPerson = Effect.fn('own-turn person')(function* (input: {
  readonly threadId: string
  readonly runId?: string | undefined
  readonly until?: number | undefined
}) {
  if (!(yield* registered(runsGet.id))) return { _tag: 'NoTurn' } satisfies TurnPerson
  const kernel = yield* Kernel

  const personOf = Effect.fn('own-turn person of run')(function* (run: typeof runsGet.output.Type) {
    const person = Option.getOrUndefined(turnUserOf(run.input))
    if (person === undefined) return { _tag: 'Unknown' } satisfies TurnPerson
    const onlyPerson = yield* onlyPersonOf({ threadId: input.threadId, turn: run, person, until: input.until })

    return { _tag: 'Person', person, onlyPerson, runId: run.runId } satisfies TurnPerson
  })

  return yield* Effect.gen(function* () {
    if (input.runId !== undefined) {
      const named = yield* kernel.invoke(runsGet, { runId: input.runId })
      if (named.threadId !== input.threadId) return { _tag: 'Unknown' } satisfies TurnPerson

      return yield* personOf(named)
    }
    const { turn, none } = yield* LastTurn.serving(input.threadId)
    if (turn === undefined) return none ? ({ _tag: 'NoTurn' } satisfies TurnPerson) : ({ _tag: 'Unknown' } satisfies TurnPerson)

    return yield* personOf(yield* kernel.invoke(runsGet, { runId: turn.runId }))
  }).pipe(
    asServer,
    Effect.orElseSucceed((): TurnPerson => ({ _tag: 'Unknown' })),
  )
})
