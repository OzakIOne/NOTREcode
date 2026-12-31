import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, FileSystem, Path } from 'effect'
import { pluginsAnatomy, pluginsDisable, pluginsEnable, pluginsInstall } from '../src/contracts.ts'
import { scratch, session, writeFixture } from './harness.ts'

// Each test boots a runtime: seconds, not milliseconds.
const boots = 30_000

/**
 * `requires.plugins` on the built-ins: `relay` requires `pairing`. A built-in that is on turns on what it requires, one
 * that is switched off by hand stays off and its requirer reports `failed` with the command that fixes it, enabling a
 * plugin turns on its requirements and names them, and disabling a plugin others require is previewed and refused.
 */
describe('a requirement of a built-in', () => {
  /** A home whose config switches the built-ins in `builtin` on or off, the plugin-manager catalog left off (no network). */
  const configured = (builtin: Record<string, { readonly enabled?: boolean }>) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dirs = yield* scratch
      yield* fs.makeDirectory(dirs.home, { recursive: true })
      yield* fs.writeFileString(
        path.join(dirs.home, 'config.json'),
        JSON.stringify({
          plugins: { builtin: { 'plugin-manager': { config: { catalog: { enabled: false } } }, ...builtin } },
        }),
      )

      return dirs
    })

  it.live(
    'relay on and pairing unset: pairing is on, because relay requires it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* configured({ relay: { enabled: true } })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            assert.strictEqual((yield* kernel.invoke(pluginsAnatomy, { id: 'pairing' })).status, 'enabled')
            assert.strictEqual((yield* kernel.invoke(pluginsAnatomy, { id: 'relay' })).status, 'enabled')
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'enabling a plugin turns on what it requires and says which it turned on',
    () =>
      Effect.gen(function* () {
        const dirs = yield* configured({})
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            assert.strictEqual((yield* kernel.invoke(pluginsAnatomy, { id: 'pairing' })).status, 'disabled')
            const result = yield* kernel.invoke(pluginsEnable, { id: 'relay' })
            assert.deepStrictEqual(result.turnedOn, ['pairing'])
            assert.strictEqual((yield* kernel.invoke(pluginsAnatomy, { id: 'pairing' })).status, 'enabled')
            assert.strictEqual((yield* kernel.invoke(pluginsAnatomy, { id: 'relay' })).status, 'enabled')
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'a requirement the person switched off by hand is not turned on: enabling the requirer names it with the command to run',
    () =>
      Effect.gen(function* () {
        const dirs = yield* configured({ pairing: { enabled: false } })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const refused = yield* Effect.flip(kernel.invoke(pluginsEnable, { id: 'relay' }))
            assert.strictEqual(refused._tag, 'PluginRequirementsMissing')
            if (refused._tag !== 'PluginRequirementsMissing') return
            assert.deepStrictEqual(refused.missing, [{ kind: 'plugin', id: 'pairing', fix: 'enable it: notre plugins enable pairing' }])
            assert.strictEqual((yield* kernel.invoke(pluginsAnatomy, { id: 'pairing' })).status, 'disabled')
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'a requirer whose requirement is switched off by hand reads failed, not disabled',
    () =>
      Effect.gen(function* () {
        const dirs = yield* configured({ relay: { enabled: true }, pairing: { enabled: false } })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            assert.strictEqual((yield* kernel.invoke(pluginsAnatomy, { id: 'relay' })).status, 'failed')
            assert.strictEqual((yield* kernel.invoke(pluginsAnatomy, { id: 'pairing' })).status, 'disabled')
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'disabling a plugin others require is previewed and changes nothing; withDependents turns them off together',
    () =>
      Effect.gen(function* () {
        const dirs = yield* configured({ relay: { enabled: true } })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const refused = yield* Effect.flip(kernel.invoke(pluginsDisable, { id: 'pairing' }))
            assert.strictEqual(refused._tag, 'PluginRequirementsMissing')
            if (refused._tag !== 'PluginRequirementsMissing') return
            assert.deepStrictEqual(
              refused.missing.map(each => each.id),
              ['relay'],
            )
            assert.strictEqual((yield* kernel.invoke(pluginsAnatomy, { id: 'pairing' })).status, 'enabled')
            assert.strictEqual((yield* kernel.invoke(pluginsAnatomy, { id: 'relay' })).status, 'enabled')

            const both = yield* kernel.invoke(pluginsDisable, { id: 'pairing', withDependents: true })
            assert.deepStrictEqual([...(both.turnedOff ?? [])].sort(), ['pairing', 'relay'])
            assert.strictEqual((yield* kernel.invoke(pluginsAnatomy, { id: 'pairing' })).status, 'disabled')
            assert.strictEqual((yield* kernel.invoke(pluginsAnatomy, { id: 'relay' })).status, 'disabled')
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'an installed requirement switched off by hand is not turned on: enabling its requirer is refused, names it, and both stay off',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const needy = path.join(dirs.sources, 'needy')
        const asker = path.join(dirs.sources, 'asker')
        yield* writeFixture({
          directory: needy,
          id: 'needy',
          manifest: { capabilities: { operations: ['needy.ping'], permissions: ['fs'], access: { fs: { write: ['$data'] } } } },
        })
        yield* writeFixture({ directory: asker, id: 'asker', manifest: { requires: { plugins: [{ id: 'needy', version: '^1.0.0' }] } } })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* kernel.invoke(pluginsInstall, { source: needy, grant: ['fs.write:$data'] })
            yield* kernel.invoke(pluginsInstall, { source: asker, grant: ['trusted'] })
            yield* kernel.invoke(pluginsDisable, { id: 'asker' })
            yield* kernel.invoke(pluginsDisable, { id: 'needy' })

            const refused = yield* Effect.flip(kernel.invoke(pluginsEnable, { id: 'asker' }))
            assert.strictEqual(refused._tag, 'PluginRequirementsMissing')
            if (refused._tag !== 'PluginRequirementsMissing') return
            assert.deepStrictEqual(refused.missing, [{ kind: 'plugin', id: 'needy', fix: 'enable it: notre plugins enable needy' }])
            assert.strictEqual((yield* kernel.invoke(pluginsAnatomy, { id: 'asker' })).status, 'disabled')
            assert.strictEqual((yield* kernel.invoke(pluginsAnatomy, { id: 'needy' })).status, 'disabled')
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'drop on a solo home: enabling it turns on members for the closure without storing a members switch; disabling drop leaves members off',
    () =>
      Effect.gen(function* () {
        const dirs = yield* configured({})
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const result = yield* kernel.invoke(pluginsEnable, { id: 'drop' })
            assert.deepStrictEqual(result.turnedOn, ['members'])
            assert.strictEqual((yield* kernel.invoke(pluginsAnatomy, { id: 'drop' })).status, 'enabled')
            const config = JSON.parse(yield* fs.readFileString(path.join(dirs.home, 'config.json')))
            assert.notProperty(config.plugins.builtin, 'members', 'no members switch is written on a solo home')

            yield* kernel.invoke(pluginsDisable, { id: 'drop' })
            assert.strictEqual((yield* kernel.invoke(pluginsAnatomy, { id: 'drop' })).status, 'disabled')
            assert.notStrictEqual((yield* kernel.invoke(pluginsAnatomy, { id: 'members' })).status, 'enabled')
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    boots,
  )
})
