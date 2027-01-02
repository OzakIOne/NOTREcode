import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { pluginsConfigure } from '@notrecode/plugin-manager/contracts'
import { pluginManagerBuiltin } from '@notrecode/plugin-manager/builtin'
import { builtin, type BuiltinPlugin, configResolve, distributionBuiltins, local, type ProfileOptions } from '@notrecode/runtime'
import { pluginsDisable } from '@notrecode/runtime/plugin-switch-contracts'
import { toolsList } from '@notrecode/runtime-contracts/exposure'
import { ConfigStore, LiveConfig } from '@notrecode/runtime-contracts/services'
import { ConfigProvider, Effect, FileSystem, Layer, Option, Path, Result, Schema } from 'effect'
import { withConfigBuiltin } from '../src/builtin.ts'
import { configGet, configHistory, configImport, configRevert, configSet, configUndo, configUnset, configWrite } from '../src/index.ts'
import { profilesImport, profilesRemove, profilesUpdate, profilesUse } from '../src/profile-contracts.ts'

const distributionPlugins = await Effect.runPromise(distributionBuiltins().pipe(Effect.provide(NodeServices.layer)))
const builtins = [...withConfigBuiltin(distributionPlugins), pluginManagerBuiltin]

const houseFixture: BuiltinPlugin = builtin({
  id: 'house-fixture',
  description: 'A fixture built-in with a field only the installation or a person’s own profile holds.',
  enabledByDefault: false,
  config: Schema.Struct({ kept: Schema.optionalKey(Schema.String), shared: Schema.optionalKey(Schema.String) }),
  homeSettings: ['kept'],
  threadSettings: ['kept'],
  plugins: () => [],
})
const homeBuiltins = [...withConfigBuiltin([...distributionPlugins, houseFixture]), pluginManagerBuiltin]
const fixtureConfig = (config: Record<string, string>) => ({ plugins: { builtin: { 'house-fixture': { config } } } })

const failureOf = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.flatMap(Effect.result(effect), result =>
    Result.isFailure(result) ? Effect.succeed(result.failure) : Effect.sync(() => assert.fail(`expected a refusal, got ${JSON.stringify(result.success)}`)),
  )

const owner = { id: 'mine', kind: 'human' } as const
/** Everyone who calls for a person without being one. */
const callers: ReadonlyArray<Participant> = [
  { id: 'mcp:claude-code', kind: 'mcp', onBehalfOf: owner },
  // What the server makes of a `notre` command an agent runs.
  { id: 'agent:default', kind: 'agent', onBehalfOf: owner },
  { id: 'timer', kind: 'automation', onBehalfOf: owner },
  { id: 'service:worker', kind: 'service', onBehalfOf: owner },
  { id: 'bob', kind: 'human', onBehalfOf: owner },
]

const key = 'agent-presets.preset'
const presets = (preset: string) => ({ plugins: { builtin: { 'agent-presets': { config: { preset } } } } })
const profile = (preset: string) => ({ format: 'notrecode.profile', version: 1, name: 'mine', config: presets(preset) })

/** Nothing asks first here, so what refuses the write is the setting itself. */
const unasked = {
  profile: { default: 'mine' },
  approvals: { mode: 'full-access' },
  plugins: { builtin: { mcp: { config: { callerWrites: 'guards' } } } },
}

/** What `participant` is told when it tries `write`. */
const refusalTo = (participant: Participant, name: string, write: Effect.Effect<unknown, { readonly message: string }>) =>
  Effect.flip(write).pipe(withInvocation({ participant, scope: {}, correlationId: name }))

/** Every operation that writes a configuration document, each asked to change the default preset or what decides it. */
const writes = (kernel: KernelShape, change: string) => ({
  'config.set': kernel.invoke(configSet, { key, value: 'other' }),
  'config.set in the profile': kernel.invoke(configSet, { key, value: 'other', scope: 'profile' }),
  'config.set on a thread': kernel.invoke(configSet, { key, value: 'other', scope: 'thread', thread: 'thread-1' }),
  'config.unset': kernel.invoke(configUnset, { key, scope: 'installation' }),
  'config.undo': kernel.invoke(configUndo, {}),
  'config.revert': kernel.invoke(configRevert, { id: change }),
  'config.write': kernel.invoke(configWrite, { document: { profile: { default: 'mine' }, ...presets('other') } }),
  'config.import': kernel.invoke(configImport, {
    document: {
      format: 'notrecode.config',
      version: 1,
      exportedAt: '2026-12-26T00:00:00.000Z',
      selection: { plugins: null, keys: null },
      settings: [{ key, scope: 'installation', value: 'other' }],
      plugins: null,
      secrets: [],
    },
    apply: true,
    confirm: true,
  }),
  'profiles.use': kernel.invoke(profilesUse, { clear: true }),
  'profiles.update': kernel.invoke(profilesUpdate, { name: 'mine', disable: ['agent-presets'] }),
  'profiles.import': kernel.invoke(profilesImport, { document: profile('other'), place: 'home', apply: true, confirm: true }),
  'profiles.remove': kernel.invoke(profilesRemove, { name: 'mine', confirm: true }),
  'plugins.configure': kernel.invoke(pluginsConfigure, { id: 'agent-presets', config: { preset: 'other' } }),
  'plugins.disable': kernel.invoke(pluginsDisable, { id: 'agent-presets' }),
})

describe('a setting that decides what an agent may do', () => {
  it.live(
    'is written by a person alone: every other caller is refused on every way to write it, and no file changes',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-person-settings-' })
        const files = [path.join(home, 'config.json'), path.join(home, 'profiles', 'mine.json')]
        yield* fs.makeDirectory(path.join(home, 'profiles'), { recursive: true })
        yield* fs.writeFileString(files[0] ?? '', JSON.stringify(unasked))
        yield* fs.writeFileString(files[1] ?? '', JSON.stringify(profile('careful')))
        const read = Effect.forEach(files, file => fs.readFileString(file))
        const environment = ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } }))
        yield* Effect.gen(function* () {
          const kernel = yield* Kernel
          const asOwner = withInvocation({ participant: owner, scope: {}, correlationId: 'owner' })
          yield* asOwner(kernel.invoke(configSet, { key, value: 'first', scope: 'installation' }))
          yield* asOwner(kernel.invoke(configSet, { key, value: 'second', scope: 'installation' }))
          const [change] = yield* kernel.invoke(configHistory, {})
          const before = yield* read
          for (const participant of callers)
            for (const [name, write] of Object.entries(writes(kernel, change?.id ?? ''))) {
              const told = yield* refusalTo(participant, name, write)
              // A profile is chosen and removed by a person alone, whatever it sets: that refusal comes before the store's.
              const [why, next] = 'reason' in told ? [String(told.reason), String(told.reason)] : [told.message, 'hint' in told ? String(told.hint) : '']
              const said = `${participant.kind}, ${name}: ${why}`
              assert.match(why, /cannot (change|call) /u, said)
              assert.match(next, /[Oo]nly a person (changes|may).*(Ask the person|Ask for it with agentPresets\.)/u, said)
              assert.deepStrictEqual(yield* read, before, said)
            }

          const step = yield* Effect.flip(kernel.invoke(configSet, { key, value: 'other' })).pipe(
            withInvocation({ participant: callers[1] ?? owner, scope: {}, correlationId: 'next-step' }),
          )
          assert.include('reason' in step ? step.reason : '', 'the person sees the change on a card', 'the refusal says how to ask')
          yield* asOwner(kernel.invoke(configUndo, {}))
          assert.include((yield* read)[0], 'first', 'the person still writes it')
        }).pipe(Effect.provide(local({ project: null, builtins: () => builtins, pluginLoad: 'off' }).pipe(Layer.provide(environment))))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots a local runtime with every built-in and swaps it live: seconds on a loaded machine.
    60_000,
  )

  it.live(
    'a home-only field is applied from the installation over the project, survives a reload, and plugins.configure refuses it in the project',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-home-settings-runtime-' })
        const home = path.join(root, 'home')
        const project = path.join(root, 'project')
        yield* fs.makeDirectory(home, { recursive: true })
        yield* fs.makeDirectory(path.join(project, '.notrecode'), { recursive: true })
        const installationFile = path.join(home, 'config.json')
        const projectFile = path.join(project, '.notrecode', 'config.json')
        yield* fs.writeFileString(installationFile, JSON.stringify(fixtureConfig({ kept: 'person', shared: 'installation' })))
        yield* fs.writeFileString(projectFile, JSON.stringify(fixtureConfig({ kept: 'project', shared: 'project' })))
        const environment = ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home, NOTRECODE_TRUST_ALL: '1' } }))
        yield* Effect.gen(function* () {
          const kernel = yield* Kernel
          const liveConfig = yield* LiveConfig

          const kept = yield* kernel.invoke(configGet, { key: 'house-fixture.kept' })
          assert.deepInclude(kept.settings[0], { value: 'person', source: 'installation' })
          const shared = yield* kernel.invoke(configGet, { key: 'house-fixture.shared' })
          assert.deepInclude(shared.settings[0], { value: 'project', source: 'project' })

          yield* fs.writeFileString(projectFile, JSON.stringify(fixtureConfig({ shared: 'reloaded' })))
          yield* liveConfig.apply({ force: true })
          assert.deepStrictEqual((yield* liveConfig.current).plugins.builtin['house-fixture']?.config, {
            kept: 'person',
            shared: 'reloaded',
          })
          const reloaded = yield* kernel.invoke(configGet, { key: 'house-fixture.kept' })
          assert.deepInclude(reloaded.settings[0], { value: 'person', source: 'installation' })

          yield* fs.writeFileString(projectFile, JSON.stringify(fixtureConfig({ kept: 'person', shared: 'reloaded' })))
          yield* liveConfig.apply({ force: true })
          const same = yield* kernel.invoke(configResolve, { key: 'house-fixture.kept', threadId: 'thread-1' })
          assert.deepInclude(same, { value: 'person', source: 'installation' })
          assert.strictEqual(same.threadScoped, false, 'a home-only field is never thread-scoped')

          yield* fs.writeFileString(installationFile, JSON.stringify({ plugins: { builtin: { 'house-fixture': { config: { shared: 'installation' } } } } }))
          yield* fs.writeFileString(projectFile, JSON.stringify(fixtureConfig({ kept: 'project', shared: 'reloaded' })))
          yield* liveConfig.apply({ force: true })
          const fallback = yield* kernel.invoke(configResolve, { key: 'house-fixture.kept', threadId: 'thread-1' })
          assert.deepInclude(fallback, { value: null, source: 'default' })
          assert.strictEqual(fallback.threadScoped, false)

          const refused = yield* failureOf(kernel.invoke(pluginsConfigure, { id: 'house-fixture', config: { kept: 'in-project' }, scope: 'project' }))
          assert.strictEqual(refused._tag, 'PluginConfigInvalid')
          assert.include(refused.message, 'house-fixture.kept cannot be set in the project')
          assert.include(refused.hint, 'drop --scope')
          assert.notInclude(refused.hint, '--scope profile')
          const unchanged = yield* kernel.invoke(pluginsConfigure, {
            id: 'house-fixture',
            config: { kept: 'project', shared: 'configured' },
            scope: 'project',
          })
          assert.strictEqual(unchanged.id, 'house-fixture')
          const projectText = yield* fs.readFileString(projectFile)
          assert.include(projectText, '"shared": "configured"')
          assert.include(projectText, '"kept": "project"')

          const store = yield* ConfigStore
          yield* store.write({ scope: 'thread', thread: 'src-thread' }, { plugins: { builtin: { 'house-fixture': { config: { kept: 'legacy' } } } } })
          yield* liveConfig.copySettings({ from: 'src-thread', to: 'dst-thread' })
          const copied = Option.getOrElse(yield* store.read({ scope: 'thread', thread: 'dst-thread' }), (): Record<string, Schema.Json> => ({}))
          assert.notInclude(JSON.stringify(copied), 'kept')
          const refusedCopy = yield* failureOf(liveConfig.copySettings({ from: 'src-thread', to: 'dst-thread', settings: { 'house-fixture.kept': 'x' } }))
          assert.strictEqual(refusedCopy._tag, 'ConfigStoreFailure')
          assert.include(refusedCopy.message, 'cannot be copied into a thread')

          const allowed = yield* kernel.invoke(pluginsConfigure, { id: 'house-fixture', config: { kept: 'install-2' } })
          assert.strictEqual(allowed.id, 'house-fixture')
        }).pipe(Effect.provide(local({ project, builtins: () => homeBuiltins, pluginLoad: 'off' }).pipe(Layer.provide(environment))))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )
})

const shortcutBinding = (id: string, key: string, command = 'page.thread.new') => ({
  id,
  keys: [key],
  steps: [{ _tag: 'Command', command }],
  scope: { _tag: 'Anywhere' },
})
const shortcutsConfig = (bindings: ReadonlyArray<Schema.Json>) => ({ plugins: { builtin: { shortcuts: { enabled: true, config: { bindings } } } } })
const shortcutSaved = Schema.Struct({
  binding: Schema.Json,
  bindings: Schema.Array(Schema.Json),
  layer: Schema.String,
  generation: Schema.NullOr(Schema.Number),
})
const shortcutListed = Schema.Struct({
  bindings: Schema.Array(Schema.Struct({ id: Schema.String, layer: Schema.String })),
  hasProfile: Schema.Boolean,
})
const shortcutRemoved = Schema.Struct({
  removed: Schema.Boolean,
  bindings: Schema.Array(Schema.Json),
  layer: Schema.String,
  generation: Schema.NullOr(Schema.Number),
})
const shortcutChecked = Schema.Struct({
  holders: Schema.Array(Schema.Struct({ id: Schema.String })),
  refusal: Schema.NullOr(Schema.Struct({ message: Schema.String })),
})
const shortcutProfile = (name: string, bindings?: ReadonlyArray<Schema.Json>) => ({
  format: 'notrecode.profile',
  version: 1,
  name,
  ...(bindings === undefined ? {} : { config: shortcutsConfig(bindings) }),
})

/** Writes `other` into the installation list from inside the next `config.set` on shortcuts.bindings, once armed. */
const ExistingBindings = Schema.Struct({
  plugins: Schema.optionalKey(
    Schema.Struct({
      builtin: Schema.optionalKey(
        Schema.Struct({
          shortcuts: Schema.optionalKey(
            Schema.Struct({
              config: Schema.optionalKey(Schema.Struct({ bindings: Schema.optionalKey(Schema.Array(Schema.Json)) })),
            }),
          ),
        }),
      ),
    }),
  ),
})

const concurrentWriter = (other: Schema.Json) => {
  let armed = false
  let fired = false
  const plugin = definePlugin({
    id: 'fixture-shortcuts-concurrent-writer',
    version: '1.0.0',
    setup: Effect.gen(function* () {
      const store = yield* ConfigStore

      return [
        contribute(configSet).around({
          name: 'other-writer',
          wrap: next => input =>
            Effect.gen(function* () {
              if (armed && !fired && input.key === 'shortcuts.bindings') {
                fired = true
                const current = Option.getOrElse(yield* store.read({ scope: 'installation' }), (): Schema.Json => ({}))
                const decoded = Schema.decodeUnknownOption(ExistingBindings)(current)
                const existing = Option.isSome(decoded) ? (decoded.value.plugins?.builtin?.shortcuts?.config?.bindings ?? []) : []
                yield* store.write(
                  { scope: 'installation' },
                  {
                    approvals: { mode: 'full-access' },
                    plugins: { builtin: { shortcuts: { enabled: true, config: { bindings: [...existing, other] } } } },
                  },
                )
              }
              return yield* next(input)
            }),
        }),
      ]
    }),
  })
  return {
    plugin,
    arm: () => {
      armed = true
    },
  }
}

describe('a person’s shortcuts', () => {
  const setup = (
    options: {
      readonly profile?: boolean
      readonly installation?: object
      readonly profileBindings?: ReadonlyArray<Schema.Json>
      readonly plugins?: ProfileOptions['plugins']
    } = {},
  ) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-shortcuts-' })
      const home = path.join(root, 'home')
      const project = path.join(root, 'project')
      yield* fs.makeDirectory(path.join(home, 'profiles'), { recursive: true })
      yield* fs.makeDirectory(path.join(project, '.notrecode'), { recursive: true })
      const installationFile = path.join(home, 'config.json')
      const profileFile = path.join(home, 'profiles', 'mine.json')
      const projectFile = path.join(project, '.notrecode', 'config.json')
      yield* fs.writeFileString(
        installationFile,
        JSON.stringify(
          options.installation ?? {
            ...(options.profile === true ? { profile: { default: 'mine' } } : {}),
            approvals: { mode: 'full-access' },
            plugins: { builtin: { shortcuts: { enabled: true } } },
          },
        ),
      )
      if (options.profile === true) yield* fs.writeFileString(profileFile, JSON.stringify(shortcutProfile('mine', options.profileBindings)))
      const environment = ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home, NOTRECODE_TRUST_ALL: '1' } }))
      const runtime = local({
        project,
        builtins: () => builtins,
        pluginLoad: 'off',
        ...(options.plugins === undefined ? {} : { plugins: options.plugins }),
      }).pipe(Layer.provide(environment))
      const read = (file: string) => fs.readFileString(file).pipe(Effect.orElseSucceed(() => ''))

      return { home, project, installationFile, profileFile, projectFile, runtime, read }
    })

  const ownerCall = <A, E, R>(effect: Effect.Effect<A, E, R>) => withInvocation({ participant: owner, scope: {}, correlationId: 'shortcut-owner' })(effect)
  const agentCall = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    withInvocation({ participant: callers[1] ?? owner, scope: {}, correlationId: 'shortcut-agent' })(effect)

  it.live(
    'every write path is refused to an agent and kept unchanged; the owner writes and removes one, answering generation null',
    () =>
      Effect.gen(function* () {
        const dirs = yield* setup({ profile: true })
        yield* Effect.gen(function* () {
          const kernel = yield* Kernel
          const first = shortcutBinding('first', 'Mod+J')
          const second = shortcutBinding('second', 'Mod+Shift+J')
          const saved = yield* Schema.decodeUnknownEffect(shortcutSaved)(yield* ownerCall(kernel.invokeEncoded('shortcuts.set', { binding: first })))
          assert.strictEqual(saved.generation, null, 'saving a live setting builds no generation')
          assert.strictEqual(saved.layer, 'profile')
          yield* ownerCall(kernel.invokeEncoded('shortcuts.set', { binding: second }))
          const history = yield* kernel.invoke(configHistory, { key: 'shortcuts.bindings' })
          const changeId = history[0]?.id ?? assert.fail('no history entry for the shortcut write')
          const before = { installation: yield* dirs.read(dirs.installationFile), profile: yield* dirs.read(dirs.profileFile) }
          const writes: ReadonlyArray<readonly [string, Effect.Effect<unknown, unknown>]> = [
            ['config.set', kernel.invoke(configSet, { key: 'shortcuts.bindings', value: [first] })],
            ['config.unset', kernel.invoke(configUnset, { key: 'shortcuts.bindings', scope: 'installation' })],
            ['config.write', kernel.invoke(configWrite, { document: shortcutsConfig([first]) })],
            [
              'config.import',
              kernel.invoke(configImport, {
                document: {
                  format: 'notrecode.config',
                  version: 1,
                  exportedAt: '2026-12-27T00:00:00.000Z',
                  selection: { plugins: null, keys: null },
                  settings: [{ key: 'shortcuts.bindings', scope: 'installation', value: [first] }],
                  plugins: null,
                  secrets: [],
                },
                apply: true,
                confirm: true,
              }),
            ],
            ['config.revert', kernel.invoke(configRevert, { id: changeId })],
            ['config.undo', kernel.invoke(configUndo, {})],
            ['profiles.import', kernel.invoke(profilesImport, { document: shortcutProfile('agent-made', [first]), place: 'home', apply: true, confirm: true })],
            ['plugins.configure', kernel.invoke(pluginsConfigure, { id: 'shortcuts', config: { bindings: [first] } })],
            ['shortcuts.set', kernel.invokeEncoded('shortcuts.set', { binding: first })],
            ['shortcuts.remove', kernel.invokeEncoded('shortcuts.remove', { id: 'first' })],
          ]
          for (const [name, writeEffect] of writes) {
            yield* failureOf(agentCall(writeEffect))
            assert.strictEqual(yield* dirs.read(dirs.installationFile), before.installation, `${name} changed the installation file`)
            assert.strictEqual(yield* dirs.read(dirs.profileFile), before.profile, `${name} changed the profile file`)
          }
          const refused = yield* failureOf(agentCall(kernel.invoke(configSet, { key: 'shortcuts.bindings', value: [first] })))
          assert.include('reason' in refused ? String(refused.reason) : JSON.stringify(refused), 'cannot change shortcuts.bindings')
          assert.include('reason' in refused ? String(refused.reason) : JSON.stringify(refused), 'Ask the user')
          const denied = yield* failureOf(agentCall(kernel.invokeEncoded('shortcuts.set', { binding: first })))
          assert.include(JSON.stringify(denied), 'only a person')

          const listed = yield* Schema.decodeUnknownEffect(shortcutListed)(yield* kernel.invokeEncoded('shortcuts.list', {}))
          assert.deepStrictEqual(
            listed.bindings.map(each => each.id),
            ['first', 'second'],
          )
          assert.isTrue(listed.hasProfile)
          const removed = yield* Schema.decodeUnknownEffect(shortcutRemoved)(yield* ownerCall(kernel.invokeEncoded('shortcuts.remove', { id: 'first' })))
          assert.isTrue(removed.removed)
          assert.strictEqual(removed.bindings.length, 1)
          const exposed = (yield* kernel.invoke(toolsList, {})).tools.map(tool => tool.operation).filter(id => id.startsWith('shortcuts.'))
          assert.deepStrictEqual(exposed.toSorted(), ['shortcuts.check', 'shortcuts.list', 'shortcuts.remove', 'shortcuts.set'])
        }).pipe(Effect.provide(dirs.runtime))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live('a trusted project that ships bindings changes nothing, and without a profile the list lands in the installation', () =>
    Effect.gen(function* () {
      const dirs = yield* setup()
      const repo = shortcutBinding('repo', 'Mod+J')
      yield* Effect.flatMap(FileSystem.FileSystem, fs => fs.writeFileString(dirs.projectFile, JSON.stringify(shortcutsConfig([repo]))))
      yield* Effect.gen(function* () {
        const kernel = yield* Kernel
        const before = yield* Schema.decodeUnknownEffect(shortcutListed)(yield* kernel.invokeEncoded('shortcuts.list', {}))
        assert.deepStrictEqual(before.bindings, [], 'a project ships no shortcut')
        assert.isFalse(before.hasProfile)
        const mine = shortcutBinding('mine', 'Mod+Shift+J')
        const saved = yield* Schema.decodeUnknownEffect(shortcutSaved)(yield* ownerCall(kernel.invokeEncoded('shortcuts.set', { binding: mine })))
        assert.strictEqual(saved.layer, 'installation')
        assert.strictEqual(saved.generation, null)
        const listed = yield* Schema.decodeUnknownEffect(shortcutListed)(yield* kernel.invokeEncoded('shortcuts.list', {}))
        assert.deepStrictEqual(
          listed.bindings.map(each => ({ id: each.id, layer: each.layer })),
          [{ id: 'mine', layer: 'installation' }],
        )
        assert.isFalse(listed.hasProfile)
        const got = yield* kernel.invoke(configGet, { key: 'shortcuts.bindings' })
        assert.deepStrictEqual(got.settings[0]?.value, [mine])
        assert.include(yield* dirs.read(dirs.installationFile), 'mine')
        assert.include(yield* dirs.read(dirs.projectFile), 'repo', 'the project file stays as written and ignored')
      }).pipe(Effect.provide(dirs.runtime))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('the setting survives profiles.export and profiles.import', () =>
    Effect.gen(function* () {
      const dirs = yield* setup({ profile: true })
      yield* Effect.gen(function* () {
        const kernel = yield* Kernel
        const mine = shortcutBinding('mine', 'Mod+J')
        yield* ownerCall(kernel.invokeEncoded('shortcuts.set', { binding: mine }))
        const exported = yield* kernel.invokeEncoded('profiles.export', { name: 'mine' })
        const document = Schema.decodeUnknownSync(Schema.Struct({ document: Schema.Json }))(exported).document
        assert.include(JSON.stringify(document), 'Mod+J')
        yield* ownerCall(kernel.invoke(profilesImport, { document, name: 'other', place: 'home', apply: true, confirm: true }))
        assert.include(yield* dirs.read(`${dirs.home}/profiles/other.json`), 'Mod+J')
        assert.include(yield* dirs.read(dirs.profileFile), 'Mod+J')
      }).pipe(Effect.provide(dirs.runtime))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('each writeProblems rule refuses through config.set and through shortcuts.set', () =>
    Effect.gen(function* () {
      const dirs = yield* setup()
      yield* Effect.gen(function* () {
        const kernel = yield* Kernel
        const one = shortcutBinding('one', 'Mod+J')
        yield* ownerCall(kernel.invokeEncoded('shortcuts.set', { binding: one }))
        const sameStroke = shortcutBinding('two', 'Mod+J')
        const duplicateStroke = yield* failureOf(ownerCall(kernel.invoke(configSet, { key: 'shortcuts.bindings', value: [one, sameStroke] })))
        assert.include('message' in duplicateStroke ? String(duplicateStroke.message) : JSON.stringify(duplicateStroke), 'two shortcuts use the key Mod+J')
        const setDuplicate = yield* failureOf(ownerCall(kernel.invokeEncoded('shortcuts.set', { binding: sameStroke })))
        assert.include(JSON.stringify(setDuplicate), 'two shortcuts use the key Mod+J')

        const pageKey = shortcutBinding('page-key', 'Mod+K')
        const refusedKey = yield* failureOf(ownerCall(kernel.invoke(configSet, { key: 'shortcuts.bindings', value: [pageKey] })))
        assert.include('message' in refusedKey ? String(refusedKey.message) : JSON.stringify(refusedKey), 'page default key')
        const setRefused = yield* failureOf(ownerCall(kernel.invokeEncoded('shortcuts.set', { binding: pageKey })))
        assert.include(JSON.stringify(setRefused), 'page default key')
        const browserKey = yield* failureOf(ownerCall(kernel.invokeEncoded('shortcuts.set', { binding: shortcutBinding('browser', 'Mod+W') })))
        assert.include(JSON.stringify(browserKey), 'kept by the page or the browser')

        const sameIdA = shortcutBinding('dup', 'Mod+J')
        const sameIdB = shortcutBinding('dup', 'Mod+Shift+J')
        const duplicateId = yield* failureOf(ownerCall(kernel.invoke(configSet, { key: 'shortcuts.bindings', value: [sameIdA, sameIdB] })))
        assert.include('message' in duplicateId ? String(duplicateId.message) : JSON.stringify(duplicateId), 'two shortcuts share the id dup')
      }).pipe(Effect.provide(dirs.runtime))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live(
    'shortcuts.set refuses a duplicate id in a file that already holds one, and shortcuts.check names the holder, honors exceptId and refuses a page stroke',
    () =>
      Effect.gen(function* () {
        const dirs = yield* setup()
        const dup = [shortcutBinding('dup', 'Mod+J'), shortcutBinding('dup', 'Mod+Shift+J')]
        const fs = yield* FileSystem.FileSystem
        yield* fs.writeFileString(dirs.installationFile, JSON.stringify(shortcutsConfig(dup)))
        yield* Effect.gen(function* () {
          const kernel = yield* Kernel
          const refused = yield* failureOf(ownerCall(kernel.invokeEncoded('shortcuts.set', { binding: shortcutBinding('third', 'Mod+Alt+J') })))
          assert.include(JSON.stringify(refused), 'two shortcuts share the id dup')
          const held = yield* Schema.decodeUnknownEffect(shortcutChecked)(yield* kernel.invokeEncoded('shortcuts.check', { keys: ['Mod+J'] }))
          assert.deepStrictEqual(
            held.holders.map(each => each.id),
            ['dup'],
          )
          const except = yield* Schema.decodeUnknownEffect(shortcutChecked)(
            yield* kernel.invokeEncoded('shortcuts.check', { keys: ['Mod+J'], exceptId: 'dup' }),
          )
          assert.deepStrictEqual(except.holders, [])
          const page = yield* Schema.decodeUnknownEffect(shortcutChecked)(yield* kernel.invokeEncoded('shortcuts.check', { keys: ['Mod+F'] }))
          assert.isNotNull(page.refusal)
          assert.include(page.refusal?.message ?? '', 'page')
        }).pipe(Effect.provide(dirs.runtime))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('config.set with a stale expected refuses and leaves the file byte for byte', () =>
    Effect.gen(function* () {
      const dirs = yield* setup()
      yield* Effect.gen(function* () {
        const kernel = yield* Kernel
        const first = shortcutBinding('first', 'Mod+J')
        const second = shortcutBinding('second', 'Mod+Shift+J')
        yield* ownerCall(kernel.invoke(configSet, { key: 'shortcuts.bindings', value: [first] }))
        const before = yield* dirs.read(dirs.installationFile)
        const refused = yield* failureOf(ownerCall(kernel.invoke(configSet, { key: 'shortcuts.bindings', value: [second], expected: [second] })))
        assert.include(JSON.stringify(refused), 'ConfigChanged')
        assert.include('message' in refused ? String(refused.message) : JSON.stringify(refused), 'changed since it was read')
        assert.include('hint' in refused ? String(refused.hint) : JSON.stringify(refused), 'Read it again')
        assert.strictEqual(yield* dirs.read(dirs.installationFile), before)
        yield* ownerCall(kernel.invoke(configSet, { key: 'shortcuts.bindings', value: [second], expected: [first] }))
        assert.include(yield* dirs.read(dirs.installationFile), 'second')
      }).pipe(Effect.provide(dirs.runtime))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a second writer adding a binding between our read and our write keeps both, for shortcuts.set and shortcuts.remove', () =>
    Effect.gen(function* () {
      for (const action of ['set', 'remove'] as const) {
        const mine = shortcutBinding('mine', 'Mod+J')
        const other = shortcutBinding('other', 'Mod+Shift+J')
        const writer = concurrentWriter(other)
        const dirs = yield* setup({ plugins: [writer.plugin] })
        yield* Effect.gen(function* () {
          const kernel = yield* Kernel
          yield* ownerCall(kernel.invokeEncoded('shortcuts.set', { binding: mine }))
          writer.arm()
          if (action === 'set') yield* ownerCall(kernel.invokeEncoded('shortcuts.set', { binding: shortcutBinding('later', 'Mod+Alt+J') }))
          else yield* ownerCall(kernel.invokeEncoded('shortcuts.remove', { id: 'mine' }))
          const listed = yield* Schema.decodeUnknownEffect(shortcutListed)(yield* kernel.invokeEncoded('shortcuts.list', {}))
          assert.deepStrictEqual(listed.bindings.map(each => each.id).toSorted(), action === 'set' ? ['later', 'mine', 'other'] : ['other'])
        }).pipe(Effect.provide(dirs.runtime))
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('removing the profile’s last binding writes an empty list and never brings the installation’s old list back', () =>
    Effect.gen(function* () {
      const dirs = yield* setup({
        profile: true,
        profileBindings: [shortcutBinding('profile-only', 'Mod+J')],
        installation: {
          profile: { default: 'mine' },
          approvals: { mode: 'full-access' },
          plugins: {
            builtin: { shortcuts: { enabled: true, config: { bindings: [shortcutBinding('old-installation', 'Mod+Shift+J')] } } },
          },
        },
      })
      yield* Effect.gen(function* () {
        const kernel = yield* Kernel
        const before = yield* Schema.decodeUnknownEffect(shortcutListed)(yield* kernel.invokeEncoded('shortcuts.list', {}))
        assert.deepStrictEqual(
          before.bindings.map(each => each.id),
          ['profile-only'],
        )
        yield* ownerCall(kernel.invokeEncoded('shortcuts.remove', { id: 'profile-only' }))
        const after = yield* Schema.decodeUnknownEffect(shortcutListed)(yield* kernel.invokeEncoded('shortcuts.list', {}))
        assert.deepStrictEqual(after.bindings, [])
        assert.include(yield* dirs.read(dirs.profileFile), '"bindings": []')
      }).pipe(Effect.provide(dirs.runtime))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a stored list that does not decode fails loudly in list, check, set and remove, and is not erased', () =>
    Effect.gen(function* () {
      const dirs = yield* setup()
      yield* Effect.gen(function* () {
        const kernel = yield* Kernel
        const store = yield* ConfigStore
        yield* store.write({ scope: 'installation' }, { plugins: { builtin: { shortcuts: { enabled: true, config: { bindings: [{ id: 'broken' }] } } } } })
        const before = yield* dirs.read(dirs.installationFile)
        const calls = [
          kernel.invokeEncoded('shortcuts.list', {}),
          kernel.invokeEncoded('shortcuts.check', { keys: ['Mod+J'] }),
          kernel.invokeEncoded('shortcuts.set', { binding: shortcutBinding('mine', 'Mod+J') }),
          kernel.invokeEncoded('shortcuts.remove', { id: 'broken' }),
        ]
        for (const call of calls) {
          const failed = yield* failureOf(ownerCall(call))
          assert.include(JSON.stringify(failed), 'cannot be read')
          assert.include(JSON.stringify(failed), 'Repair it')
        }
        assert.strictEqual(yield* dirs.read(dirs.installationFile), before)
      }).pipe(Effect.provide(dirs.runtime))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
