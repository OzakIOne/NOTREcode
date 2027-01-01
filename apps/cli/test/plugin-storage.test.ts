import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { withConfigBuiltin } from '@notrecode/config/builtin'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { pluginManagerBuiltin } from '@notrecode/plugin-manager/builtin'
import { local } from '@notrecode/runtime'
import { registerPluginApiModules } from '@notrecode/runtime/plugin-api-registry'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema } from 'effect'

registerPluginApiModules(() => import('@notrecode/runtime/plugin-api-modules').then(modules => modules.pluginApiModules))

const file = `import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { PluginStorage } from '@notrecode/storage'
import { Effect, Option, Schema } from 'effect'

const lookup = defineOperation({
  id: 'notes.lookup', kind: 'query', description: 'Read the first note and cache the result.',
  input: Schema.Struct({}), output: Schema.Json,
  error: Schema.Unknown,
})
export default definePlugin({
  id: 'notes', version: '1.0.0', operations: [lookup],
  setup: Effect.gen(function* () {
    const store = yield* PluginStorage
    const key = { owner: { scope: 'thread', id: 'mine' }, key: 'note' }
    return [contribute(lookup).impl({ name: 'lookup', run: () => Effect.gen(function* () {
      yield* store.set({ ...key, value: 'first' })
      yield* store.set({ ...key, key: 'account', value: { token: 'fixture-only', password: 'secret:NOTES' } })
      const account = Option.getOrThrow(yield* store.get({ ...key, key: 'account' }))
      return account.token === 'fixture-only' ? Option.getOrThrow(yield* store.get(key)) : null
    }) })]
  }),
})`

it.live(
  'binds folder storage at setup and checks the caller again on every use',
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'plugin-storage-' })
      const folder = path.join(home, 'plugins', 'notes')
      yield* fs.makeDirectory(folder, { recursive: true })
      yield* fs.writeFileString(path.join(folder, 'notes.plugin.ts'), file)
      yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify({ plugins: { installed: { notes: { enabled: true } } } }))
      yield* Effect.gen(function* () {
        const kernel = yield* Kernel
        const agent = withInvocation({ participant: { kind: 'agent', id: 'agent:helper' }, scope: { thread: 'mine', user: 'alice' }, correlationId: 'notes' })
        const call = (id: string, input: Schema.Json) => kernel.invokeEncoded(id, input).pipe(agent)
        assert.strictEqual(yield* call('notes.lookup', {}), 'first')
        const input = { plugin: 'notes', owner: { scope: 'thread', id: 'mine' }, prefix: 'no' }
        assert.deepStrictEqual(yield* call('plugins.storage', input), { entries: [{ key: 'note', value: 'first' }] })
        assert.deepStrictEqual(yield* call('plugins.storage', { ...input, prefix: 'account' }), {
          entries: [{ key: 'account', value: { token: 'secret:REDACTED_TOKEN', password: 'secret:NOTES' } }],
        })
        for (const request of [
          { ...input, owner: { scope: 'person', id: 'bob' } },
          { ...input, owner: { scope: 'installation' } },
          { ...input, owner: { scope: 'thread', id: 'other' } },
        ]) {
          const error = yield* Effect.flip(call('plugins.storage', request))
          assert.include(JSON.stringify(error), 'PluginKvFailure')
          assert.include(JSON.stringify(error), 'hint')
        }
        const restore = yield* Effect.flip(
          call('config.import', {
            document: {
              format: 'notrecode.config',
              version: 1,
              exportedAt: '2026-12-30T00:00:00.000Z',
              selection: { plugins: null, keys: null },
              settings: [],
              plugins: null,
              secrets: [],
              pluginData: [{ plugin: 'notes', owner: input.owner, key: 'note', value: 'changed' }],
            },
            apply: true,
            confirm: true,
          }),
        )
        assert.strictEqual(restore._tag, 'ApprovalRequired')
        assert.deepStrictEqual(yield* call('plugins.storage', input), { entries: [{ key: 'note', value: 'first' }] })
        const removal = yield* Effect.flip(call('plugins.remove', { id: 'notes', confirm: true, deleteData: true }))
        assert.strictEqual(removal._tag, 'ApprovalRequired')
      }).pipe(
        Effect.provide(
          local({
            project: null,
            pluginLoad: 'once',
            builtins: () => withConfigBuiltin([pluginManagerBuiltin], { enabledByDefault: true }),
            eventsBackend: 'in-process',
          }).pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: home, NOTRECODE_HOME: home } })))),
        ),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  // Starts a scratch installation and loads a real module.
  60000,
)
