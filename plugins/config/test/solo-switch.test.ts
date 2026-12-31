import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { distributionBuiltins } from '@notrecode/runtime'
import { Effect, FileSystem, Path } from 'effect'
import { withConfigBuiltin } from '../src/builtin.ts'
import { ConfigHistory } from '../src/history.ts'
import { ConfigStores, makeConfigService, SettingsCatalog } from '../src/index.ts'

/** The distribution's built-in entries, the runtime's and those its plugin packages carry. */
const builtinPlugins = await Effect.runPromise(distributionBuiltins().pipe(Effect.provide(NodeServices.layer)))

const builtins = withConfigBuiltin(builtinPlugins)
const registry = SettingsCatalog.make({ builtins })

/** A fresh installation home, with the sharing answer the runtime resolved for it. */
const setup = (sharing: boolean | undefined) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-solo-switch-' })
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    yield* fs.makeDirectory(home, { recursive: true })
    yield* fs.makeDirectory(path.join(project, '.notrecode'), { recursive: true })
    const store = yield* ConfigStores.file({ home, dataDir: path.join(home, 'data') })
    const service = yield* makeConfigService({
      registry,
      store,
      project,
      projectActive: () => Effect.succeed(true),
      env: () => undefined,
      secretExists: () => Effect.succeed(false),
      installedPlugins: Effect.succeed(null),
      history: yield* ConfigHistory.file(path.join(home, 'data', 'config-history.json')),
      home,
      sharing: Effect.succeed(sharing),
      builtins,
    })

    return { service }
  })

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | import('effect').Scope.Scope>) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), 30_000)

describe('config.get on a built-in switch', () => {
  live('a solo home says members.enabled is off, with the way to start sharing', () =>
    Effect.gen(function* () {
      const { service } = yield* setup(false)
      const [setting] = (yield* service.get({ key: 'members.enabled' })).settings
      assert.strictEqual(setting?.value, false, 'a people built-in does not load while nothing shares')
      assert.strictEqual(setting?.source, 'default')
      assert.include(setting?.note ?? '', 'notre sharing start')
    }),
  )

  live('a home that is not shared, with drop on, says members.enabled is on: drop requires it', () =>
    Effect.gen(function* () {
      const { service } = yield* setup(false)
      yield* service.set({ key: 'drop.enabled', value: true })
      const [members] = (yield* service.get({ key: 'members.enabled' })).settings
      assert.strictEqual(members?.value, true, 'the boot loads members for drop, so the answer must not say off')
      assert.strictEqual(members?.source, 'default')
      // members is on by its own default, so nothing needs explaining: the note is for a plugin that only drop turns on.
      assert.isNull(members?.note)
    }),
  )

  live('a plugin the person switched off stays off, with no note, even when drop on requires it', () =>
    Effect.gen(function* () {
      const { service } = yield* setup(false)
      yield* service.set({ key: 'drop.enabled', value: true })
      yield* service.set({ key: 'members.enabled', value: false })
      const [members] = (yield* service.get({ key: 'members.enabled' })).settings
      assert.strictEqual(members?.value, false)
      assert.strictEqual(members?.source, 'installation')
      assert.isNull(members?.note)
    }),
  )

  live('pairing on a solo home with relay on says pairing is on, because relay requires it', () =>
    Effect.gen(function* () {
      const { service } = yield* setup(false)
      yield* service.set({ key: 'relay.enabled', value: true })
      const [pairing] = (yield* service.get({ key: 'pairing.enabled' })).settings
      assert.strictEqual(pairing?.value, true, 'relay requires pairing, so pairing is on')
      assert.strictEqual(pairing?.source, 'default')
      assert.include(pairing?.note ?? '', 'requires it')
    }),
  )

  live('a home that shares says members.enabled is on, as its default', () =>
    Effect.gen(function* () {
      const { service } = yield* setup(true)
      const [setting] = (yield* service.get({ key: 'members.enabled' })).settings
      assert.strictEqual(setting?.value, true)
      assert.strictEqual(setting?.source, 'default')
      assert.isNull(setting?.note)
    }),
  )

  live('an explicit switch on a solo home is what the person set, with no solo note', () =>
    Effect.gen(function* () {
      const { service } = yield* setup(false)
      yield* service.set({ key: 'members.enabled', value: true })
      const [setting] = (yield* service.get({ key: 'members.enabled' })).settings
      assert.strictEqual(setting?.value, true)
      assert.strictEqual(setting?.source, 'installation')
      assert.isNull(setting?.note)
    }),
  )

  live('a plugin that is not a people built-in keeps its default on a solo home', () =>
    Effect.gen(function* () {
      const { service } = yield* setup(false)
      const [setting] = (yield* service.get({ key: 'themes.enabled' })).settings
      assert.strictEqual(setting?.value, true)
      assert.isNull(setting?.note)
    }),
  )

  live('an unknown sharing answer keeps the shipped default', () =>
    Effect.gen(function* () {
      const { service } = yield* setup(undefined)
      const [setting] = (yield* service.get({ key: 'members.enabled' })).settings
      assert.strictEqual(setting?.value, true)
      assert.isNull(setting?.note)
    }),
  )
})
