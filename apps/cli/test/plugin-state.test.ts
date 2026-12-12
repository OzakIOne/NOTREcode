import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { builtinPlugins, isBuiltinEnabled } from '@maocode/runtime'
import { ConfigProvider, Effect, FileSystem, Path, type Schema } from 'effect'
import { builtinPlacements } from '../src/exposed/builtin-operations.gen.ts'
import { pluginState } from '../src/exposed/plugin-state.ts'

/**
 * The pre-boot guard answers "is this word a built-in that is off?" from the generated placements, not from the runtime's
 * catalogue (`apps/cli/test/thin-import-graph.test.ts` holds the import side). These tests hold the answers: the same as
 * the catalogue's `isBuiltinEnabled` for an entry with nothing recorded, and for a conditional one with a config.
 */

const inScratch = <A, E>(config: Schema.Json | undefined, test: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = yield* fs.makeTempDirectoryScoped({ prefix: 'mao-plugin-state-home-' })
    const project = yield* fs.makeTempDirectoryScoped({ prefix: 'mao-plugin-state-project-' })
    if (config !== undefined) yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify(config))
    return yield* test.pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home, NOTRECODE_PROJECT: project } }))))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('the pre-boot plugin state', () => {
  it('the generated placements are the runtime catalogue’s, entry for entry', () => {
    assert.deepStrictEqual(
      builtinPlacements,
      builtinPlugins.map(entry => ({
        id: entry.id,
        enabled: isBuiltinEnabled(entry, { plugins: { builtin: {} } }),
        conditional: entry.enabledWhen !== undefined,
        operations: entry.manifest?.capabilities?.operations ?? [],
      })),
    )
  })

  it.effect('a built-in off by default is builtin-off, one on by default is absent, with nothing recorded', () =>
    inScratch(
      undefined,
      Effect.gen(function* () {
        assert.strictEqual(yield* pluginState('tracing'), 'builtin-off')
        assert.strictEqual(yield* pluginState('threads'), 'absent')
        assert.strictEqual(yield* pluginState('no-such-plugin'), 'absent')
      }),
    ),
  )

  it.effect('a conditional built-in follows the config this installation records for it', () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* inScratch({ plugins: { builtin: { backlog: { config: {} } } } }, pluginState('backlog')), 'builtin-off')
      assert.strictEqual(yield* inScratch({ plugins: { builtin: { backlog: { config: { sources: [] } } } } }, pluginState('backlog')), 'absent')
      assert.strictEqual(yield* inScratch({ plugins: { builtin: { tracing: { enabled: true } } } }, pluginState('tracing')), 'enabled')
    }),
  )
})
