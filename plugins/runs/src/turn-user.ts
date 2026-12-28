import { ParticipantSchema } from '@notrecode/kernel/delegation'
import { CurrentInvocation, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, Option, Schema } from 'effect'
import { runsGet } from './contracts.ts'

const TurnUser = Schema.Struct({ user: Schema.optionalKey(ParticipantSchema) })

/** Whoever a turn runs for, from its run input, when it names one that can be read. */
export const turnUserOf = (input: (typeof runsGet.output.Type)['input']): Option.Option<Participant> =>
  Option.flatMap(Schema.decodeUnknownOption(TurnUser)(input), turn => Option.fromUndefinedOr(turn.user))

/** Whether the chain ends at a job of the server, so nobody stands behind it. A turn woken many times has a long chain, so every hop is read. */
const actsForNobody = (participant: Participant): boolean =>
  participant.onBehalfOf === undefined ? participant.kind === 'automation' : actsForNobody(participant.onBehalfOf)

/**
 * A job of the server that goes on with somebody's turn (a sweep that starts a stopped one again, a wake with its result)
 * acts for the person that turn ran for: the first of `turns` that names one. A caller that acts for somebody already
 * keeps acting for them. When no turn names a person the caller stays as it is: nobody is guessed, the owner least of all.
 */
export const actingForTurn =
  (turns: ReadonlyArray<string | null | undefined>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const invocation = yield* CurrentInvocation
      if (!actsForNobody(invocation.participant)) return yield* effect
      const kernel = yield* Kernel
      const users = yield* Effect.forEach(new Set(turns.filter(turn => turn !== null && turn !== undefined)), runId =>
        kernel.invoke(runsGet, { runId }).pipe(
          Effect.map(run => turnUserOf(run.input)),
          Effect.orElseSucceed(() => Option.none<Participant>()),
        ),
      )
      const user = users.flatMap(found => Option.toArray(found)).find(found => !actsForNobody(found))
      if (user === undefined) return yield* effect

      return yield* effect.pipe(withInvocation({ ...invocation, participant: { ...invocation.participant, onBehalfOf: user } }))
    })
