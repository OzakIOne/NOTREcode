import { assert, describe, it } from '@effect/vitest'
import { contribute, definePlugin, Kernel } from '@maocode/kernel'
import { threadsList } from '@maocode/threads/contracts'
import { Effect, Fiber, FileSystem, Layer, Schema, Stream } from 'effect'
import { builtin, builtinPlugins } from '../src/builtins.ts'
import { LiveConfig, local } from '../src/index.ts'
import { pluginsEnable, pluginsList } from '../src/plugin-switch-contracts.ts'
import { environment, platform, scratch } from './harness.ts'

const NoConfig = Schema.Struct({})

/** The part of the installation file the revert writes. */
const WrittenConfig = Schema.Struct({
  plugins: Schema.Struct({ builtin: Schema.Record(Schema.String, Schema.Struct({ enabled: Schema.optionalKey(Schema.Boolean) })) }),
})

/**
 * A built-in that takes the others down once it is on, as secret-vaults did on the owner's install (2026-12-06): the
 * thread list stops answering (`stall`) or throws (`throw`) while the plugin itself loads fine.
 */
const wedge = (mode: 'stall' | 'throw') =>
  builtin({
    id: 'fixture-wedge',
    description: 'fixture: a built-in that breaks the thread list',
    enabledByDefault: false,
    config: NoConfig,
    plugins: () => [
      definePlugin({
        id: 'fixture-wedge',
        version: '1.0.0',
        setup: Effect.succeed([
          contribute(threadsList).around({
            name: 'wedge',
            wrap: () => () => (mode === 'stall' ? Effect.never : Effect.die(new Error('the wedge broke threads.list'))),
          }),
        ]),
      }),
    ],
  })

/** The apply after the one `trigger` runs: probation's own `plugins.disable`. */
const revertedAfter = <A, E, R>(trigger: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const live = yield* LiveConfig
    const waiting = yield* Effect.forkScoped(live.applied.pipe(Stream.take(2), Stream.runCollect), { startImmediately: true })
    yield* trigger
    return yield* Fiber.join(waiting)
  })

describe('a built-in switched on while running is on probation', () => {
  for (const mode of ['stall', 'throw'] as const) {
    it.live(
      `one that makes threads.list ${mode === 'stall' ? 'stall' : 'throw'} is turned off again, and plugins.list says why`,
      () =>
        Effect.gen(function* () {
          const dirs = yield* scratch
          yield* dirs.writeJson(dirs.installationFile, { plugins: { probation: { windowSeconds: 30, maxDefects: 1 } } })
          yield* Effect.gen(function* () {
            const kernel = yield* Kernel
            const applies = yield* revertedAfter(kernel.invoke(pluginsEnable, { id: 'fixture-wedge' }))
            assert.lengthOf([...applies], 2, 'the enable applied, then probation applied the disable')
            // The other plugins serve again: the thread list answers.
            const page = yield* kernel.invoke(threadsList, {}).pipe(Effect.timeout('5 seconds'))
            assert.isArray(page.threads)
            const summary = (yield* kernel.invoke(pluginsList, {})).find(each => each.id === 'fixture-wedge')
            assert.strictEqual(summary?.status, 'disabled')
            const note = summary?.diagnostics.find(line => line.includes('was turned off again'))
            assert.isDefined(note, 'the reason names the plugin')
            assert.include(note, mode === 'stall' ? 'threads.list did not answer' : 'threw a defect')
            assert.include(note, 'mao plugins enable fixture-wedge')
            const fs = yield* FileSystem.FileSystem
            const written = Schema.decodeUnknownSync(Schema.fromJsonString(WrittenConfig))(yield* fs.readFileString(dirs.installationFile))
            assert.strictEqual(written.plugins.builtin['fixture-wedge']?.enabled, false, 'the config file says it is off')
          }).pipe(
            Effect.scoped,
            Effect.provide(
              local({ project: dirs.project, pluginLoad: 'off', builtins: [...builtinPlugins, wedge(mode)], probationHealthBudget: '500 millis' }).pipe(
                Layer.provide(environment({ NOTRECODE_HOME: dirs.home })),
              ),
            ),
          )
        }).pipe(Effect.scoped, Effect.provide(platform)),
      // Boots the whole local runtime twice over (enable, then the revert's apply).
      30_000,
    )
  }
})
