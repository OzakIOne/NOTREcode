import { assert, describe, it } from '@effect/vitest'
import { type ConfigChange, configChanges, configGet, type EffectiveSetting } from '@notrecode/config/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type GenerationInfo, type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import type { TransportClient } from '@notrecode/transport/client'
import { Deferred, Effect, PubSub, Queue, Ref, type Schema, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { KernelClient } from '../src/web/kernel-client.ts'
import { followWebSettings } from '../src/web/web-settings.ts'

/**
 * The page's `web.*` followers (where Settings opens, the theme, the thread view's preferences, the region layout) share
 * one `config.get { plugin: 'web' }` and one `config.changes`, and re-read only for a `web.*` change
 * (plans/work/web-load-and-fetch.md L2). Before, each follower read its own keys and re-read on every setting written
 * anywhere: 6 reads and 3 streams at start.
 */

const setting = (key: string, value: Schema.Json): EffectiveSetting => ({
  key,
  plugin: key.slice(0, key.indexOf('.')),
  value,
  source: 'installation',
  default: value,
  hasDefault: true,
  modified: false,
  layers: [],
  apply: 'live',
  scopes: ['installation'],
  secret: false,
  description: key,
  note: null,
})

const generation = (id: number): GenerationInfo => ({
  id,
  identity: `g${String(id)}`,
  plugins: [],
  changes: { added: [], removed: [], changed: [] },
  diagnostics: [],
})

/** `config.get` and `config.changes` over a map the test writes, as the config plugin answers them. */
const configFixture = Effect.gen(function* () {
  const values = yield* Ref.make(
    new Map<string, Schema.Json>([
      ['web.settingsOpensIn', 'tab'],
      ['web.theme', { mode: 'system', name: 'default' }],
      ['web.toolCalls', 'folded'],
      ['web.busyEnter', 'queue'],
      ['web.fontSize', 14],
      ['server.port', 7340],
    ]),
  )
  const changes = yield* PubSub.unbounded<ConfigChange>()
  const subscribed = yield* Deferred.make<void>()

  const plugin = definePlugin({
    id: 'config-fixture',
    version: '1.0.0',
    operations: [configGet, configChanges],
    setup: Effect.succeed([
      contribute(configGet).impl({
        name: 'impl',
        run: input =>
          Effect.map(Ref.get(values), current => ({
            settings: Array.from(current)
              .filter(([key]) => (input.key === undefined || key === input.key) && (input.plugin === undefined || key.startsWith(`${input.plugin}.`)))
              .map(([key, value]) => setting(key, value)),
          })),
      }),
      contribute(configChanges).impl({
        name: 'impl',
        run: () =>
          Stream.unwrap(
            Effect.map(
              Effect.tap(PubSub.subscribe(changes), () => Deferred.succeed(subscribed, undefined)),
              Stream.fromSubscription,
            ),
          ),
      }),
    ]),
  })
  const rewrite = (key: string, value: Schema.Json) => Ref.update(values, current => new Map([...current, [key, value]]))
  const write = (key: string, value: Schema.Json) =>
    Effect.andThen(rewrite(key, value), PubSub.publish<ConfigChange>(changes, { key, scope: 'installation', value }))
  return { plugin, write, rewrite, subscribed }
})

/** The page's client over a real kernel, recording every call it makes. */
const counting = (kernel: KernelShape, calls: Ref.Ref<ReadonlyArray<string>>, generations: TransportClient['generations'] = Stream.empty): TransportClient => ({
  participant: { id: 'local', kind: 'human' },
  invoke: (operation, input) =>
    Effect.andThen(
      Ref.update(calls, all => [...all, operation.id]),
      kernel.invoke(operation, input),
    ),
  invokeById: (operation, input) => kernel.invokeEncoded(operation, input),
  stream: (operation, input) =>
    Stream.unwrap(
      Effect.as(
        Ref.update(calls, all => [...all, operation.id]),
        kernel.stream(operation, input),
      ),
    ),
  generations,
  status: Stream.empty,
  nextAttempt: Stream.empty,
  retryNow: Effect.void,
  protocol: Effect.succeed(2),
  backlog: Effect.succeed({ streams: 0, queued: 0 }),
})

const countOf = (calls: ReadonlyArray<string>, operation: string) => calls.filter(call => call === operation).length

describe("the page's web settings", () => {
  it.effect('followers share one read and one change stream, and a setting outside web.* reads nothing', () =>
    Effect.gen(function* () {
      const config = yield* configFixture
      const kernel = yield* makeKernel([config.plugin])
      const calls = yield* Ref.make<ReadonlyArray<string>>([])
      const client = counting(kernel, calls)
      const follow = (keys: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          const values = yield* Queue.unbounded<ReadonlyArray<Schema.Json | undefined>>()
          yield* Effect.forkScoped(
            Stream.runForEach(followWebSettings(keys), value => Queue.offer(values, value)).pipe(Effect.provideService(KernelClient, client)),
          )

          return values
        })

      const [placement, theme, preferences] = yield* Effect.all(
        [follow(['web.settingsOpensIn']), follow(['web.theme']), follow(['web.toolCalls', 'web.busyEnter', 'web.fontSize'])],
        { concurrency: 'unbounded' },
      )
      assert.deepStrictEqual(yield* Queue.take(placement), ['tab'])
      assert.deepStrictEqual(yield* Queue.take(theme), [{ mode: 'system', name: 'default' }])
      assert.deepStrictEqual(yield* Queue.take(preferences), ['folded', 'queue', 14])
      const regions = yield* follow(['web.regions'])
      assert.deepStrictEqual(yield* Queue.take(regions), [undefined], 'a late follower gets the last values')
      assert.strictEqual(countOf(yield* Ref.get(calls), 'config.get'), 1, 'one read for every follower')

      yield* Deferred.await(config.subscribed)
      yield* config.write('server.port', 8081)
      yield* Effect.repeat(TestClock.adjust('1 second'), { times: 20 })
      assert.strictEqual(countOf(yield* Ref.get(calls), 'config.get'), 1, 'server.port read nothing')
      yield* config.write('web.toolCalls', 'open')
      // The shared feed settles a burst of writes into one read: time passes until the write has reached it.
      const passing = Effect.forever(TestClock.adjust('1 second'))
      assert.deepStrictEqual(yield* Effect.raceFirst(Queue.take(preferences), passing), ['open', 'queue', 14])
      const after = yield* Ref.get(calls)
      assert.strictEqual(countOf(after, 'config.get'), 2, 'the web.* change read once for every follower')
      assert.strictEqual(countOf(after, 'config.changes'), 1, 'one change stream for every follower')
      assert.strictEqual(yield* Queue.size(placement), 0, 'a follower whose key did not change hears nothing')
      assert.strictEqual(yield* Queue.size(theme), 0)
    }),
  )

  // A preset, a pack or an edited file writes the configuration whole and reloads the plugins: no key is announced.
  it.effect('a plugin reload reads the settings again', () =>
    Effect.gen(function* () {
      const config = yield* configFixture
      const kernel = yield* makeKernel([config.plugin])
      const calls = yield* Ref.make<ReadonlyArray<string>>([])
      const reloads = yield* Queue.unbounded<GenerationInfo>()
      const client = counting(kernel, calls, Stream.fromQueue(reloads))
      yield* Queue.offer(reloads, generation(1))
      const values = yield* Queue.unbounded<ReadonlyArray<Schema.Json | undefined>>()
      yield* Effect.forkScoped(
        Stream.runForEach(followWebSettings(['web.toolCalls']), value => Queue.offer(values, value)).pipe(Effect.provideService(KernelClient, client)),
      )
      assert.deepStrictEqual(yield* Queue.take(values), ['folded'])
      yield* config.rewrite('web.toolCalls', 'open')
      yield* Queue.offer(reloads, generation(2))
      const passing = Effect.repeat(TestClock.adjust('1 second'), { times: 20 }).pipe(Effect.as('nothing was read again'))
      assert.deepStrictEqual(yield* Effect.raceFirst(Queue.take(values), passing), ['open'])
    }),
  )
})
