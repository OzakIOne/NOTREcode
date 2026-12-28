import { assert, describe } from '@effect/vitest'
import { agentRun, turnRunKind } from '@notrecode/agent-loop'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { ExternalTurnInput } from '@notrecode/agent-runtime-contracts/turn'
import { ExternalThreadHistory } from '../src/history.ts'
import { runsGet, runsStart } from '@notrecode/runs'
import { StaleEpoch } from '@notrecode/runs/contracts'
import { Deferred, Effect, Fiber, Logger, Schema } from 'effect'
import { firstBootInSetup, live, messagesOf, spawns, threadWith, withSession } from './harness.ts'

/** The turn's drive ends as it does when another server claims the run: its next write is refused. */
const takenOver = definePlugin({
  id: 'test-taken-over',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(runsStart).around({
      name: 'taken-over',
      wrap: next => input =>
        input.deferDrive === true || input.runId === undefined || !input.kind.startsWith('agent.external.')
          ? next(input)
          : Effect.fail(new StaleEpoch({ runId: input.runId, epoch: 1, message: 'claimed by a newer driver' })),
    }),
  ]),
})

/** The first line that tells how a turn's drive ended, with its level. */
const endLine = Effect.gen(function* () {
  const line = yield* Deferred.make<string>()
  const logger = Logger.make<unknown, void>(options => {
    const text = [options.message].flat().map(String).join(' ')
    if (text.includes('another process') || text.includes('outside its run')) Deferred.doneUnsafe(line, Effect.succeed(`${options.logLevel}: ${text}`))
  })

  return { line: Deferred.await(line).pipe(Effect.timeout('5 seconds')), layer: Logger.layer([logger], { mergeWithExisting: false }) }
})

firstBootInSetup()

describe('a turn another server took over', () => {
  live(
    'a native turn racing a runtime joins it and the runtime reads both messages',
    () =>
      Effect.gen(function* () {
        const arrived = yield* Deferred.make<void, unknown>()
        const resume = yield* Deferred.make<void>()
        const barrier = definePlugin({
          id: 'test-turn-race',
          version: '1.0.0',
          setup: Effect.succeed([
            contribute(runsStart).around({
              name: 'hold-claim',
              wrap: next => input =>
                input.kind === turnRunKind && input.deferDrive === true
                  ? Deferred.succeed(arrived, undefined).pipe(Effect.andThen(Deferred.await(resume)), Effect.andThen(next(input)))
                  : next(input),
            }),
          ]),
        })
        yield* withSession(
          'claude',
          () =>
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const threadId = yield* threadWith('first task')
              const native = yield* Effect.forkChild(
                kernel
                  .invoke(agentRun, { threadId, agent: 'default', model: 'scripted/default', message: { parts: [{ _tag: 'Text', text: 'native request' }] } })
                  .pipe(Effect.tapCause(cause => Deferred.failCause(arrived, cause))),
              )
              yield* Deferred.await(arrived)
              const runtime = yield* kernel.invoke(agentRun, {
                threadId,
                agent: 'claude-code',
                message: { parts: [{ _tag: 'Text', text: 'runtime request' }] },
              })
              yield* Deferred.succeed(resume, undefined)
              const joined = yield* Fiber.join(native)
              assert.isTrue(runtime.started)
              assert.isFalse(joined.started)
              assert.strictEqual(joined.runId, runtime.runId)
              const messages = yield* messagesOf(threadId)
              const run = yield* kernel.invoke(runsGet, { runId: runtime.runId })
              const turn = Schema.decodeUnknownSync(ExternalTurnInput)(run.input)
              const prompt = ExternalThreadHistory.promptOf(messages, turn)
              assert.include(prompt, 'native request')
              assert.include(prompt, 'runtime request')
            }),
          { plugins: [barrier, takenOver] },
        )
      }),
    spawns(0),
  )

  live(
    'joins a turn journaled by the previous server under its provider key',
    () =>
      withSession(
        'both',
        () =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('first task')
            const first = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code' })
            const second = yield* kernel.invoke(agentRun, { threadId, agent: 'codex' })
            assert.isTrue(first.started)
            assert.isFalse(second.started)
            assert.strictEqual(second.runId, first.runId)
          }),
        {
          plugins: [
            takenOver,
            definePlugin({
              id: 'test-old-key',
              version: '1.0.0',
              setup: Effect.succeed([
                contribute(runsStart).around({
                  name: 'old-key',
                  wrap: next => input =>
                    next(
                      input.kind === 'agent.external.claude-code' && input.deferDrive === true
                        ? { ...input, exclusiveKey: input.kind + ':' + input.threadId }
                        : input,
                    ),
                }),
              ]),
            }),
          ],
        },
      ),
    spawns(0),
  )

  live(
    'another provider joins the journaled turn on the same thread',
    () =>
      withSession(
        'both',
        () =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('first task')
            const first = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code' })
            const second = yield* kernel.invoke(agentRun, { threadId, agent: 'codex' })
            assert.isTrue(first.started)
            assert.isFalse(second.started)
            assert.strictEqual(second.runId, first.runId)
          }),
        { plugins: [takenOver] },
      ),
    spawns(0),
  )

  live(
    'leaves one plain line that names the run, not a failure',
    () =>
      Effect.gen(function* () {
        const log = yield* endLine
        yield* withSession(
          'claude',
          () =>
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const started = yield* kernel.invoke(agentRun, { threadId: yield* threadWith('first task'), agent: 'claude-code' })
              assert.strictEqual(yield* log.line, `Info: run ${started.runId} moved to another process, which continues it`)
            }),
          { plugins: [takenOver] },
        ).pipe(Effect.provide(log.layer))
      }),
    spawns(0),
  )
})
