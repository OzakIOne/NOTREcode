import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { withInvocation } from '@notrecode/kernel/invocation'
import { leftoversPlugin } from '@notrecode/leftovers'
import { leftoversDeclare, leftoversList, leftoversPreview, leftoversRemove } from '@notrecode/leftovers/contracts'
import { mcpPlugin } from '@notrecode/mcp/plugin'
import { runsPlugin } from '@notrecode/runs'
import { layerEnvSecrets } from '@notrecode/runtime-contracts/secrets'
import { migrate } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { threadsArchive, threadsCreate } from '@notrecode/threads/contracts'
import { ConfigProvider, Effect, FileSystem, Layer, Path } from 'effect'
import type { Trigger } from '../src/contracts.ts'
import { triggersCreate, triggersGet, triggersPlugin } from '../src/index.ts'
import { makeStore, migrations } from '../src/store.ts'

/**
 * Thread cleanup, slice 2b: a trigger a thread declared is released through this plugin. Only an API trigger whose action
 * is exactly a wake of that thread is touched, and only disabled (reversible), never deleted; any other trigger the
 * thread named stays blocked, whatever the declaration says.
 */

/** A thread the threads plugin no longer has reads as gone, which is what makes its declarations releasable. */
const archived = 'thread-archived'

const trigger = (input: { readonly id: string; readonly action: Trigger['action']; readonly origin?: Trigger['origin'] }): Trigger => ({
  id: input.id,
  name: input.id,
  source: { type: 'timer', config: { every: '30m' } },
  where: [],
  action: input.action,
  dedupKey: null,
  rateLimit: { max: 60, perSeconds: 60 },
  onMissed: 'latest',
  once: false,
  enabled: true,
  origin: input.origin ?? 'api',
  file: input.origin === 'file' ? '/triggers/x.json' : null,
  createdBy: 'agent:claude',
  createdAt: 1_000,
  updatedAt: 1_000,
  summary: 'timer · every 30 minutes',
  fires: 0,
  lastFiredAt: null,
})

const agentOn = (thread: string) => withInvocation({ participant: { id: 'agent:claude', kind: 'agent' }, scope: { thread }, correlationId: 'release-test' })
const agentIn = agentOn(archived)
const person = withInvocation({ participant: { id: 'local', kind: 'human' }, scope: {}, correlationId: 'release-test' })

/** Threads, triggers and leftovers on the database in `dir`; `kinds` are the leftovers it lists. */
const boot = Effect.fn('boot')(function* (options: { readonly dir: string; readonly kinds: ReadonlyArray<string> }) {
  const path = yield* Path.Path
  const services = yield* Layer.build(
    Layer.mergeAll(
      SqlitePlatform.node({ filename: path.join(options.dir, 'notrecode.sqlite') }),
      NodeServices.layer,
      layerEnvSecrets().pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })))),
    ),
  )
  return yield* makeKernelWithBus([
    threadsPlugin,
    runsPlugin(),
    mcpPlugin({}),
    triggersPlugin({ reconcileInterval: '1 hour', restartDelay: '50 millis' }),
    leftoversPlugin({ home: path.join(options.dir, 'home'), kinds: options.kinds }),
  ]).pipe(Effect.provideContext(services))
})

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-triggers-release-' })
  const db = path.join(dir, 'notrecode.sqlite')
  const sqlite = yield* Layer.build(SqlitePlatform.node({ filename: db }))
  yield* Effect.gen(function* () {
    yield* migrate({ plugin: 'triggers', migrations })
    const store = yield* makeStore
    yield* store.put(trigger({ id: 'own-wake', action: { _tag: 'Wake', threadId: archived } }))
    yield* store.put(trigger({ id: 'other-wake', action: { _tag: 'Wake', threadId: 'thread-other' } }))
    yield* store.put(trigger({ id: 'file-wake', action: { _tag: 'Wake', threadId: archived }, origin: 'file' }))
    yield* store.put(
      trigger({
        id: 'steps-wake',
        action: {
          _tag: 'Steps',
          steps: [
            { _tag: 'Wake', threadId: archived },
            { _tag: 'Invoke', operation: 'x', input: {} },
          ],
        },
      }),
    )
  }).pipe(Effect.provide(sqlite))

  return { kernel: yield* boot({ dir, kinds: ['owned'] }) }
})

describe('thread cleanup: triggers release', () => {
  it.live('disables only an API wake of the thread itself, and keeps every other trigger it named', () =>
    Effect.gen(function* () {
      const { kernel } = yield* setup
      const keys = ['own-wake', 'other-wake', 'file-wake', 'steps-wake', 'already-gone']
      const rows = yield* Effect.forEach(keys, key =>
        kernel.invoke(leftoversDeclare, { kind: 'trigger', key, title: `trigger ${key}`, detail: 'a wake' }).pipe(agentIn),
      )
      const ids = rows.map(row => row.id)

      const listed = yield* kernel.invoke(leftoversList, { thread: archived, refresh: true })
      const byKey = new Map(listed.items.map(item => [item.id.slice('owned:trigger/'.length), item]))
      assert.include(byKey.get('own-wake')?.detail ?? '', 'disable')
      assert.isTrue(byKey.get('own-wake')?.removable)
      assert.isTrue(byKey.get('already-gone')?.removable)
      for (const kept of ['other-wake', 'file-wake', 'steps-wake']) assert.isFalse(byKey.get(kept)?.removable, kept)

      const receipt = yield* kernel.invoke(leftoversPreview, { action: 'remove', ids, thread: archived })
      const result = yield* kernel.invoke(leftoversRemove, { ids, confirm: true, expectedToken: receipt.token, thread: archived }).pipe(person)

      assert.deepStrictEqual(
        result.outcomes.map(outcome => outcome.removed),
        [true, false, false, false, true],
      )
      const own = yield* kernel.invoke(triggersGet, { id: 'own-wake' })
      assert.isFalse(own.enabled, 'disabled, and still there')
      for (const kept of ['other-wake', 'file-wake', 'steps-wake']) assert.isTrue((yield* kernel.invoke(triggersGet, { id: kept })).enabled, kept)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a wake nobody declared is listed for its own thread only, and one made for a thread already archived is turned off', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const kernel = yield* boot({ dir: yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-triggers-wakes-' }), kinds: ['owned', 'trigger'] })
      const rowsOf = (thread: string) =>
        Effect.map(kernel.invoke(leftoversList, { thread }), list => list.items.map(item => [item.id, item.plan?.verb, item.action] as const))
      const wakeFor = (id: string) =>
        kernel
          .invoke(triggersCreate, {
            name: `wake ${id}`,
            source: { type: 'timer', config: { every: '30m' } },
            action: { _tag: 'Wake', threadId: id, message: 'check the build' },
          })
          .pipe(
            agentOn(id),
            Effect.map(wake => ({ id, wake: wake.id, row: `trigger:${wake.id}` })),
          )
      const threadWithWake = Effect.flatMap(kernel.invoke(threadsCreate, { title: 'Clean-up' }).pipe(person), ({ id }) => wakeFor(id))
      const own = yield* threadWithWake
      const other = yield* threadWithWake
      assert.deepStrictEqual(yield* rowsOf(own.id), [[own.row, 'turn-off', `disable trigger wake ${own.id}`]])
      assert.strictEqual((yield* kernel.invoke(leftoversList, { thread: own.id })).items[0]?.title, 'Automation: check the build')

      const attempt = Effect.fn('wakes clean up')(function* (mine: { readonly wake: string; readonly row: string }) {
        const ids = [mine.row, other.row]
        const { token } = yield* kernel.invoke(leftoversPreview, { action: 'remove', ids, thread: own.id })
        const { outcomes } = yield* kernel.invoke(leftoversRemove, { ids, confirm: true, expectedToken: token, thread: own.id })
        const armed = yield* Effect.forEach([mine.wake, other.wake], id => Effect.map(kernel.invoke(triggersGet, { id }), found => found.enabled))

        return { removed: outcomes.map(outcome => outcome.removed), armed }
      }, person)
      assert.deepStrictEqual(yield* attempt(own), { removed: [false, false], armed: [true, true] }, 'an open thread keeps its wakes, even confirmed')

      yield* kernel.invoke(threadsArchive, { thread: own.id }).pipe(person)
      assert.isFalse((yield* kernel.invoke(triggersGet, { id: own.wake })).enabled, 'archiving turned it off')
      assert.deepStrictEqual(yield* rowsOf(own.id), [], 'so nothing is left to clean up')

      // Archiving reaches only the wakes there are: one made for the thread afterwards stays on until a clean-up.
      const late = yield* wakeFor(own.id)
      assert.deepStrictEqual(yield* rowsOf(own.id), [[late.row, 'turn-off', `disable trigger wake ${own.id}`]])
      assert.deepStrictEqual(yield* attempt(late), { removed: [true, false], armed: [false, true] })
      assert.deepStrictEqual((yield* kernel.invoke(leftoversList, {})).items, [], 'without a thread an armed wake is no leftover')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
