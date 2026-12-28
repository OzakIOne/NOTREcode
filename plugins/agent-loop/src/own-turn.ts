import { localParticipant, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsGet, type RunSummary } from '@notrecode/runs/contracts'
import { turnUserOf } from '@notrecode/runs/turn-user'
import { agentTurnAdmits, type agentTurnPerson } from '@notrecode/runtime-contracts/turn-admission'
import { Effect, Option } from 'effect'
import { activeStates } from './contributions/run-common.ts'
import { LastTurn } from './last-turn.ts'
import { registered } from './registry.ts'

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

/** Whose turn a call from the thread's agent serves; what cannot be read is said, never taken for the owner's. */
export const turnPerson = Effect.fn('own-turn person')(function* (input: { readonly threadId: string }) {
  if (!(yield* registered(runsGet.id))) return { _tag: 'NoTurn' } satisfies TurnPerson
  const kernel = yield* Kernel

  return yield* Effect.gen(function* () {
    const { turn, none } = yield* LastTurn.serving(input.threadId)
    if (turn === undefined) return none ? ({ _tag: 'NoTurn' } satisfies TurnPerson) : ({ _tag: 'Unknown' } satisfies TurnPerson)
    const run = yield* kernel.invoke(runsGet, { runId: turn.runId })

    return Option.match(turnUserOf(run.input), {
      onNone: (): TurnPerson => ({ _tag: 'Unknown' }),
      onSome: (person): TurnPerson => ({ _tag: 'Person', person }),
    })
  }).pipe(
    asServer,
    Effect.orElseSucceed((): TurnPerson => ({ _tag: 'Unknown' })),
  )
})
