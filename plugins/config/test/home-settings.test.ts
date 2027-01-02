import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { builtin, ConfigLayers, LiveConfigRules, mergeConfig, UserProfiles, type BuiltinPlugin, type UserProfileFile } from '@notrecode/runtime'
import { ConfigProvider, Effect, FileSystem, Layer, Option, Path, Result, Schema, type Scope } from 'effect'
import { withConfigBuiltin } from '../src/builtin.ts'
import { ConfigStores, makeConfigService, SettingsCatalog } from '../src/index.ts'
import { makeProfileService } from '../src/profiles.ts'

const HouseSettings = Schema.Struct({
  kept: Schema.optionalKey(Schema.String),
  shared: Schema.optionalKey(Schema.String),
})

/** A fixture built-in whose `kept` field only the installation or a person's own profile holds. */
const houseFixture: BuiltinPlugin = builtin({
  id: 'house-fixture',
  description: 'A fixture built-in with a field only the installation or a person’s own profile holds.',
  enabledByDefault: false,
  config: HouseSettings,
  homeSettings: ['kept'],
  plugins: () => [],
})

const registry = SettingsCatalog.make({ builtins: withConfigBuiltin([houseFixture]) })
const homeSettings = new Map<string, ReadonlyArray<string>>([['house-fixture', ['kept']]])

const fixtureConfig = (config: Record<string, string>): Schema.Json => ({ plugins: { builtin: { 'house-fixture': { config } } } })

const profileDoc = (name: string, config?: Schema.Json) => ({
  format: 'notrecode.profile',
  version: 1,
  name,
  ...(config === undefined ? {} : { config }),
})

const profile = (rest: Omit<UserProfileFile, 'format' | 'version' | 'name'> = {}): UserProfileFile => ({
  format: 'notrecode.profile',
  version: 1,
  name: 'mine',
  ...rest,
})

interface Fixture {
  readonly installation?: Schema.Json
  readonly project?: Schema.Json
  readonly homeProfiles?: ReadonlyArray<{ readonly name: string }>
  readonly projectProfiles?: ReadonlyArray<{ readonly name: string }>
}

/** A scratch home and project with their files, and the config and profile services over them. */
const setup = (fixture: Fixture = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-home-settings-' })
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    yield* fs.makeDirectory(path.join(home, 'profiles'), { recursive: true })
    yield* fs.makeDirectory(path.join(project, '.notrecode', 'profiles'), { recursive: true })
    if (fixture.installation !== undefined) yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify(fixture.installation))
    if (fixture.project !== undefined) yield* fs.writeFileString(path.join(project, '.notrecode', 'config.json'), JSON.stringify(fixture.project))
    for (const each of fixture.homeProfiles ?? []) {
      yield* fs.writeFileString(path.join(home, 'profiles', `${each.name}.json`), JSON.stringify(each))
    }
    for (const each of fixture.projectProfiles ?? []) {
      yield* fs.writeFileString(path.join(project, '.notrecode', 'profiles', `${each.name}.json`), JSON.stringify(each))
    }
    const store = yield* ConfigStores.file({ home, dataDir: path.join(home, 'data') })
    const options = {
      registry,
      store,
      project,
      projectActive: () => Effect.succeed(true),
      env: () => undefined,
    }
    const config = yield* makeConfigService({
      ...options,
      secretExists: () => Effect.succeed(false),
      installedPlugins: Effect.succeed(null),
    })
    const profiles = makeProfileService({ ...options, config, packs: Effect.succeed(null) })

    return { config, profiles, home, project, store }
  })

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), timeout)

/** The refusal an effect answered; a success fails the test as an assertion. */
const failureOf = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.flatMap(Effect.result(effect), result =>
    Result.isFailure(result) ? Effect.succeed(result.failure) : Effect.sync(() => assert.fail(`expected a refusal, got ${JSON.stringify(result.success)}`)),
  )

describe('a built-in names the fields only the installation and a person', () => {
  it('the merge takes home-only fields from the installation and ignores the project, with or without the field it carries', () => {
    const base = {
      home: '/h',
      project: '/p',
      join: (...segments: ReadonlyArray<string>) => segments.join('/'),
      resolve: (from: string, target: string) => (target.startsWith('/') ? target : `${from}/${target}`),
      homeSettings,
    }
    const installation = { plugins: { builtin: { 'house-fixture': { config: { kept: 'person', shared: 'installation' } } } } }
    const withProjectValue = mergeConfig({
      ...base,
      installation,
      projectFile: { plugins: { builtin: { 'house-fixture': { config: { kept: 'project', shared: 'project' } } } } },
    })
    assert.deepStrictEqual(withProjectValue.plugins.builtin['house-fixture']?.config, { kept: 'person', shared: 'project' })
    const projectWithoutField = mergeConfig({
      ...base,
      installation,
      projectFile: { plugins: { builtin: { 'house-fixture': { config: { shared: 'project' } } } } },
    })
    assert.deepStrictEqual(projectWithoutField.plugins.builtin['house-fixture']?.config, { kept: 'person', shared: 'project' })
    const projectAlone = mergeConfig({
      ...base,
      installation: {},
      projectFile: { plugins: { builtin: { 'house-fixture': { config: { kept: 'project', shared: 'project' } } } } },
    })
    assert.deepStrictEqual(projectAlone.plugins.builtin['house-fixture']?.config, { shared: 'project' })
    for (const value of [null, [], 'text']) {
      const projectConfigNotObject = mergeConfig({
        ...base,
        installation,
        projectFile: { plugins: { builtin: { 'house-fixture': { config: value } } } },
      })
      assert.deepStrictEqual(
        projectConfigNotObject.plugins.builtin['house-fixture']?.config,
        { kept: 'person' },
        `a non-object project config (${JSON.stringify(value)}) does not erase the person's home field`,
      )
    }
  })

  it('a project plugin id like constructor is an ordinary plugin, never an inherited home-settings row', () => {
    const base = {
      home: '/h',
      project: '/p',
      join: (...segments: ReadonlyArray<string>) => segments.join('/'),
      resolve: (from: string, target: string) => (target.startsWith('/') ? target : `${from}/${target}`),
      homeSettings,
    }
    const merged = mergeConfig({
      ...base,
      installation: {},
      projectFile: { plugins: { builtin: { constructor: { config: { kept: 'repo' } } } } },
    })
    assert.deepStrictEqual(merged.plugins.builtin['constructor']?.config, { kept: 'repo' })
    const document = profile({ config: { plugins: { builtin: { constructor: { config: { kept: 'x' } } } } } })
    assert.isUndefined(UserProfiles.sharedProblem({ document, project: '/repo', homeSettings }))
  })

  it('a committed profile holding one is refused, its embedded snapshots too, while one without is shippable', () => {
    const own = profile({ config: { plugins: { builtin: { 'house-fixture': { config: { kept: 'x' } } } } } })
    assert.deepStrictEqual(UserProfiles.sharedProblem({ document: own, project: '/repo', homeSettings }), {
      kind: 'home-setting',
      path: 'config.plugins.builtin.house-fixture.config.kept',
      value: null,
    })
    const embedded = profile({
      imports: {
        'team/team-default': {
          format: 'notrecode.profile',
          version: 1,
          name: 'team-default',
          config: { plugins: { builtin: { 'house-fixture': { config: { kept: 'x' } } } } },
        },
      },
      use: ['team/team-default'],
    })
    assert.deepStrictEqual(UserProfiles.sharedProblem({ document: embedded, project: '/repo', homeSettings }), {
      kind: 'home-setting',
      path: 'imports.team/team-default.config.plugins.builtin.house-fixture.config.kept',
      value: null,
    })
    const shared = profile({ config: { plugins: { builtin: { 'house-fixture': { config: { shared: 'x' } } } } } })
    assert.isUndefined(UserProfiles.sharedProblem({ document: shared, project: '/repo', homeSettings }))
  })

  live('boot refuses a committed profile holding one, boots the home profile, and ignores a project document that holds one', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-home-settings-boot-' })
      const home = path.join(root, 'home')
      const project = path.join(root, 'project')
      yield* fs.makeDirectory(path.join(project, '.notrecode', 'profiles'), { recursive: true })
      yield* fs.makeDirectory(path.join(home, 'profiles'), { recursive: true })
      const load = (variables: Record<string, string> = {}) =>
        ConfigLayers.load({ project, homeSettings }).pipe(
          Effect.provide(Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home, ...variables } })))),
        )

      const projectProfile = path.join(project, '.notrecode', 'profiles', 'mine.json')
      yield* fs.writeFileString(projectProfile, JSON.stringify(profile({ config: { plugins: { builtin: { 'house-fixture': { config: { kept: 'x' } } } } } })))
      const refused = yield* failureOf(load({ NOTRECODE_PROFILE: 'mine' }))
      assert.strictEqual(refused._tag, 'InvalidConfig')
      const refusedMessage = 'message' in refused && typeof refused.message === 'string' ? refused.message : ''
      const refusedHint = 'hint' in refused && typeof refused.hint === 'string' ? refused.hint : ''
      assert.include(refusedMessage, 'a profile committed in a project carries a setting only the installation')
      assert.include(refusedMessage, 'config.plugins.builtin.house-fixture.config.kept')
      assert.include(refusedHint, '<home>/profiles/mine.json')

      yield* fs.remove(projectProfile)
      yield* fs.writeFileString(
        path.join(home, 'profiles', 'mine.json'),
        JSON.stringify(profile({ config: { plugins: { builtin: { 'house-fixture': { config: { kept: 'x' } } } } } })),
      )
      const homeBoot = yield* load({ NOTRECODE_PROFILE: 'mine' })
      assert.strictEqual(homeBoot.config.profile?.source, 'home')
      assert.deepStrictEqual(homeBoot.config.plugins.builtin['house-fixture']?.config, { kept: 'x' })

      yield* fs.writeFileString(
        path.join(home, 'config.json'),
        JSON.stringify({ plugins: { builtin: { 'house-fixture': { config: { kept: 'person', shared: 'installation' } } } } }),
      )
      yield* fs.writeFileString(
        path.join(project, '.notrecode', 'config.json'),
        JSON.stringify({ plugins: { builtin: { 'house-fixture': { config: { shared: 'project' } } } } }),
      )
      const ignored = yield* load()
      assert.deepStrictEqual(ignored.config.plugins.builtin['house-fixture']?.config, { kept: 'person', shared: 'project' })

      yield* fs.writeFileString(
        path.join(project, '.notrecode', 'config.json'),
        JSON.stringify({ plugins: { builtin: { 'house-fixture': { config: { kept: 'project', shared: 'project' } } } } }),
      )
      const held = yield* load()
      assert.deepStrictEqual(held.config.plugins.builtin['house-fixture']?.config, { kept: 'person', shared: 'project' })
    }),
  )
})

describe('a home-only field through the config plugin', () => {
  live('config.set refuses it at project and thread scope with a next step that fits the active profile', () =>
    Effect.gen(function* () {
      const fixture = yield* setup()
      const refused = yield* failureOf(fixture.config.set({ key: 'house-fixture.kept', value: 'x', scope: 'project' }))
      assert.strictEqual(refused._tag, 'ConfigScopeRefused')
      assert.include(refused.message, 'house-fixture.kept cannot be set at the project scope')
      assert.include(refused.hint, 'no profile is active')
      assert.include(refused.hint, 'notre profiles create')
      assert.include(refused.hint, 'drop --scope')
      assert.notInclude(refused.hint, '--scope profile')

      const thread = yield* failureOf(fixture.config.set({ key: 'house-fixture.kept', value: 'x', scope: 'thread', thread: 'thread-1' }))
      assert.strictEqual(thread._tag, 'ConfigScopeRefused')
      assert.include(thread.message, 'house-fixture.kept cannot be set at the thread scope')
      assert.notInclude(thread.hint, '--scope profile')

      const builtin = yield* setup({ installation: { profile: { default: 'minimal' } } })
      const withBuiltin = yield* failureOf(builtin.config.set({ key: 'house-fixture.kept', value: 'x', scope: 'project' }))
      assert.include(withBuiltin.hint, 'built-in profile')
      assert.notInclude(withBuiltin.hint, '--scope profile')
    }),
  )

  live('a committed profile neither takes an unscoped write nor accepts a profile write, while a person’s own profile does', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const fixture = yield* setup({
        installation: { profile: { default: 'mine' } },
        projectProfiles: [profileDoc('mine', fixtureConfig({ shared: 'committed' }))],
      })
      const homeFile = path.join(fixture.home, 'config.json')
      const committedFile = path.join(fixture.project, '.notrecode', 'profiles', 'mine.json')
      const committedBefore = yield* fs.readFileString(committedFile)

      const installed = yield* fixture.config.set({ key: 'house-fixture.kept', value: 'installed' })
      assert.strictEqual(installed.scope, 'installation')
      assert.include(yield* fs.readFileString(homeFile), '"kept": "installed"')
      assert.strictEqual(yield* fs.readFileString(committedFile), committedBefore, 'the committed profile stays byte-identical')

      const refused = yield* failureOf(fixture.config.set({ key: 'house-fixture.kept', value: 'x', scope: 'profile' }))
      assert.strictEqual(refused._tag, 'ConfigScopeRefused')
      assert.include(refused.message, 'committed in the project')
      assert.include(refused.hint, 'Drop --scope')
      assert.notInclude(refused.hint, '--scope profile')
      assert.strictEqual(yield* fs.readFileString(committedFile), committedBefore)

      const atProject = yield* failureOf(fixture.config.set({ key: 'house-fixture.kept', value: 'x', scope: 'project' }))
      assert.include(atProject.hint, 'committed in the project')
      assert.notInclude(atProject.hint, '--scope profile')
      assert.strictEqual(yield* fs.readFileString(committedFile), committedBefore)
    }),
  )

  live('a project file that already holds it can remove it or save another setting; setting or changing it stays refused', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const fixture = yield* setup({ project: fixtureConfig({ kept: 'old', shared: 'old' }) })
      const projectFile = path.join(fixture.project, '.notrecode', 'config.json')

      const saved = yield* fixture.config.write({ document: fixtureConfig({ kept: 'old', shared: 'new' }), scope: 'project' })
      assert.strictEqual(saved.changes.length, 1)
      assert.include(yield* fs.readFileString(projectFile), '"shared": "new"')
      assert.include(yield* fs.readFileString(projectFile), '"kept": "old"')

      const changed = yield* failureOf(fixture.config.write({ document: fixtureConfig({ kept: 'changed', shared: 'new' }), scope: 'project' }))
      assert.strictEqual(changed._tag, 'ConfigValueInvalid')
      assert.include(changed.message, 'house-fixture.kept cannot be set at the project scope')
      assert.include(changed.hint, 'drop --scope')
      assert.notInclude(changed.hint, '--scope profile')

      const unset = yield* fixture.config.unset({ key: 'house-fixture.kept', scope: 'project' })
      assert.strictEqual(unset.scope, 'project')
      assert.notInclude(yield* fs.readFileString(projectFile), '"kept"')
      const setAgain = yield* failureOf(fixture.config.set({ key: 'house-fixture.kept', value: 'x', scope: 'project' }))
      assert.strictEqual(setAgain._tag, 'ConfigScopeRefused')
    }),
  )

  live('config.write refuses a whole project document that adds it, and the installation layer still holds it', () =>
    Effect.gen(function* () {
      const fixture = yield* setup()
      const refused = yield* failureOf(fixture.config.write({ document: fixtureConfig({ kept: 'x' }), scope: 'project' }))
      assert.strictEqual(refused._tag, 'ConfigValueInvalid')
      assert.include(refused.message, 'house-fixture.kept cannot be set at the project scope')
      assert.include(refused.hint, 'drop --scope')
      assert.notInclude(refused.hint, '--scope profile')

      const written = yield* fixture.config.write({ document: fixtureConfig({ kept: 'installed' }), scope: 'installation' })
      assert.strictEqual(written.changes.length, 1)
    }),
  )

  live('config.set writes it in a person’s own profile, and config.get names that layer and never the project', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const fixture = yield* setup({
        installation: { profile: { default: 'mine' } },
        project: fixtureConfig({ kept: 'project', shared: 'project' }),
        homeProfiles: [profileDoc('mine')],
      })
      const saved = yield* fixture.config.set({ key: 'house-fixture.kept', value: 'from-profile', scope: 'profile' })
      assert.strictEqual(saved.value, 'from-profile')
      assert.include(yield* fs.readFileString(path.join(fixture.home, 'profiles', 'mine.json')), '"kept": "from-profile"')

      const read = yield* fixture.config.get({ key: 'house-fixture.kept' })
      const setting = read.settings[0] ?? assert.fail('no house-fixture.kept setting')
      assert.strictEqual(setting.value, 'from-profile')
      assert.strictEqual(setting.source, 'profile')
      assert.deepStrictEqual(
        setting.layers.map(layer => layer.source),
        ['profile'],
        'a project document is never a candidate for a home-only field',
      )
      const shared = yield* fixture.config.get({ key: 'house-fixture.shared' })
      assert.strictEqual(shared.settings[0]?.source, 'project')
      const atProject = yield* failureOf(fixture.config.set({ key: 'house-fixture.kept', value: 'x', scope: 'project' }))
      assert.include(atProject.hint, '--scope profile')
    }),
  )

  live('a profile imported into the project is refused, the same profile in the home is accepted, and create from current refuses too', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const fixture = yield* setup({ installation: fixtureConfig({ kept: 'installation' }) })
      const document = profileDoc('shared', fixtureConfig({ kept: 'x' }))
      const refused = yield* failureOf(fixture.profiles.import({ document, place: 'project', apply: true, confirm: true }))
      assert.strictEqual(refused._tag, 'ProfileRefused')
      assert.include(refused.message, 'cannot carry a setting only the installation or a person')
      assert.include(refused.message, 'config.plugins.builtin.house-fixture.config.kept')

      const accepted = yield* fixture.profiles.import({ document: profileDoc('mine', fixtureConfig({ kept: 'x' })), place: 'home', apply: true, confirm: true })
      assert.isTrue(accepted.applied)

      const created = yield* failureOf(fixture.profiles.create({ name: 'tried', place: 'project', fromCurrent: true }))
      assert.strictEqual(created._tag, 'ProfileRefused')
      assert.include(created.message, 'config.plugins.builtin.house-fixture.config.kept')

      const copied = yield* setup({
        installation: fixtureConfig({ kept: 'person', shared: 'installation' }),
        project: fixtureConfig({ kept: 'project', shared: 'project' }),
      })
      yield* copied.profiles.create({ name: 'copied', place: 'home', fromCurrent: true })
      const text = yield* fs.readFileString(path.join(copied.home, 'profiles', 'copied.json'))
      assert.include(text, '"kept": "person"')
      assert.notInclude(text, '"kept": "project"')
    }),
  )

  live('copy settings never writes a home-only field into a thread', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-home-copy-' })
      const home = path.join(root, 'home')
      const store = yield* ConfigStores.file({ home, dataDir: path.join(home, 'data') })
      yield* store.write({ scope: 'thread', thread: 'from' }, { plugins: { builtin: { 'house-fixture': { config: { kept: 'legacy' } } } } })
      yield* LiveConfigRules.copySettings({ from: 'from', to: 'copy', store, catalog: [houseFixture] })
      const copied = Option.getOrElse(yield* store.read({ scope: 'thread', thread: 'copy' }), (): Record<string, Schema.Json> => ({}))
      assert.notInclude(JSON.stringify(copied), 'kept')

      const refused = yield* failureOf(
        LiveConfigRules.copySettings({ from: 'from', to: 'copy', settings: { 'house-fixture.kept': 'x' }, store, catalog: [houseFixture] }),
      )
      assert.strictEqual(refused._tag, 'ConfigStoreFailure')
      assert.include(refused.message, 'cannot be copied into a thread')
    }),
  )
})
