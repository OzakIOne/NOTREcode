import { assert, describe } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsList } from '@notrecode/runs'
import { RunStates, runsBody } from '@notrecode/runs/contracts'
import { Deferred, Effect, Option, Schedule, Schema } from 'effect'
import { firstBootInSetup, live, messagesOf, spawns, textOf, threadWith, withSession } from './harness.ts'

/** The thread a turn body's input names, whichever runtime kind the body is. */
const TurnInput = Schema.Struct({ threadId: Schema.String })

/** The thread a case watches, once it has one, and whether the hold is armed. */
interface Watched {
  thread: string | null
  on: boolean
}

/**
 * Holds the first CLI turn of `held.thread` once it gave its last answer, with its run still open, and counts the turn
 * bodies that run at once on that thread, whatever runtime or journal key started them: two at once is the fault this
 * file is about. `held.on` arms the hold, so a turn that ran earlier on the same thread is left alone.
 */
const heldTurn = () => {
  const held: Watched = { thread: null, on: false }
  const reached = Deferred.makeUnsafe<void>()
  const open = Deferred.makeUnsafe<void>()
  const bodies = { now: 0, most: 0 }
  let holding = false
  const plugin = definePlugin({
    id: 'test-held-turn',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(runsBody).around({
        name: 'held-turn',
        band: 'outermost',
        wrap: next => input =>
          Effect.gen(function* () {
            const thread = Schema.decodeUnknownOption(TurnInput)(input.input)
            if (Option.isNone(thread) || thread.value.threadId !== held.thread) return yield* next(input)
            bodies.now += 1
            bodies.most = Math.max(bodies.most, bodies.now)

            return yield* Effect.ensuring(
              Effect.suspend(() => {
                if (!held.on || holding) return next(input)
                holding = true

                return Effect.tap(next(input), () => Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(open)))
              }),
              Effect.sync(() => {
                bodies.now -= 1
              }),
            )
          }),
      }),
    ]),
  })

  return { held, plugin, reached: Deferred.await(reached), open: Deferred.succeed(open, undefined), bodies }
}

/** Sends a mail with a wake, as another agent does: posted where it is addressed and its turn asked for. */
const mail = (threadId: string, to: string, body: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const current = yield* CurrentInvocation

    return yield* kernel.invokeEncoded('agents.send', { to, body, wake: true }).pipe(
      withInvocation({
        ...current,
        participant: { id: 'mail:peer', kind: 'automation', onBehalfOf: current.participant },
        scope: { thread: threadId },
        correlationId: `mail:${body}`,
      }),
    )
  })

/** The thread's runs that have not ended. */
const openRuns = (threadId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel =>
    Effect.map(kernel.invoke(runsList, { threadId, limit: 20 }), runs => runs.filter(run => !RunStates.isTerminal(run.state))),
  )

/** The thread's runs, once every one of them ended. */
const endedRuns = (threadId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel =>
    kernel.invoke(runsList, { threadId, limit: 20 }).pipe(
      Effect.repeat({
        schedule: Schedule.spaced('50 millis'),
        until: runs => runs.length > 0 && runs.every(run => RunStates.isTerminal(run.state)),
      }),
      Effect.timeout('20 seconds'),
    ),
  )

firstBootInSetup()

describe('mails that wake a thread whose turn is in flight', () => {
  live(
    'keep the one turn the thread runs, whichever turn of it each mail is addressed to',
    () => {
      const turn = heldTurn()

      return withSession(
        'both',
        () =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('first task')
            turn.held.thread = threadId
            // A turn of the other runtime first, ended: a mail to it wakes the thread, which is in another turn.
            const before = yield* kernel.invoke(agentRun, { threadId, agent: 'codex', wait: true })
            assert.strictEqual(before.state, 'completed')
            turn.held.on = true
            const running = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code' })
            yield* turn.reached

            yield* mail(threadId, `run:${before.runId}`, 'one mail')
            assert.deepStrictEqual(
              (yield* openRuns(threadId)).map(run => run.runId),
              [running.runId],
              'a mail that wakes the thread while its turn runs is read by that turn',
            )
            yield* mail(threadId, `thread:${threadId}`, 'two mails')
            assert.deepStrictEqual(
              (yield* openRuns(threadId)).map(run => run.runId),
              [running.runId],
              'the mails left one run open on the thread, the one they arrived in',
            )

            yield* turn.open
            yield* endedRuns(threadId)
            assert.strictEqual(turn.bodies.most, 1, 'one turn ran at a time on the thread, whichever runtime a mail woke')
            assert.include(textOf(yield* messagesOf(threadId)), 'one mail')
            assert.include(textOf(yield* messagesOf(threadId)), 'two mails')
          }),
        { plugins: [turn.plugin] },
      )
    },
    spawns(2),
  )
})
