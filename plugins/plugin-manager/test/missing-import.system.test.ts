import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { local } from '@notrecode/runtime'
import { ConfigProvider, Effect, FileSystem, Layer, Path } from 'effect'
import { pluginsInstall } from '../src/contracts.ts'
import { allowUnenforcedNetwork, managerBuiltins, scratch } from './harness.ts'

/** An installed plugin whose entry imports `specifier`, which is missing. */
const writeLost = (directory: string, specifier: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.join(directory, 'src'), { recursive: true })
    yield* fs.writeFileString(
      path.join(directory, 'notrecode.plugin.json'),
      JSON.stringify({ id: 'lost', version: '1.0.0', entry: 'src/lost.ts', capabilities: { operations: [], permissions: [] } }),
    )
    yield* fs.writeFileString(
      path.join(directory, 'src', 'lost.ts'),
      `import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect } from 'effect'
import * as missing from '${specifier}'

export default definePlugin({ id: 'lost', version: '1.0.0', setup: Effect.sync(() => (missing === undefined ? [] : [])) })
`,
    )
  })

const session = <A, E>(home: string, use: Effect.Effect<A, E, Kernel | FileSystem.FileSystem | Path.Path>) =>
  use.pipe(
    Effect.provide(
      local({ project: null, pluginLoad: 'once', builtins: () => managerBuiltins }).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } })))),
      ),
    ),
  )

// Boots a runtime (SQLite, built-ins, the plugin host) and starts an isolated Node child: seconds, not milliseconds.
const boots = 30_000

describe('an installed plugin that imports what is missing', () => {
  for (const [what, specifier, told, code] of [
    [
      'a part of a lent package that is not lent',
      '@notrecode/web-plugin/not-lent',
      'imports @notrecode/web-plugin/not-lent, which the host does not provide',
      'ERR_PACKAGE_PATH_NOT_EXPORTED',
    ],
    ['a package nobody lends', 'left-pad-nowhere', 'imports left-pad-nowhere, which the host does not provide', 'ERR_MODULE_NOT_FOUND'],
    // Its own missing file never reaches the loader: the source check refuses the install first and names it
    // (plans/work/plugin-source.md, step 5; `admission.test.ts` holds the check's own cases).
    ['a file of its own that is not there', './typo.ts', 'src/typo.ts is imported by src/lost.ts and missing from the plugin', 'was refused'],
  ] as const) {
    it.live(
      `is refused with what it imports named: ${what}`,
      () =>
        Effect.gen(function* () {
          const dirs = yield* scratch
          yield* allowUnenforcedNetwork(dirs.home)
          const path = yield* Path.Path
          const source = path.join(dirs.sources, 'lost')
          yield* writeLost(source, specifier)
          yield* session(
            dirs.home,
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const refused = yield* Effect.flip(kernel.invoke(pluginsInstall, { source }))
              const said = `${refused.message} ${'hint' in refused ? String(refused.hint) : ''}`
              assert.include(said, told, `names the module: ${said}`)
              assert.include(said, code, `says why it is missing: ${said}`)
            }),
          )
        }).pipe(Effect.provide(NodeServices.layer)),
      boots,
    )
  }
})
