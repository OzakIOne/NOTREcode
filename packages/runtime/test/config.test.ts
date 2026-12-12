import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@maocode/kernel'
import { Effect, Exit, Layer, Option } from 'effect'
import { builtinPlugins, exposureOf, InvalidConfig, loadConfig, local, mergeConfig, runtimeInfo } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

const join = (...segments: ReadonlyArray<string>) => segments.join('/')
const resolve = (base: string, target: string) => (target.startsWith('/') ? target : `${base}/${target}`)

const failure = <A, E>(exit: Exit.Exit<A, E>) => {
  if (Exit.isSuccess(exit)) return assert.fail('expected a failure')
  const error = exit.cause.reasons.find(reason => reason._tag === 'Fail')
  return error?._tag === 'Fail' ? error.error : assert.fail(`expected a typed failure, got ${String(exit.cause)}`)
}

const expectInvalid = (error: unknown) => {
  assert.instanceOf(error, InvalidConfig)
  return error
}

describe('config merge', () => {
  it('the project overrides normal settings, cannot lower approvals and keeps the default plugin directories', () => {
    const merged = mergeConfig({
      home: '/h',
      project: '/p',
      join,
      resolve,
      installation: {
        participant: { id: 'me', kind: 'human' },
        dataDir: 'state',
        plugins: {
          load: 'watch',
          directories: ['/shared/plugins'],
          builtin: { tracing: { enabled: true }, budgets: { enabled: true, config: { operations: ['a'], budgets: [] } } },
        },
        approvals: { mode: 'auto-edit' },
        server: { port: 9000 },
      },
      projectFile: {
        plugins: {
          load: 'once',
          directories: ['tools/plugins'],
          builtin: { tracing: { enabled: false }, budgets: { config: { operations: ['b'], budgets: [] } } },
        },
        approvals: { mode: 'full-auto' },
      },
    })
    assert.strictEqual(merged.plugins.load, 'once')
    assert.deepStrictEqual(merged.plugins.builtin, {
      tracing: { enabled: false },
      budgets: { enabled: true, config: { operations: ['b'], budgets: [] } },
    })
    assert.deepStrictEqual(
      merged.plugins.sources.map(source => source.directory),
      ['/h/plugins', '/p/.maocode/plugins', '/shared/plugins', '/p/tools/plugins'],
    )
    assert.strictEqual(merged.approvals.mode, 'auto-edit', 'a project cannot loosen approvals')
    assert.deepStrictEqual(merged.participant, { id: 'me', kind: 'human' }, 'the installation decides who local calls run as')
    assert.strictEqual(
      mergeConfig({ home: '/h', project: null, join, resolve, installation: { approvals: { mode: 'full-auto' } }, projectFile: { approvals: { mode: 'ask' } } })
        .approvals.mode,
      'ask',
    )
    assert.deepStrictEqual([merged.dataDir, merged.sqlite, merged.server.port, merged.server.host], ['/h/state', '/h/state/maocode.sqlite', 9000, '127.0.0.1'])
  })

  it.effect('defaults with no files: home from NOTRECODE_HOME, else $HOME/.maocode', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const explicit = yield* loadConfig({ project: dirs.project }).pipe(Effect.provide(environment({ NOTRECODE_HOME: dirs.home })))
      assert.deepInclude(explicit, { home: dirs.home, project: dirs.project, dataDir: `${dirs.home}/data`, sqlite: `${dirs.home}/data/maocode.sqlite` })
      // `server.restartReadyMs` says how long `mao serve --restart` waits for the next server: 2 minutes by default.
      assert.deepStrictEqual(explicit.server, { host: '127.0.0.1', port: 7340, tokens: [], expose: ['@default'], restartReadyMs: 120_000 })
      assert.deepStrictEqual(explicit.participant, { id: 'local', kind: 'human' }, 'the default identity of local calls')
      assert.deepStrictEqual([explicit.plugins.load, explicit.approvals.mode], ['watch', 'ask'])
      const fallback = yield* loadConfig({ project: null }).pipe(Effect.provide(environment({ HOME: dirs.project })))
      assert.strictEqual(fallback.home, `${dirs.project}/.maocode`)
      const error = expectInvalid(failure(yield* Effect.exit(loadConfig({ project: null }).pipe(Effect.provide(environment({}))))))
      assert.include(error.message, 'Set NOTRECODE_HOME')
    }).pipe(Effect.provide(platform)),
  )

  it.effect('decode errors name the file, the key and how to recover', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const env = environment({ NOTRECODE_HOME: dirs.home })
      const load = Effect.exit(loadConfig({ project: dirs.project }).pipe(Effect.provide(env)))

      yield* dirs.writeText(dirs.installationFile, '{ "server": ')
      const syntax = expectInvalid(failure(yield* load))
      assert.deepInclude(syntax, { file: dirs.installationFile, hint: 'Fix the JSON syntax, or move the file away to start from defaults.' })

      yield* dirs.writeJson(dirs.installationFile, { server: { port: 'eighty' }, colour: 'blue' })
      const shape = expectInvalid(failure(yield* load))
      assert.include(shape.message, 'port')
      assert.include(shape.message, 'colour', 'unknown keys are errors, not silently ignored')
      assert.include(shape.message, 'runtime README lists every setting')

      yield* dirs.writeJson(dirs.installationFile, { server: { tokens: [{ token: 'hunter2', participant: { id: 'me', kind: 'human' } }] } })
      assert.include(expectInvalid(failure(yield* load)).message, 'secret:CLI_TOKEN', 'a literal token is refused with the reference form to use')

      yield* dirs.writeJson(dirs.installationFile, {})
      yield* dirs.writeJson(dirs.projectFile, { participant: { id: 'me', kind: 'human' }, server: { port: 1 }, secrets: { X: 'Y' } })
      const misplaced = expectInvalid(failure(yield* load))
      assert.strictEqual(misplaced.file, dirs.projectFile)
      assert.include(misplaced.message, 'participant, server, secrets cannot be set by a project')
      assert.include(misplaced.hint, `Move them to ${dirs.installationFile}`)
    }).pipe(Effect.provide(platform)),
  )

  it.effect('fleet.compute names only providers that can provision', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const env = environment({ NOTRECODE_HOME: dirs.home })
      yield* dirs.writeJson(dirs.installationFile, { fleet: { compute: { boatdev: { enabled: true } } } })
      const refused = expectInvalid(failure(yield* Effect.exit(loadConfig({ project: dirs.project }).pipe(Effect.provide(env)))))
      assert.include(refused.message, 'boatdev')
    }).pipe(Effect.provide(platform)),
  )

  it.effect('fleet and federation are installation settings: defaults, project rejection and a reachable federated address', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const env = environment({ NOTRECODE_HOME: dirs.home })
      const load = loadConfig({ project: dirs.project }).pipe(Effect.provide(env))

      const defaults = yield* load
      assert.deepStrictEqual(defaults.fleet, {
        enabled: false,
        listen: { host: '127.0.0.1', port: 0 },
        leaseTtlMs: 10_000,
        heartbeatMs: 1_000,
        commandTimeoutMs: 120_000,
      })
      assert.deepStrictEqual(defaults.federation, { enabled: false, publicUrl: null, peerTimeoutMs: 10_000 })

      yield* dirs.writeJson(dirs.installationFile, {
        server: { port: 7100 },
        fleet: { enabled: true, listen: { port: 7101 }, leaseTtlMs: 500, heartbeatMs: 50, commandTimeoutMs: 900_000 },
        federation: { enabled: true, publicUrl: 'http://127.0.0.1:7100' },
      })
      const configured = yield* load
      assert.deepStrictEqual(configured.fleet, {
        enabled: true,
        listen: { host: '127.0.0.1', port: 7101 },
        leaseTtlMs: 500,
        heartbeatMs: 50,
        commandTimeoutMs: 900_000,
      })
      assert.deepStrictEqual(configured.federation, { enabled: true, publicUrl: 'http://127.0.0.1:7100', peerTimeoutMs: 10_000 })

      yield* dirs.writeJson(dirs.projectFile, { federation: { enabled: true } })
      const misplaced = expectInvalid(failure(yield* Effect.exit(load)))
      assert.include(misplaced.message, 'federation cannot be set by a project')

      yield* dirs.writeJson(dirs.projectFile, {})
      yield* dirs.writeJson(dirs.installationFile, { server: { port: 0 }, federation: { enabled: true } })
      const unreachable = expectInvalid(failure(yield* Effect.exit(load)))
      assert.include(unreachable.message, 'federation.enabled needs a fixed, reachable address')
      assert.include(unreachable.hint, 'federation.publicUrl')
    }).pipe(Effect.provide(platform)),
  )

  it.effect('trust is an installation setting: defaults, values and a project file that tries to set it', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const load = loadConfig({ project: dirs.project }).pipe(Effect.provide(environment({ NOTRECODE_HOME: dirs.home })))
      assert.deepStrictEqual((yield* load).trust, { default: 'ask', reaskOnChange: true })

      yield* dirs.writeJson(dirs.installationFile, { trust: { default: 'trusted', reaskOnChange: false } })
      assert.deepStrictEqual((yield* load).trust, { default: 'trusted', reaskOnChange: false })

      yield* dirs.writeJson(dirs.projectFile, { trust: { default: 'ask' } })
      const misplaced = expectInvalid(failure(yield* Effect.exit(load)))
      assert.include(misplaced.message, 'trust cannot be set by a project')
      assert.include(misplaced.hint, `Move them to ${dirs.installationFile}`)
    }).pipe(Effect.provide(platform)),
  )

  it.effect('built-in plugin config is decoded at boot: unknown ids and invalid configs fail before anything opens', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const boot = Effect.exit(
        Effect.scoped(Layer.build(local({ project: dirs.project, pluginLoad: 'off' }).pipe(Layer.provide(environment({ NOTRECODE_HOME: dirs.home }))))),
      )

      yield* dirs.writeJson(dirs.installationFile, { plugins: { builtin: { telemetry: { enabled: true } } } })
      const unknown = expectInvalid(failure(yield* boot))
      assert.include(unknown.message, 'unknown plugins: telemetry')
      assert.include(unknown.hint, builtinPlugins.map(entry => entry.id).join(', '))

      yield* dirs.writeJson(dirs.installationFile, { plugins: { builtin: { budgets: { enabled: true, config: { budgets: [{ id: 'daily' }] } } } } })
      const invalid = expectInvalid(failure(yield* boot))
      assert.include(invalid.message, 'plugins.builtin.budgets.config is invalid')
      assert.include(invalid.message, 'scope')
      assert.include(invalid.hint, 'mao plugins configure budgets')
    }).pipe(Effect.provide(platform)),
  )

  // Two boots: each builds the local runtime on a scratch home (SQLite, the config stores, the migration sweep).
  it.live(
    'the integration queue is opt-in: absent by default, loaded and callable once the installation enables it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const boot = Effect.gen(function* () {
          const kernel = yield* Kernel
          return {
            ids: (yield* kernel.invoke(runtimeInfo, {})).plugins.builtin,
            listing: yield* Effect.option(kernel.operation('integrations.list')),
          }
        }).pipe(Effect.provide(local({ project: dirs.project, pluginLoad: 'off' }).pipe(Layer.provide(environment({ NOTRECODE_HOME: dirs.home })))))

        const off = yield* boot
        assert.notInclude(off.ids, 'integration-queue')
        assert.isTrue(Option.isNone(off.listing), 'its operations are unregistered while the entry is off')

        yield* dirs.writeJson(dirs.installationFile, { plugins: { builtin: { 'integration-queue': { enabled: true } } } })
        const on = yield* boot
        assert.include(on.ids, 'integration-queue')
        assert.isTrue(Option.isSome(on.listing), 'enabling the entry loads the plugin and its operations')
      }).pipe(Effect.provide(platform)),
    30_000,
  )
})

describe('exposure groups', () => {
  it('a client token gets plugin installs and reverts only through @admin', () => {
    const plain = exposureOf(['@default'])
    assert.include(plain, 'plugins.list')
    assert.notInclude(plain, 'plugins.install')
    assert.notInclude(plain, 'plugins.revert')
    const admin = exposureOf(['@default', '@admin'])
    assert.includeMembers(admin, ['plugins.install', 'plugins.remove', 'plugins.revert', 'packs.install'])
  })

  it('@ui adds what a full client needs; @tools is resolved by the server, never an operation id', () => {
    const ui = exposureOf(['@default', '@ui', '@tools'])
    assert.includeMembers(ui, ['agent.run', 'agent.steer', 'agent.interrupt', 'agent.events', 'agents.list', 'models.list', 'tools.list', 'threads.search'])
    assert.notInclude(ui, '@ui')
    assert.notInclude(ui, '@tools')
    assert.notInclude(exposureOf(['@default']), 'agent.run')
    assert.deepStrictEqual(exposureOf(['@ui', 'agents.list']), exposureOf(['@ui']))
  })

  it('@tools alone expands to nothing here: its ids are the generation’s, so the server and the relay resolve them', () => {
    // Static expansion cannot know what `tools.list` offers: the server profile resolves it through `tools.ids` and the
    // relay does the same for a device that asked for `@tools` (`plugins/relay/src/plugin.ts`). Elsewhere, nothing.
    assert.deepStrictEqual(exposureOf(['@tools']), [])
    assert.deepStrictEqual(exposureOf(['@tools', 'tools.list']), ['tools.list'])
  })

  it('models.catalog.refresh is admin-only: a @default or @ui client reads the catalog but never refreshes it', () => {
    // It fetches over the network and writes the rows every client then reads: the local owner (in-process CLI) and an
    // @admin token may run it; a @default token or a paired device asking for @default/@ui is refused.
    assert.notInclude(exposureOf(['@default']), 'models.catalog.refresh')
    assert.notInclude(exposureOf(['@default', '@ui']), 'models.catalog.refresh')
    assert.include(exposureOf(['@admin']), 'models.catalog.refresh')
    assert.include(exposureOf(['@default', '@ui']), 'models.limits')
  })
})
