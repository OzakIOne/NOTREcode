import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import type { ConfigStoreShape, ConfigTarget, JsonObject } from '@notrecode/runtime-contracts/services'
import { Effect, Exit, Layer, Logger, Option } from 'effect'
import { ConfigLayers, ConfigStores, local, loadConfig, loadInstallation } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

const installation = { scope: 'installation' } as const
const profile = (name: string) => ({ scope: 'profile', name, project: null }) as const
const project = '/work/billing'

/** A retired plugin with saved settings, beside a plugin that still exists: only the first one may go. */
const savedWith = (retired: string): JsonObject => ({
  plugins: { builtin: { [retired]: { enabled: true, config: { level: 'high' } }, web: { config: { busyEnter: 'steer' } } } },
})

/** The same document without the retired plugin: what a start leaves behind. */
const savedWithout = (): JsonObject => ({ plugins: { builtin: { web: { config: { busyEnter: 'steer' } } } } })

/** A store that records every write, so a test can say what a start wrote. */
const recording = (store: ConfigStoreShape, writes: Array<ConfigTarget>): ConfigStoreShape => ({
  ...store,
  write: (target, document) =>
    Effect.andThen(
      Effect.sync(() => writes.push(target)),
      store.write(target, document),
    ),
})

/** The retired plugins: the list in `packages/runtime/src/config.ts` names each one with the line its start logs. */
const retired = [
  { id: 'dsh-compat', line: 'dsh-compat removed: the DSH plugin loader no longer exists, so its saved settings were taken out' },
  { id: 'cache', line: 'cache removed: the result cache plugin no longer exists, so its saved settings were taken out' },
] as const

for (const { id } of retired) {
  describe(`a saved ${id} plugin setting`, () => {
    it.effect('in config.json: removed with its whole entry, the other plugin stays, a second start writes nothing', () =>
      Effect.gen(function* () {
        const base = yield* ConfigStores.memory([[installation, savedWith(id)]])
        const writes: Array<ConfigTarget> = []
        const store = recording(base, writes)
        const first = yield* loadInstallation({ home: '/nowhere', store })
        assert.deepStrictEqual(first.raw, savedWithout())
        assert.deepStrictEqual(writes, [installation])
        assert.deepStrictEqual(Option.getOrUndefined(yield* base.read(installation)), savedWithout())
        const second = yield* loadInstallation({ home: '/nowhere', store })
        assert.deepStrictEqual(second.raw, savedWithout())
        assert.deepStrictEqual(writes, [installation])
      }).pipe(Effect.provide(NodeServices.layer)),
    )

    it.effect('in a home profile the start uses: removed from the file, the other plugin stays, a second start writes nothing', () =>
      Effect.gen(function* () {
        const base = yield* ConfigStores.memory([
          [installation, {}],
          [profile('work'), { format: 'notrecode.profile', version: 1, name: 'work', config: savedWith(id) }],
        ])
        const writes: Array<ConfigTarget> = []
        yield* loadConfig({ project: null, profile: 'work', store: recording(base, writes), homeSettings: new Map() })
        assert.deepStrictEqual(Option.getOrUndefined(yield* base.read(profile('work'))), {
          format: 'notrecode.profile',
          version: 1,
          name: 'work',
          config: savedWithout(),
        })
        assert.deepStrictEqual(writes, [profile('work')])
        yield* loadConfig({ project: null, profile: 'work', store: recording(base, writes), homeSettings: new Map() })
        assert.deepStrictEqual(writes, [profile('work')])
      }).pipe(Effect.provide(NodeServices.layer)),
    )

    it.effect('in a project file: cleaned in memory only, the project file is not written', () =>
      Effect.gen(function* () {
        const base = yield* ConfigStores.memory([
          [installation, {}],
          [{ scope: 'project', project }, savedWith(id)],
        ])
        const writes: Array<ConfigTarget> = []
        const layers = yield* ConfigLayers.load({ project, store: recording(base, writes), homeSettings: new Map() })
        assert.deepStrictEqual(layers.project?.raw, savedWithout())
        assert.deepStrictEqual(writes, [])
        assert.deepStrictEqual(Option.getOrUndefined(yield* base.read({ scope: 'project', project })), savedWith(id))
      }).pipe(Effect.provide(NodeServices.layer)),
    )
  })
}

/** Boots the local runtime on `dirs`, and returns every warning the start logged, as text. */
const bootWarnings = (dirs: { readonly home: string; readonly project: string }) =>
  Effect.gen(function* () {
    const warnings: Array<string> = []
    const logger = Logger.make(options => {
      if (options.logLevel === 'Warn') warnings.push(String(options.message))
    })
    const boot = yield* Effect.exit(
      Layer.build(local({ project: dirs.project, pluginLoad: 'off' }).pipe(Layer.provide(environment({ NOTRECODE_HOME: dirs.home })))),
    ).pipe(Effect.scoped, Effect.provideService(Logger.CurrentLoggers, new Set([logger])))

    return { started: Exit.isSuccess(boot), warnings }
  })

describe('a real boot with a retired plugin id in config.json', () => {
  for (const { id, line } of retired)
    it.effect(
      `starts and logs exactly the ${id} line, with no unknown plugin warning for it`,
      () =>
        Effect.gen(function* () {
          const dirs = yield* scratch
          yield* dirs.writeJson(dirs.installationFile, savedWith(id))
          const { started, warnings } = yield* bootWarnings(dirs)
          assert.isTrue(started, 'the start goes on')
          const mentioning = warnings.filter(message => message.includes(id))
          assert.deepStrictEqual(mentioning, [line], `only the retired line names ${id}: ${warnings.join(' | ')}`)
          assert.isFalse(
            warnings.some(message => message.toLowerCase().includes('unknown plugin')),
            `no unknown plugin warning: ${warnings.join(' | ')}`,
          )
        }).pipe(Effect.scoped, Effect.provide(platform)),
      // A full local boot takes 10 to 20 s on a loaded fleet host: the default 10 s timeout failed it, not the start.
      60_000,
    )
})
