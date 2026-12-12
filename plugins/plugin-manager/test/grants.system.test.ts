import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@maocode/kernel'
import { local } from '@maocode/runtime'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { Lockfile, pluginsEnable, pluginsInstall, pluginsPermissions, pluginsUpdate } from '../src/contracts.ts'
import { allowUnenforcedNetwork, managerBuiltins, scratch } from './harness.ts'

/** An installed plugin that reads `secret:TOKEN` (and, from version 2, `secret:OTHER`) and returns what it got. */
const writeVault = (options: { readonly directory: string; readonly version: string; readonly secrets: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.join(options.directory, 'src'), { recursive: true })
    yield* fs.writeFileString(
      path.join(options.directory, 'maocode.plugin.json'),
      JSON.stringify({
        id: 'vault',
        version: options.version,
        entry: 'src/vault.ts',
        capabilities: { operations: ['vault.read'], permissions: ['secrets', 'fs'], access: { secrets: options.secrets, fs: { write: ['$data'] } } },
      }),
    )
    yield* fs.writeFileString(
      path.join(options.directory, 'src', 'vault.ts'),
      `import { contribute, defineOperation, definePlugin } from '@maocode/kernel'
import { Secrets } from '@maocode/runtime'
import { Effect, Redacted, Schema } from 'effect'

const read = defineOperation({ id: 'vault.read', kind: 'query', input: Schema.Struct({ alias: Schema.String }), output: Schema.String })

export default definePlugin({
  id: 'vault',
  version: '${options.version}',
  operations: [read],
  setup: Effect.gen(function* () {
    const secrets = yield* Secrets
    return [
      contribute(read).impl({
        name: 'secrets',
        run: input => secrets.resolve('secret:' + input.alias).pipe(Effect.map(Redacted.value), Effect.catch(error => Effect.succeed('denied: ' + error._tag))),
      }),
    ]
  }),
})
`,
    )
  })

const session = <A, E>(home: string, use: Effect.Effect<A, E, Kernel | FileSystem.FileSystem | Path.Path>) =>
  use.pipe(
    Effect.provide(
      local({ project: null, pluginLoad: 'once', builtins: managerBuiltins }).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            NodeServices.layer,
            ConfigProvider.layer(
              ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home, NOTRECODE_SECRET_TOKEN: 'token-value', NOTRECODE_SECRET_OTHER: 'other-value' } }),
            ),
          ),
        ),
      ),
    ),
  )

const readVault = (alias: string) => Effect.flatMap(Effect.service(Kernel), kernel => kernel.invokeEncoded('vault.read', { alias }))

// Boots a runtime (SQLite, built-ins, the plugin host) and starts an isolated Node child per generation: seconds, not milliseconds.
const boots = 30_000

describe('plugin grants', () => {
  it.live(
    'install needs every requested permission; the plugin then runs isolated with exactly its grant; an update asking for more is refused until granted; trusted runs it in-process',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* allowUnenforcedNetwork(dirs.home)
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const source = path.join(dirs.sources, 'vault')
        const lockOf = Effect.map(fs.readFileString(path.join(dirs.home, 'plugins.lock.json')), text =>
          Schema.decodeUnknownSync(Schema.fromJsonString(Lockfile))(text),
        )
        const shim = path.join(dirs.home, 'plugins', 'vault', 'vault.plugin.ts')
        yield* writeVault({ directory: source, version: '1.0.0', secrets: ['TOKEN'] })
        yield* session(
          dirs.home,
          Effect.gen(function* () {
            const kernel = yield* Kernel

            const refused = yield* Effect.flip(kernel.invoke(pluginsInstall, { source }))
            assert.strictEqual(refused._tag, 'PluginPermissionsMissing')
            if (refused._tag !== 'PluginPermissionsMissing') return
            assert.deepStrictEqual(refused.missing, ['fs.write:$data', 'secret:TOKEN'])
            assert.include(refused.hint, "--grant 'secret:TOKEN'")
            assert.isFalse(yield* fs.exists(shim), 'nothing is installed without the grant')

            const installed = yield* kernel.invoke(pluginsInstall, { source, grant: ['secret:TOKEN', 'fs.write:$data'] })
            assert.deepStrictEqual(installed.lock.grant, ['fs.write:$data', 'secret:TOKEN'])
            assert.strictEqual(yield* readVault('TOKEN'), 'token-value', 'a granted alias resolves host-side')
            assert.strictEqual(yield* readVault('OTHER'), 'denied: OperationDenied', 'an alias outside the grant does not')
            const text = yield* fs.readFileString(shim)
            assert.include(text, 'export const isolated')
            assert.include(text, path.join(dirs.home, 'plugins', 'vault', 'data'), '$data resolves to the plugin data directory')
            assert.isTrue(yield* fs.exists(path.join(dirs.home, 'plugins', 'vault', 'data')))
            assert.deepInclude((yield* kernel.invoke(pluginsPermissions, { id: 'vault' }))[0], {
              tier: 'isolated',
              requested: ['fs.write:$data', 'secret:TOKEN'],
              granted: ['fs.write:$data', 'secret:TOKEN'],
              missing: [],
            })
            assert.deepInclude((yield* kernel.invoke(pluginsPermissions, { id: 'threads' }))[0], { kind: 'builtin', tier: 'in-process' })

            yield* writeVault({ directory: source, version: '2.0.0', secrets: ['TOKEN', 'OTHER'] })
            const reask = yield* Effect.flip(kernel.invoke(pluginsUpdate, { id: 'vault' }))
            assert.strictEqual(reask._tag, 'PluginPermissionsMissing')
            if (reask._tag !== 'PluginPermissionsMissing') return
            assert.deepStrictEqual(reask.missing, ['secret:OTHER'])
            assert.strictEqual((yield* lockOf).plugins['vault']?.version, '1.0.0', 'the update did not land')
            assert.strictEqual(yield* readVault('OTHER'), 'denied: OperationDenied')

            const updated = yield* kernel.invoke(pluginsUpdate, { id: 'vault', grant: ['secret:OTHER'] })
            assert.isTrue(updated[0]?.changed)
            assert.deepStrictEqual((yield* lockOf).plugins['vault']?.grant, ['fs.write:$data', 'secret:OTHER', 'secret:TOKEN'])
            assert.strictEqual(yield* readVault('OTHER'), 'other-value')

            yield* kernel.invoke(pluginsEnable, { id: 'vault', grant: ['trusted'] })
            assert.include(yield* fs.readFileString(shim), "import * as entry from './content/")
            assert.deepInclude((yield* kernel.invoke(pluginsPermissions, { id: 'vault' }))[0], { tier: 'in-process' })
            assert.strictEqual(yield* readVault('OTHER'), 'other-value')
          }),
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )
})
