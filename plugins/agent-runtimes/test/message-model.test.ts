import type * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { agentExternalAccount } from '@notrecode/agent-runtime-contracts/accounts'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { type Message, messagesSend, ModelRef, threadsModel } from '@notrecode/threads/contracts'
import { Effect, Option, Ref, Schema } from 'effect'
import { codexProtocolId } from '@notrecode/agent-runtime-contracts/ids'
import { codexProtocol } from '../src/index.ts'
import { live, messagesOf, scratch, session, spawns, threadWith, withSession, type Scratch } from './harness.ts'

/**
 * The metadata a runtime writes on a message to name the model that answered it: the agent loop's own step stamp, which
 * `threads.model` reads to know a thread's model from any page of it.
 */
const StepStamp = Schema.Struct({
  runId: Schema.String,
  step: Schema.Number,
  promptThrough: Schema.Number,
  model: ModelRef,
})
const decodeStamp = Schema.decodeUnknownOption(StepStamp)

const stampOf = (message: Message) => {
  for (const part of message.parts) if (part._tag === 'Extension' && part.kind === 'agent.step') return Option.getOrUndefined(decodeStamp(part.data))
  return undefined
}

/** The messages one agent answers with: everything but its metadata-only markers (a session marker, a model change). */
const answersOf = (messages: ReadonlyArray<Message>, agent: string) =>
  messages.filter(message => message.author.id === `agent:${agent}` && message.parts.some(part => part._tag !== 'Extension'))

const modelsOf = (messages: ReadonlyArray<Message>, agent: string) => answersOf(messages, agent).map(message => stampOf(message)?.model ?? null)

/**
 * One codex runtime whose profile names its model, on a protocol this test supplies: codex's own lines never report a
 * model, so every message it answers on is named by the profile instead. Null configures none.
 */
const withConfiguredModel = (
  model: string | null,
  use: (dirs: Scratch) => Effect.Effect<void, unknown, Kernel | NodeServices.NodeServices>,
  plugins: Parameters<typeof session>[0]['plugins'] = [],
) =>
  Effect.flatMap(scratch, (dirs: Scratch) =>
    session(
      {
        ...dirs,
        mode: 'protocols',
        plugins,
        providers: [
          {
            definition: {
              id: 'codex',
              description: 'OpenAI Codex through `codex exec --json`, with the model its profile configures.',
              protocol: codexProtocolId,
              binary: process.execPath,
              args: [dirs.fakeCli, '--fake-codex'],
              ...(model === null ? {} : { model }),
            },
            protocols: [codexProtocol],
          },
        ],
      },
      use(dirs),
    ),
  )

/** The thread's pinned account, until `reached` is set: its limit then moves the thread to `next`, with a notice. */
const pinnedAccount = (reached: Ref.Ref<boolean>) =>
  definePlugin({
    id: 'fixture-pinned-account',
    version: '1.0.0',
    operations: [agentExternalAccount],
    setup: Effect.succeed([
      contribute(agentExternalAccount).impl({
        name: 'pinned',
        run: () =>
          Effect.map(Ref.get(reached), moved =>
            moved
              ? { account: 'next', environment: {}, pinNotice: 'own reached its limit. This thread continues on next.' }
              : { account: 'own', environment: {} },
          ),
      }),
    ]),
  })

describe.concurrent('the model an external CLI answers on', () => {
  live(
    'a long thread names its model on every message it answers with, and records the change once',
    () =>
      withSession('claude', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
          for (const text of ['second', 'third']) {
            yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text }] })
            yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
          }

          const messages = yield* messagesOf(threadId)
          const models = modelsOf(messages, 'claude-code')
          // Three turns, each answering with text, its tool result and a closing line: none of them is anonymous.
          assert.lengthOf(models, 9, 'each turn answers with three messages')
          for (const model of models) assert.deepStrictEqual(model, { model: 'claude-sonnet-4-5', provider: 'claude-code', effort: null })

          // The model did not change, so the typed change rode its first answer alone: one, not nine.
          const report = yield* kernel.invoke(threadsModel, { thread: threadId })
          assert.deepStrictEqual(
            report.changes.map(change => [change.reason, change.to.model, change.detail]),
            [['initial', 'claude-sonnet-4-5', null]],
          )
          assert.deepStrictEqual(report.current, { model: 'claude-sonnet-4-5', provider: 'claude-code', effort: null })
          // The first answer's receipt (owner round 37): this machine, and the CLI's own login with no account plugin.
          assert.isAbove(report.changes[0]?.via?.machine.length ?? 0, 0, 'the receipt names the machine')
          assert.isNull(report.changes[0]?.via?.account)
        }),
      ),
    spawns(3),
  )

  live(
    "a CLI that reports no model answers on the profile's configured one",
    () =>
      withConfiguredModel('gpt-5-codex', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('list the files')
          yield* kernel.invoke(agentRun, { threadId, agent: 'codex', wait: true })
          yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'again' }] })
          yield* kernel.invoke(agentRun, { threadId, agent: 'codex', wait: true })

          const models = modelsOf(yield* messagesOf(threadId), 'codex')
          assert.lengthOf(models, 4, 'each turn answers with its tool result and its line')
          for (const model of models) assert.deepStrictEqual(model, { model: 'gpt-5-codex', provider: 'codex', effort: null })
          // The profile named the model, so no answer has to say the CLI stayed silent.
          const report = yield* kernel.invoke(threadsModel, { thread: threadId })
          assert.deepStrictEqual(
            report.changes.map(change => [change.reason, change.to.model, change.detail]),
            [['initial', 'gpt-5-codex', null]],
          )
        }),
      ),
    spawns(2),
  )

  live(
    'a CLI that names no model keeps the recorded one when only the effort changes',
    () =>
      withConfiguredModel(null, () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('list the files')
          yield* kernel.invoke(agentRun, { threadId, agent: 'codex', model: 'codex/gpt-5-codex', reasoningEffort: 'high', wait: true })
          yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'again' }] })
          // A fresh session has no model of its own to repeat, so neither the turn nor the CLI names one.
          yield* kernel.invoke(agentRun, { threadId, agent: 'codex', reasoningEffort: 'low', freshSession: true, wait: true })

          const high = { model: 'gpt-5-codex', provider: 'codex', effort: 'high' }
          const low = { ...high, effort: 'low' }
          const report = yield* kernel.invoke(threadsModel, { thread: threadId })
          assert.deepStrictEqual(
            report.changes.map(change => [change.reason, change.from, change.to]),
            [
              ['initial', null, high],
              ['effort', high, low],
            ],
          )
          assert.deepStrictEqual(report.current, low)
          // The stamps agree with the change: a page that starts after it reads the model from them alone.
          assert.deepStrictEqual(modelsOf(yield* messagesOf(threadId), 'codex'), [high, high, low, low])
        }),
      ),
    spawns(2),
  )

  live(
    'a thread its pinned account hands over keeps the recorded model when the CLI names none',
    () =>
      Effect.flatMap(Ref.make(false), reached =>
        withConfiguredModel(
          null,
          () =>
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const threadId = yield* threadWith('list the files')
              yield* kernel.invoke(agentRun, { threadId, agent: 'codex', model: 'codex/gpt-5-codex', reasoningEffort: 'high', wait: true })
              yield* Ref.set(reached, true)
              yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'again' }] })
              const moved = yield* kernel.invoke(agentRun, { threadId, agent: 'codex', reasoningEffort: 'high', freshSession: true, wait: true })
              assert.strictEqual(moved.state, 'completed')

              const high = { model: 'gpt-5-codex', provider: 'codex', effort: 'high' }
              const report = yield* kernel.invoke(threadsModel, { thread: threadId })
              assert.deepStrictEqual(
                report.changes.map(change => [change.reason, change.from, change.to, change.detail]),
                [
                  ['initial', null, high, null],
                  ['failover', high, high, 'own reached its limit. This thread continues on next.'],
                ],
              )
              assert.deepStrictEqual(report.current, high)
            }),
          [pinnedAccount(reached)],
        ),
      ),
    spawns(2),
  )
})
