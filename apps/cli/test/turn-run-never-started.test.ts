import { assert, describe, it } from '@effect/vitest'
import { agentEvents, agentInterrupt, agentRun, turnRunKind } from '@maocode/agent-loop/contracts'
import { type OperationDef, type UnaryKind } from '@maocode/kernel'
import { type RunDetail, runsGet, runsWatch } from '@maocode/runs/contracts'
import { type Message, messagesSend } from '@maocode/threads/contracts'
import { Cause, Effect, Exit, Fiber, Option, Schema, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { CliFailure } from '../src/errors.ts'
import { type ReplCalls, turns } from '../src/turn.ts'

const threadId = 'thread-never-started'
const runId = 'run-never-started'

const posted: Message = {
  id: 'message-never-started',
  thread: threadId,
  seq: 1,
  parts: [{ _tag: 'Text', text: 'say hi' }],
  author: { id: 'operator', kind: 'human', installation: null },
  onBehalfOf: null,
  correlationId: 'correlation-never-started',
  at: 1,
}

const queued: RunDetail = {
  runId,
  kind: turnRunKind,
  threadId,
  state: 'queued',
  reason: null,
  pendingApproval: null,
  pendingWait: null,
  createdAt: 1,
  updatedAt: 1,
  input: null,
  output: null,
  pin: { identity: 'never-started', plugins: [] },
  activities: [],
  redrives: 0,
}

/** The answer an operation's own output Schema accepts, so the fake cannot drift from the contract the turn reads. */
const answering = <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>, value: Schema.Json) => Schema.decodeUnknownEffect(operation.output)(value)

/**
 * A server whose `agent.run` answers a run id that no journal records yet, and whose journal never says a word about it:
 * what the shared server answered while the external runtime's start died before `runs.start` (qa 2026-12-11 finding 1).
 * `recorded` decides whether `runs.get` finds the run (a quiet run) or not (a run that never started).
 */
const server = (options: { readonly recorded: boolean }): ReplCalls => ({
  invoke: operation =>
    operation.id === messagesSend.id
      ? answering(operation, posted)
      : operation.id === agentRun.id
        ? answering(operation, { runId, started: true, state: 'queued' })
        : operation.id === runsGet.id
          ? options.recorded
            ? answering(operation, queued)
            : Effect.fail(new Error(`run ${runId} not found`))
          : operation.id === agentInterrupt.id
            ? Effect.fail(new Error('the quiet run is left to the test scope'))
            : Effect.die(`the fake server was not asked for ${operation.id}`),
  stream: operation =>
    operation.id === agentEvents.id || operation.id === runsWatch.id ? Stream.never : Stream.die(`the fake server was not asked to stream ${operation.id}`),
  invokeEncoded: () => Effect.die('the fake server serves no encoded calls'),
  streamEncoded: () => Stream.die('the fake server serves no encoded streams'),
})

const turn = (calls: ReplCalls) =>
  turns.run({
    kernel: calls,
    threadId,
    start: { _tag: 'message', parts: [{ _tag: 'Text', text: 'say hi' }] },
    agent: 'claude-code',
    model: undefined,
    decide: () => Effect.succeed('approve'),
    emit: () => Effect.void,
  })

describe('a turn whose run never reaches the journal', () => {
  it.effect('fails with the next step instead of waiting forever', () =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(turn(server({ recorded: false })), { startImmediately: true })
      yield* TestClock.adjust('31 seconds')
      const exit = yield* Fiber.await(fiber)
      if (!Exit.isFailure(exit)) return assert.fail('the turn ended successfully with no run')
      const failure = Option.getOrUndefined(Cause.findErrorOption(exit.cause))
      if (!(failure instanceof CliFailure)) return assert.fail(`the turn failed with ${String(failure)} instead of a CliFailure`)
      assert.include(failure.message, 'never started')
      assert.include(failure.hint, 'NOTRECODE_SHARED_SERVER=off')
    }),
  )

  it.effect('keeps waiting on a run the journal has but that is still quiet', () =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(turn(server({ recorded: true })), { startImmediately: true })
      yield* TestClock.adjust('31 seconds')
      assert.isUndefined(fiber.pollUnsafe(), 'a recorded run is followed, however long it takes')
      // Leaving the turn interrupts the run and waits (bounded) for it to end, on this test's clock.
      const leaving = yield* Effect.forkChild(Fiber.interrupt(fiber), { startImmediately: true })
      yield* TestClock.adjust('11 seconds')
      yield* Fiber.join(leaving)
    }),
  )
})
