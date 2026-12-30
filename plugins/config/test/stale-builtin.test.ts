import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { distributionBuiltins } from '@notrecode/runtime'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { withConfigBuiltin } from '../src/builtin.ts'
import { ConfigHistory } from '../src/history.ts'
import { ConfigStores, ConfigValueInvalid, makeConfigService, SettingsCatalog } from '../src/index.ts'

/** The distribution's built-in entries, as the config plugin registers them. */
const builtinPlugins = await Effect.runPromise(distributionBuiltins().pipe(Effect.provide(NodeServices.layer)))
const registry = SettingsCatalog.make({ builtins: withConfigBuiltin(builtinPlugins) })

/** The `plugins.builtin` map of a saved document: each id to whatever entry it holds. */
const BuiltinMap = Schema.Record(Schema.String, Schema.Json)

/** The installation file, as far as these tests read it. */
const InstallationFile = Schema.Struct({
  server: Schema.optional(Schema.Struct({ port: Schema.optional(Schema.Number) })),
  plugins: Schema.optional(Schema.Struct({ builtin: Schema.optional(BuiltinMap) })),
})

/** A saved profile file: its own document is under `config`, the profile it extends beside it. */
const ProfileFile = Schema.Struct({
  extends: Schema.optional(Schema.String),
  config: Schema.optional(Schema.Struct({ plugins: Schema.optional(Schema.Struct({ builtin: Schema.optional(BuiltinMap) })) })),
})

const JsonFile = <S extends Schema.Top>(schema: S) => Schema.fromJsonString(schema)

/**
 * An installation home with `installation` written as its config.json, profile files under `profiles/`, and the service
 * over it. `env` is what the process sees: `NOTRECODE_PROFILE` makes one profile the active one, as `--profile` does.
 */
const setup = (
  installation: Schema.Json,
  options: { readonly profiles?: Readonly<Record<string, Schema.Json>>; readonly env?: Readonly<Record<string, string>> } = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-stale-builtin-' })
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    yield* fs.makeDirectory(path.join(project, '.notrecode'), { recursive: true })
    yield* fs.makeDirectory(path.join(home, 'profiles'), { recursive: true })
    const file = path.join(home, 'config.json')
    yield* fs.writeFileString(file, JSON.stringify(installation))
    for (const [name, document] of Object.entries(options.profiles ?? {}))
      yield* fs.writeFileString(path.join(home, 'profiles', `${name}.json`), JSON.stringify(document))
    const store = yield* ConfigStores.file({ home, dataDir: path.join(home, 'data') })
    const service = yield* makeConfigService({
      registry,
      store,
      project,
      projectActive: () => Effect.succeed(true),
      env: (name: string) => options.env?.[name],
      secretExists: () => Effect.succeed(false),
      installedPlugins: Effect.succeed(null),
      installedGrants: Effect.succeed(null),
      history: yield* ConfigHistory.file(path.join(home, 'data', 'config-history.json')),
      home,
    })
    const readFile = Effect.flatMap(fs.readFileString(file), text => Schema.decodeUnknownEffect(JsonFile(InstallationFile))(text))
    /** A saved profile's file, decoded as far as these tests read it. */
    const readProfile = (name: string) =>
      Effect.flatMap(fs.readFileString(path.join(home, 'profiles', `${name}.json`)), text => Schema.decodeUnknownEffect(JsonFile(ProfileFile))(text))

    return { service, readFile, readProfile, home }
  })

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | import('effect').Scope.Scope>) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)))

describe('a leftover built-in entry for a plugin this build does not have', () => {
  live('another setting saves while the file still names the removed plugin, and that entry can be unset', () =>
    Effect.gen(function* () {
      const target = yield* setup({ plugins: { builtin: { 'gone-plugin': { enabled: true } } } })

      yield* target.service.set({ key: 'server.port', value: 8080, scope: 'installation' })
      const saved = yield* target.readFile
      assert.strictEqual(saved.server?.port, 8080)
      assert.deepStrictEqual(saved.plugins?.builtin, { 'gone-plugin': { enabled: true } })

      const removed = yield* target.service.unset({ key: 'plugins.builtin.gone-plugin', scope: 'installation' })
      assert.strictEqual(removed.previous !== null, true)
      const after = yield* target.readFile
      assert.isUndefined(after.plugins?.builtin?.['gone-plugin'])
    }),
  )

  live('a new entry for an id this build does not have is refused, and the refusal names the id', () =>
    Effect.gen(function* () {
      const target = yield* setup({})
      const refused = yield* Effect.flip(target.service.set({ key: 'plugins.builtin.gone-plugin', value: { enabled: true }, scope: 'installation' }))
      assert.instanceOf(refused, ConfigValueInvalid)
      assert.include(refused.message, 'plugins.builtin names an unknown plugin: gone-plugin')
      assert.isFalse(JSON.stringify(yield* target.readFile).includes('gone-plugin'))
    }),
  )

  live('the active profile: its leftover id is removed by the command the warning prints (--scope profile)', () =>
    Effect.gen(function* () {
      const target = yield* setup(
        {},
        {
          env: { NOTRECODE_PROFILE: 'work' },
          profiles: { work: { format: 'notrecode.profile', version: 1, name: 'work', config: { plugins: { builtin: { 'gone-plugin': { enabled: true } } } } } },
        },
      )
      const before = yield* target.readProfile('work')
      assert.deepStrictEqual(before.config?.plugins?.builtin, { 'gone-plugin': { enabled: true } })

      yield* target.service.unset({ key: 'plugins.builtin.gone-plugin', scope: 'profile' })
      const after = yield* target.readProfile('work')
      assert.isUndefined(after.config?.plugins?.builtin?.['gone-plugin'], 'the active profile no longer names the removed plugin')
    }),
  )

  live('a base profile the active one extends: the command the warning prints (--profile base --scope profile) removes the id from that base', () =>
    Effect.gen(function* () {
      // The printed command is `notre --profile base config unset … --scope profile`: `--profile` makes base the active profile.
      const target = yield* setup(
        {},
        {
          env: { NOTRECODE_PROFILE: 'base' },
          profiles: {
            base: { format: 'notrecode.profile', version: 1, name: 'base', config: { plugins: { builtin: { budget: { enabled: true } } } } },
            work: { format: 'notrecode.profile', version: 1, name: 'work', extends: 'base' },
          },
        },
      )
      yield* target.service.unset({ key: 'plugins.builtin.budget', scope: 'profile' })
      const base = yield* target.readProfile('base')
      assert.isUndefined(base.config?.plugins?.builtin?.['budget'], 'the base profile file no longer names budget')
      const work = yield* target.readProfile('work')
      assert.strictEqual(work.extends, 'base', 'the profile that extends it is untouched')
    }),
  )
})
