import { assert, describe, it } from '@effect/vitest'
import { Kernel, definePlugin } from '@maocode/kernel'
import { Effect, Layer } from 'effect'
import { local, type ProfileOptions } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

/** Counts its setups: each generation that includes it runs its setup once. */
const countingPlugin = (setups: { count: number }) =>
  definePlugin({
    id: 'fixture-counting',
    version: '1.0.0',
    setup: Effect.sync(() => {
      setups.count += 1
      return []
    }),
  })

const boot = (options: { readonly home: string; readonly profile: ProfileOptions }) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    return yield* kernel.generation
  }).pipe(Effect.provide(local(options.profile).pipe(Layer.provide(environment({ NOTRECODE_HOME: options.home })))))

describe('runtime boot', () => {
  it.live(
    'with plugin loading on and no plugin file, a boot sets each built-in up once, not once more when the plugin host loads',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const setups = { count: 0 }
        const generation = yield* boot({
          home: dirs.home,
          profile: { project: dirs.project, pluginLoad: 'once', plugins: [countingPlugin(setups)] },
        })
        assert.strictEqual(setups.count, 1, 'the base plugins set up once, not once more when the plugin host loads')
        const ids = generation.plugins.map(plugin => plugin.id)
        assert.include(ids, 'plugin-host', 'the served generation holds the host, so plugins.revert stays reachable')
        assert.include(ids, 'fixture-counting')
        assert.include(ids, 'threads', 'the built-ins are served')
      }).pipe(Effect.provide(platform)),
    // Boots the local runtime (SQLite, every built-in, the plugin host): ~0.5 s idle, over 2 s at load 30.
    15_000,
  )

  it.live(
    'with plugin loading off, the one generation is the base itself',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const setups = { count: 0 }
        const generation = yield* boot({
          home: dirs.home,
          profile: { project: dirs.project, pluginLoad: 'off', plugins: [countingPlugin(setups)] },
        })
        assert.strictEqual(setups.count, 1)
        const ids = generation.plugins.map(plugin => plugin.id)
        assert.notInclude(ids, 'plugin-host')
        assert.include(ids, 'fixture-counting')
      }).pipe(Effect.provide(platform)),
    // Boots the local runtime (SQLite, every built-in): ~0.4 s idle, over 2 s at load 30.
    15_000,
  )
})
