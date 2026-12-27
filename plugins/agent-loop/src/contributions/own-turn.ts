import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsGet } from '@notrecode/runs/contracts'
import type { MessagePart } from '@notrecode/threads/follow-contracts'
import { Effect, Option } from 'effect'
import { AgentLoopFailure, agentRun, agentSteer } from '../contracts.ts'
import { turnClosedTo } from '../own-turn.ts'
import { agentQueueAdd } from '../queue-contracts.ts'
import { registered } from '../registry.ts'
import { dependencyFailure } from './run-common.ts'
import type { ContributionDomain } from './sources.ts'

/** Puts a message in line for the thread's next turn, as whoever wrote it. */
const inLine = Effect.fn('own-turn queue message')(function* (message: {
  readonly threadId: string
  readonly text: string
  readonly attachments: ReadonlyArray<MessagePart> | undefined
  readonly key: string | undefined
}) {
  const kernel = yield* Kernel
  const { queued } = yield* kernel
    .invoke(agentQueueAdd, {
      threadId: message.threadId,
      text: message.text,
      ...(message.attachments === undefined ? {} : { attachments: message.attachments }),
      ...(message.key === undefined ? {} : { clientId: message.key }),
    })
    .pipe(Effect.catchTag('QueueFailure', error => Effect.fail(dependencyFailure('the message queue')(error))))

  return queued
})

/**
 * A message for a running turn that may not take its writer's words waits in line instead, whichever runtime the turn
 * runs on: after another machine's threads went to that machine, which judges its own, and before a runtime hands the
 * message to its live session.
 */
export const ownTurnDomain: ContributionDomain = {
  file: 'own-turn.ts',
  order: 23,
  build: () =>
    Effect.succeed([
      contribute(agentSteer).around({
        name: 'agent-own-turn',
        band: 'policy',
        wrap: next => input =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const writer = (yield* CurrentInvocation).participant
            const run = yield* Effect.option(kernel.invoke(runsGet, { runId: input.runId }))
            const threadId = Option.getOrUndefined(run)?.threadId ?? undefined
            if (threadId === undefined) return yield* next(input)
            const closed = yield* turnClosedTo({ threadId, writer, runId: input.runId }).pipe(Effect.mapError(dependencyFailure('the running turn')))
            if (Option.isNone(closed)) return yield* next(input)
            // Without the queue only a new turn takes the message, and a runtime could still hand it to its live session.
            if (!(yield* registered(agentQueueAdd.id)))
              return yield* new AgentLoopFailure({
                message: 'The turn that runs here was started by someone who may do more, so this message starts its own turn.',
                hint: 'Send it again once this turn ends.',
              })
            const queued = yield* inLine({ threadId, text: input.text, attachments: input.attachments, key: input.idempotencyKey })

            return { runId: closed.value.runId, delivered: 'queued' as const, queuedFor: 'next-turn' as const, queuedId: queued.id }
          }),
      }),
      contribute(agentRun).around({
        name: 'agent-own-turn',
        band: 'policy',
        wrap: next => input =>
          Effect.gen(function* () {
            const message = input.message
            // A caller that keeps its message when a turn runs posts it itself; without a queue it is posted for the next turn.
            if (message === undefined || message.postWhenJoined === false || !(yield* registered(agentQueueAdd.id))) return yield* next(input)
            const writer = (yield* CurrentInvocation).participant
            const closed = yield* turnClosedTo({ threadId: input.threadId, writer }).pipe(Effect.mapError(dependencyFailure('the running turn')))
            if (Option.isNone(closed)) return yield* next(input)
            const text = message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join('\n\n')
            yield* inLine({ threadId: input.threadId, text, attachments: message.parts.filter(part => part._tag !== 'Text'), key: input.idempotencyKey })

            return { ...closed.value, started: false }
          }),
      }),
    ]),
}
