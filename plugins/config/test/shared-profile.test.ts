import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { ConfigLayers, UserProfileFile, UserProfiles, distributionBuiltins } from '@notrecode/runtime'
import { ConfigProvider, Effect, FileSystem, Path, type Scope } from 'effect'
import { withConfigBuiltin } from '../src/builtin.ts'
import { ConfigStores, makeConfigService, SettingsCatalog } from '../src/index.ts'
import { makeProfileService } from '../src/profiles.ts'

/** The distribution's built-in entries, the runtime's and those its plugin packages carry. */
const builtinPlugins = await Effect.runPromise(distributionBuiltins().pipe(Effect.provide(NodeServices.layer)))

const builtins = withConfigBuiltin(builtinPlugins)
const registry = SettingsCatalog.make({ builtins })

const profile = (name: string, rest: Omit<UserProfileFile, 'format' | 'version' | 'name'> = {}): UserProfileFile => ({
  format: 'notrecode.profile',
  version: 1,
  name,
  ...rest,
})

interface Fixture {
  readonly installation?: object
  readonly project?: object
  readonly trusted?: boolean
  readonly env?: Readonly<Record<string, string>>
  readonly homeProfiles?: ReadonlyArray<UserProfileFile>
  readonly projectProfiles?: ReadonlyArray<UserProfileFile>
}

/** A home and a project on disk with their config files and profiles, and the config and profile services over them. */
const setup = (fixture: Fixture = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-shared-profile-' })
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    yield* fs.makeDirectory(path.join(home, 'profiles'), { recursive: true })
    yield* fs.makeDirectory(path.join(project, '.notrecode', 'profiles'), { recursive: true })
    if (fixture.installation !== undefined) yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify(fixture.installation, null, 2))
    if (fixture.project !== undefined) yield* fs.writeFileString(path.join(project, '.notrecode', 'config.json'), JSON.stringify(fixture.project, null, 2))
    for (const each of fixture.homeProfiles ?? []) yield* fs.writeFileString(path.join(home, 'profiles', `${each.name}.json`), JSON.stringify(each, null, 2))
    for (const each of fixture.projectProfiles ?? [])
      yield* fs.writeFileString(path.join(project, '.notrecode', 'profiles', `${each.name}.json`), JSON.stringify(each, null, 2))
    const store = yield* ConfigStores.file({ home, dataDir: path.join(home, 'data') })
    const options = {
      registry,
      store,
      project,
      projectActive: () => Effect.succeed(fixture.trusted ?? true),
      env: (name: string) => fixture.env?.[name],
    }
    const config = yield* makeConfigService({ ...options, secretExists: () => Effect.succeed(false), installedPlugins: Effect.succeed(null) })

    const profiles = makeProfileService({ ...options, config, packs: Effect.succeed(null) })
    /** The runtime's own boot merge for this home and project (what `local` loads). */
    const boot = (env: Readonly<Record<string, string>> = {}) =>
      ConfigLayers.load({ project, includeProject: fixture.trusted ?? true, store, homeSettings: registry.homeSettings }).pipe(
        Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home, ...fixture.env, ...env } })),
      )
    return { config, profiles, boot, home, project, store }
  })

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), timeout)

/** The recovery hint of a boot failure (a config read error carries none). */
const hintOf = (error: { readonly _tag: string }) => ('hint' in error && typeof error.hint === 'string' ? error.hint : '')

describe('a shared profile never chooses a model or names a machine path', () => {
  live('a committed profile that chooses a model for an agent is refused at boot', () =>
    Effect.gen(function* () {
      const withModel = { plugins: { builtin: { 'agent-loop': { config: { agents: [{ id: 'rev', model: 'anthropic/claude-sonnet-4-5' }] } } } } }
      const committed = yield* setup({ projectProfiles: [profile('mine', { config: withModel })] })
      const refused = yield* Effect.flip(committed.boot({ NOTRECODE_PROFILE: 'mine' }))
      assert.include(refused.message, 'chooses a model at config.plugins.builtin.agent-loop.config.agents.0.model')
      assert.include(hintOf(refused), '<home>/profiles/mine.json')
    }),
  )

  live('a committed profile that sets the models config is refused at boot', () =>
    Effect.gen(function* () {
      const withModels = { plugins: { builtin: { models: { config: { defaultModel: 'deepseek/deepseek-flash' } } } } }
      const committed = yield* setup({ projectProfiles: [profile('mine', { config: withModels })] })
      const refused = yield* Effect.flip(committed.boot({ NOTRECODE_PROFILE: 'mine' }))
      assert.include(refused.message, 'chooses a model at config.plugins.builtin.models.config.defaultModel')
    }),
  )

  live('a committed profile that names a machine path is refused at boot; a path inside the project boots', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const sandbox = (allowWrite: ReadonlyArray<string>) => ({ plugins: { builtin: { tools: { config: { sandbox: { allowWrite } } } } } })
      const committed = yield* setup({ projectProfiles: [profile('mine', { config: sandbox(['/tmp/cache']) })] })
      const refused = yield* Effect.flip(committed.boot({ NOTRECODE_PROFILE: 'mine' }))
      assert.include(refused.message, 'names a machine path at config.plugins.builtin.tools.config.sandbox.allowWrite.0 (/tmp/cache)')
      assert.include(hintOf(refused), '<home>/profiles/mine.json')

      // A path inside the repository is shared by everyone who has the repository: it is not one machine's file.
      const inside = yield* setup({})
      const shared = path.join(inside.project, 'build')
      yield* fs.writeFileString(
        path.join(inside.project, '.notrecode', 'profiles', 'mine.json'),
        JSON.stringify(profile('mine', { config: sandbox([shared]) }), null, 2),
      )
      const booted = (yield* inside.boot({ NOTRECODE_PROFILE: 'mine' })).config
      assert.deepStrictEqual(booted.plugins.builtin['tools']?.config, { sandbox: { allowWrite: [shared] } })
    }),
  )

  live("the same model setting in the person's own profile boots and applies", () =>
    Effect.gen(function* () {
      const withModel = { plugins: { builtin: { 'agent-loop': { config: { agents: [{ id: 'rev', model: 'anthropic/claude-sonnet-4-5' }] } } } } }
      const home = yield* setup({ homeProfiles: [profile('mine', { config: withModel })] })
      const booted = (yield* home.boot({ NOTRECODE_PROFILE: 'mine' })).config
      assert.strictEqual(booted.profile?.source, 'home')
      assert.deepStrictEqual(booted.plugins.builtin['agent-loop']?.config, { agents: [{ id: 'rev', model: 'anthropic/claude-sonnet-4-5' }] })
    }),
  )

  live('importing a profile that chooses a model into the project is refused, and nothing is written', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const fixture = yield* setup({})
      const withModel = { plugins: { builtin: { 'agent-loop': { config: { agents: [{ id: 'rev', model: 'anthropic/claude-sonnet-4-5' }] } } } } }
      const refused = yield* Effect.flip(
        fixture.profiles.import({ document: profile('shared', { config: withModel }), place: 'project', apply: true, confirm: true }),
      )
      assert.strictEqual(refused._tag, 'ProfileRefused')
      assert.include(refused.message, 'cannot choose a model (config.plugins.builtin.agent-loop.config.agents.0.model)')
      assert.isFalse(yield* fs.exists(path.join(fixture.project, '.notrecode', 'profiles', 'shared.json')))
    }),
  )

  it('reports a secret reference before a model choice: one problem, the first in the document', () => {
    const document = profile('mine', {
      config: {
        plugins: {
          builtin: {
            models: { config: { accounts: [{ id: 'work', key: 'secret:WORK_KEY' }], defaultModel: 'deepseek/deepseek-flash' } },
          },
        },
      },
    })
    assert.deepStrictEqual(UserProfiles.sharedProblem({ document, project: '/repo', homeSettings: new Map() }), {
      kind: 'secret',
      path: 'config.plugins.builtin.models.config.accounts.0.key',
      value: null,
    })
  })
})
