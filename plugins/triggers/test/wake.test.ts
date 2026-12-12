import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentLoopPlugin } from '@maocode/agent-loop'
import { CurrentInvocation, Kernel } from '@maocode/kernel'
import { modelsPlugin, scriptedModels } from '@maocode/models'
import type { ModelRequest } from '@maocode/models/contracts'
import { builtin, builtinPlugins, local } from '@maocode/runtime'
import { type Message, messagesList, messagesWatch, threadsCreate } from '@maocode/threads/contracts'
import { human } from '@maocode/kernel-test/invocation'
import { ConfigProvider, Effect, FileSystem, Layer, Option, Queue, Schema, type Scope, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { expandWake, type Fire, triggersFire, triggersList, triggersPlugin, triggersRun, wakeMe } from '../src/index.ts'

const NoConfig = Schema.Struct({})

/** The agent answers what woke it, so the test can read the wake in its reply. */
const echo = (request: ModelRequest) => {
  const last = request.messages.findLast(message => message.role === 'user')
  return { text: [`awake: ${last?.role === 'user' ? last.content : ''}`] }
}

const session = <A, E>(home: string, use: Effect.Effect<A, E, Kernel | Scope.Scope>) => {
  const extra = [
    builtin({
      id: 'models',
      description: 'Scripted models.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [modelsPlugin(), scriptedModels({ turns: Array.from({ length: 10 }, () => echo) })],
    }),
    builtin({
      id: 'agent-loop',
      description: 'Native agent loop.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [agentLoopPlugin({ defaultModel: 'scripted/default', agents: [{ id: 'default', tools: [] }] })],
    }),
  ]
  const runtime = local({
    project: null,
    pluginLoad: 'off',
    builtins: [...builtinPlugins.filter(entry => entry.id !== 'triggers' && entry.id !== 'delegation'), ...extra],
    plugins: [triggersPlugin({ reconcileInterval: '1 minute' })],
  })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } })))
  return use.pipe(Effect.scoped, Effect.provide(runtime.pipe(Layer.provide(environment))), Effect.provideService(CurrentInvocation, alice))
}

const alice = human('alice', { correlationId: 'test' })
const textOf = (message: Message) => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join('\n')

describe('wake', () => {
  it.effect(
    'wake.me on a timer survives a restart: the next process wakes the agent when the deadline passes',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-wake-' })
        const created = yield* session(
          home,
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* kernel.invoke(threadsCreate, { title: 'remind me' })
            const woken = yield* kernel.invoke(wakeMe, { threadId: thread.id, on: 'timer', target: '30m', message: 'Time to check the deploy.' })
            return { thread, woken }
          }),
        )
        assert.strictEqual(created.woken.summary, `wake ${created.thread.id} on timer 30m: after 30 minutes (once) → wakes ${created.thread.id}`)

        // A new process: the supervisor reads the trigger back and sleeps until createdAt + 30 minutes.
        const reply = yield* session(
          home,
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const fires = yield* Queue.unbounded<Fire>()
            yield* Effect.forkScoped(Stream.runForEach(kernel.stream(triggersRun, {}), fire => Queue.offer(fires, fire)))
            yield* TestClock.adjust('29 minutes')
            assert.isTrue(Option.isNone(yield* Queue.poll(fires)), 'nothing fires before the deadline')
            yield* TestClock.adjust('1 minute')
            const fire = yield* Queue.take(fires)
            assert.deepStrictEqual([fire.outcome, fire.reason], ['fired', 'timer: 30 minutes elapsed'])
            const [trigger] = yield* kernel.invoke(triggersList, {})
            assert.deepStrictEqual([trigger?.enabled, trigger?.fires], [false, 1], 'a one-shot timer disables itself after firing')
            return yield* kernel.stream(messagesWatch, { thread: created.thread.id }).pipe(
              Stream.flatMap(event => Stream.fromIterable(event._tag === 'Snapshot' ? event.messages : [event.message])),
              Stream.filter(message => message.author.kind === 'agent' && textOf(message).startsWith('awake')),
              Stream.runHead,
              Effect.map(Option.getOrThrow),
            )
          }),
        )
        assert.strictEqual(textOf(reply), 'awake: Time to check the deploy.')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots the local runtime twice on one SQLite home.
    10_000,
  )

  it.effect('a wake whose turn cannot start posts nothing to the thread and records why in the fire', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-wake-' })
      yield* session(
        home,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'wake an absent agent' })
          const woken = yield* kernel.invoke(wakeMe, { threadId: thread.id, on: 'timer', target: '30m', agent: 'ghost', message: 'Check the deploy.' })
          const fire = yield* kernel.invoke(triggersFire, { id: woken.trigger.id })
          assert.strictEqual(fire.outcome, 'failed')
          assert.include(fire.reason, 'the Wake action failed')
          const page = yield* kernel.invoke(messagesList, { thread: thread.id })
          assert.deepStrictEqual(page.messages.map(textOf), [], 'no turn started, so the wake left no message behind')
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it('expands every `wake … on …` form into one trigger spec', () => {
    const spec = (input: Parameters<typeof expandWake>[0]) => {
      const expanded = expandWake(input, 't1')
      return expanded._tag === 'Spec' ? { source: expanded.spec.source, once: expanded.spec.once } : { invalid: expanded.message }
    }
    assert.deepStrictEqual(spec({ on: 'timer', target: '30m' }), { source: { type: 'timer', config: { after: '30m' } }, once: true })
    assert.deepStrictEqual(spec({ on: 'timer', every: '1h' }), { source: { type: 'timer', config: { every: '1h' } }, once: undefined })
    assert.deepStrictEqual(spec({ on: 'pr', target: 'astahmer/maocode#12', event: 'merged' }), {
      source: { type: 'github.pr', config: { repo: 'astahmer/maocode', number: 12, every: '1m', events: ['merged'] } },
      once: true,
    })
    assert.deepStrictEqual(spec({ on: 'script', target: './check.sh' }), { source: { type: 'script', config: { command: './check.sh' } }, once: undefined })
    assert.deepStrictEqual(spec({ on: 'run', target: 'r1,r2' }), {
      source: { type: 'run', config: { runIds: ['r1', 'r2'], states: ['completed', 'failed', 'cancelled'] } },
      once: true,
    })
    assert.deepStrictEqual(spec({ on: 'thread', target: 't1' }), {
      source: { type: 'thread', config: { threadId: 't1', authors: ['human'] } },
      once: undefined,
    })
    assert.deepStrictEqual(spec({ on: 'process', target: 'web', match: 'ready' }), {
      source: { type: 'process', config: { name: 'web', on: 'output', match: 'ready' } },
      once: false,
    })
    assert.deepStrictEqual(spec({ on: 'event', target: 'mcp:github', event: 'notifications/resources/updated' }), {
      source: { type: 'event', config: { sources: ['mcp:github'], types: ['notifications/resources/updated'] } },
      once: undefined,
    })
    assert.deepStrictEqual(spec({ on: 'pr', target: 'maocode#12' }), { invalid: 'cannot read "maocode#12" as owner/repo#number' })
    assert.deepStrictEqual(spec({ on: 'webhook', target: 'github' }), { invalid: 'wake on webhook needs a secret reference' })
    assert.deepStrictEqual(spec({ on: 'timer', target: 'soon' }), { invalid: 'cannot read "soon" as a delay or an instant' })
  })
})
