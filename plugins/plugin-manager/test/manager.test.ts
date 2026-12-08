import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { definePlugin, Kernel } from '@maocode/kernel'
import { builtin } from '@maocode/runtime'
import { toolsList } from '@maocode/mcp/contracts'
import { Effect, FileSystem, Path, Schema } from 'effect'
import {
  Lockfile,
  onboardingPlace,
  onboardingSkip,
  onboardingStatus,
  operations,
  packsExport,
  packsInstall,
  packsList,
  pluginsConfigure,
  pluginsDisable,
  pluginsEnable,
  pluginsInfo,
  pluginsAllowNetwork,
  pluginsInstall,
  pluginsIsolation,
  pluginsList,
  pluginsRemove,
  pluginsSync,
} from '../src/contracts.ts'
import { managerBuiltins, scratch, session, writeGreeter } from './harness.ts'

const registered = Effect.flatMap(Effect.service(Kernel), kernel => Effect.map(kernel.operations, operations => operations.map(operation => operation.id)))
const greet = (name: string) => Effect.flatMap(Effect.service(Kernel), kernel => kernel.invokeEncoded('greet.say', { name }))
const failureTag = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) => Effect.flip(effect).pipe(Effect.map(error => error._tag))

/**
 * Installs the fixture plugin, trusted by default, as the other suites do: these tests claim the manager's plumbing, not
 * the isolation tier (which has its own tests). Untrusted, the plugin loads in an isolated child, and a GitHub runner
 * cannot create the network namespace that child needs (`unshare` fails: unprivileged user namespaces are restricted), so
 * the install fails there while passing on macOS and Linux; the network-sandbox step is the one test that installs
 * untrusted, from the unenforced config such a machine is already in. The failure is printed in full: its message and
 * hint are the only text that says why (a shim that never got written, an isolated child that never started), and a bare
 * rethrow buries them in the effect runtime's frames.
 */
const installFixture = (source: string, options: { readonly enable?: boolean; readonly grant?: ReadonlyArray<string> } = {}) =>
  Effect.flatMap(Effect.service(Kernel), kernel => {
    const grant = options.grant ?? ['trusted']
    const installed =
      options.enable === undefined ? kernel.invoke(pluginsInstall, { source, grant }) : kernel.invoke(pluginsInstall, { source, grant, enable: options.enable })
    return installed.pipe(Effect.catch(error => Effect.die(new Error(`plugins.install failed: ${error.message}\nhint: ${error.hint}`))))
  })

const readJson = (file: string) => Effect.flatMap(Effect.service(FileSystem.FileSystem), fs => Effect.map(fs.readFileString(file), text => JSON.parse(text)))

// Each test boots a runtime (SQLite, built-ins, the plugin host) and imports plugin modules from disk: seconds, not milliseconds.
const boots = 30_000

describe('plugin manager', () => {
  it.live(
    'installs a local directory: lockfile, shim, config, live operation, list and info',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const source = path.join(dirs.sources, 'greeter')
        yield* writeGreeter({ directory: source })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const installed = yield* installFixture(source)
            assert.strictEqual(installed.id, 'greeter')
            assert.strictEqual(installed.version, '1.0.0')
            assert.deepStrictEqual(installed.lock.source, { _tag: 'Local', path: source })
            assert.match(installed.lock.integrity, /^sha256-[0-9a-f]{64}$/)
            assert.include(installed.generation.added, 'greeter')
            assert.deepStrictEqual(
              installed.onboarding.map(step => [step.id, step.status]),
              [['greeting', 'todo']],
            )
            assert.strictEqual(yield* greet('ada'), 'hello ada', 'the plugin serves in the same process, no restart')

            const lock = Schema.decodeUnknownSync(Lockfile)(yield* readJson(path.join(dirs.home, 'plugins.lock.json')))
            assert.strictEqual(lock.plugins['greeter']?.integrity, installed.lock.integrity)
            assert.isTrue(yield* fs.exists(path.join(dirs.home, 'plugins', 'greeter', 'greeter.plugin.ts')))
            assert.deepStrictEqual((yield* readJson(path.join(dirs.home, 'config.json'))).plugins.installed, { greeter: { enabled: true } })

            const listed = yield* kernel.invoke(pluginsList, {})
            const greeter = listed.find(plugin => plugin.id === 'greeter')
            assert.deepInclude(greeter, { kind: 'installed', status: 'enabled', version: '1.0.0', name: 'Greeter', configurable: true, onboarding: 1 })
            assert.deepStrictEqual(greeter?.exposes, ['greet.say'])
            assert.deepInclude(
              listed.find(plugin => plugin.id === 'threads'),
              { kind: 'builtin', status: 'enabled' },
            )
            assert.deepInclude(
              listed.find(plugin => plugin.id === 'tracing'),
              { kind: 'builtin', status: 'disabled' },
            )
            // `web` holds the theme and loads no plugin code: a neutral state, never `failed` with nothing loaded.
            assert.deepInclude(
              listed.find(plugin => plugin.id === 'web'),
              { kind: 'builtin', status: 'settings-only' },
            )
            assert.deepStrictEqual(listed.find(plugin => plugin.id === 'web')?.diagnostics, [])
            assert.deepStrictEqual(
              listed.filter(plugin => plugin.kind === 'builtin' && plugin.status === 'failed').map(plugin => plugin.id),
              [],
              'no built-in reads failed on a fresh boot',
            )
            assert.deepStrictEqual(
              (yield* kernel.invoke(pluginsList, { query: 'greets' })).map(plugin => plugin.id),
              ['greeter'],
            )
            const info = yield* kernel.invoke(pluginsInfo, { id: 'greeter' })
            assert.strictEqual(info.lock?.integrity, installed.lock.integrity)
            assert.deepStrictEqual(info.settings.installation, { enabled: true, config: null })
            assert.include(JSON.stringify(info.configSchema), '"greeting"')
          }),
        })
        // A new process serves the installed plugin from its lockfile and shim.
        assert.strictEqual(yield* session({ home: dirs.home, use: greet('bob') }), 'hello bob')
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'names onboarding for an already-installed source id',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const source = path.join(dirs.sources, 'greeter')
        yield* writeGreeter({ directory: source })
        yield* session({ home: dirs.home, use: installFixture(source) })
        // `mao plugins add greeter` where `greeter` is already installed: a bare id is no source, and the refusal names
        // the commands that act on what is there instead of the forms an install takes.
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const lockFile = path.join(dirs.home, 'plugins.lock.json')
            const lock = yield* fs.readFileString(lockFile)
            const generation = (yield* kernel.generation).id
            const installed = yield* Effect.flip(kernel.invoke(pluginsInstall, { source: 'greeter', grant: ['trusted'] }))
            assert.strictEqual(installed._tag, 'PluginOperationFailed')
            if (installed._tag !== 'PluginOperationFailed') return
            assert.strictEqual(installed.message, 'greeter is already installed')
            assert.strictEqual(installed.hint, 'Run mao plugins onboarding greeter to see its setup, or mao plugins update greeter to update it.')
            assert.strictEqual(yield* fs.readFileString(lockFile), lock, 'the lockfile keeps its bytes')
            assert.strictEqual((yield* kernel.generation).id, generation, 'nothing reloaded')
            // A bare word nobody installed is an npm name (`mao plugins add my-plugin`); one no package can be named keeps the
            // advice about the forms an install takes.
            const unknown = yield* Effect.flip(kernel.invoke(pluginsInstall, { source: 'No Such Plugin', grant: ['trusted'] }))
            assert.include(unknown.message, 'No Such Plugin is neither a directory, a git URL nor an npm package')
            // The id is read only after the directory check: a directory named `greeter` under the project is the source.
            const twin = path.join(dirs.project, 'greeter')
            yield* writeGreeter({ directory: twin })
            const local = yield* kernel.invoke(pluginsInstall, { source: 'greeter', grant: ['trusted'] })
            assert.deepStrictEqual(local.lock.source, { _tag: 'Local', path: twin })
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'a built-in whose plugin fails to set up reads failed, with the member and the next step in its diagnostics',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const broken = builtin({
          id: 'broken',
          description: 'A built-in whose plugin never sets up.',
          enabledByDefault: true,
          config: Schema.Struct({}),
          plugins: () => [
            definePlugin({
              id: 'broken',
              version: '1.0.0',
              setup: Effect.die('broken on purpose'),
            }),
          ],
        })
        yield* session({
          home: dirs.home,
          profile: { builtins: [...managerBuiltins, broken] },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const failed = (yield* kernel.invoke(pluginsList, {})).find(plugin => plugin.id === 'broken')
            assert.deepInclude(failed, { kind: 'builtin', status: 'failed' })
            const diagnostics = failed?.diagnostics.join('\n') ?? ''
            assert.include(diagnostics, 'broken is enabled but not serving', 'the diagnostic names the member that did not load')
            assert.include(diagnostics, 'broken on purpose', 'the generation diagnostic carries the reason')
            assert.include(diagnostics, 'mao plugins info broken', 'the diagnostic names the next step')
            assert.include(diagnostics, 'mao plugins disable broken')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'configure validates against the plugin Schema with paths and hints, then applies live',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const source = path.join(dirs.sources, 'greeter')
        yield* writeGreeter({ directory: source })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* installFixture(source)
            const invalid = yield* Effect.flip(kernel.invoke(pluginsConfigure, { id: 'greeter', config: { greeting: '', times: 9, extra: true } }))
            assert.strictEqual(invalid._tag, 'PluginConfigInvalid')
            if (invalid._tag !== 'PluginConfigInvalid') return
            assert.sameMembers(
              invalid.issues.map(issue => issue.path),
              ['greeting', 'times', 'extra'],
            )
            // The command the hint names has to show the Schema: `plugins info` prints `schema: mao plugins info <id> --json`.
            assert.include(invalid.hint, 'mao plugins info greeter --json')
            assert.include(invalid.hint, 'fix the reported keys')
            assert.strictEqual(yield* greet('ada'), 'hello ada', 'an invalid config changes nothing')
            // A step that is not done reports what its check saw, so setup names it when an action does not take effect.
            const pending = yield* kernel.invoke(onboardingStatus, { plugin: 'greeter' })
            assert.deepStrictEqual(pending.steps[0]?.observed, { operation: 'plugins.info', path: 'config.greeting', value: null })

            const builtin = yield* Effect.flip(kernel.invoke(pluginsConfigure, { id: 'runs', config: { pollIntervalMillis: 1 } }))
            assert.strictEqual(builtin._tag, 'PluginConfigInvalid')
            assert.include(builtin.message, 'pollIntervalMillis')
            assert.strictEqual(yield* failureTag(kernel.invoke(pluginsConfigure, { id: 'threads', config: { any: 1 } })), 'PluginConfigInvalid')

            const configured = yield* kernel.invoke(pluginsConfigure, { id: 'greeter', config: { greeting: 'hey' } })
            assert.deepStrictEqual(
              configured.files.map(change => change.change),
              ['plugins.installed.greeter.config = {"greeting":"hey"}'],
            )
            assert.strictEqual(yield* greet('ada'), 'hey ada', 'the new config serves without a restart')
            const steps = yield* kernel.invoke(onboardingStatus, { plugin: 'greeter' })
            assert.deepStrictEqual(steps, {
              complete: true,
              steps: [steps.steps[0] ?? assert.fail('a step')].map(step => ({ ...step, status: 'done' as const })),
            })
            assert.isUndefined(steps.steps[0]?.observed, 'a done step reports no value: there is nothing to fix')
            yield* kernel.invoke(pluginsConfigure, { id: 'greeter', config: null })
            assert.strictEqual(yield* greet('ada'), 'hello ada', 'null restores the defaults')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'a step marked firstRun: false is its plugin’s own setup: the first run never lists it, the plugin’s status does (owner round 37)',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const source = path.join(dirs.sources, 'greeter')
        yield* writeGreeter({ directory: source, firstRun: false })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* installFixture(source)
            const firstRun = yield* kernel.invoke(onboardingStatus, {})
            assert.notInclude(
              firstRun.steps.map(step => `${step.plugin}/${step.id}`),
              'greeter/greeting',
            )
            const own = yield* kernel.invoke(onboardingStatus, { plugin: 'greeter' })
            assert.deepStrictEqual(
              own.steps.map(step => [step.id, step.status]),
              [['greeting', 'todo']],
            )
            // It can still be skipped from where it is shown.
            assert.isTrue((yield* kernel.invoke(onboardingSkip, { plugin: 'greeter', id: 'greeting' })).skipped)
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'a plugin whose defaults are not a valid config needs one before it can be enabled',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const source = path.join(dirs.sources, 'greeter')
        yield* writeGreeter({ directory: source, requiresGreeting: true })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* installFixture(source, { enable: false })
            const refused = yield* Effect.flip(kernel.invoke(pluginsEnable, { id: 'greeter' }))
            assert.strictEqual(refused._tag, 'PluginConfigInvalid')
            if (refused._tag !== 'PluginConfigInvalid') return
            assert.include(refused.message, 'greeter needs a config before it can be enabled')
            assert.deepStrictEqual(
              refused.issues.map(issue => issue.path),
              ['greeting'],
            )
            assert.include(refused.hint, 'mao plugins configure greeter')
            assert.notInclude(yield* registered, 'greet.say', 'a refused enable changes nothing')

            yield* kernel.invoke(pluginsConfigure, { id: 'greeter', config: { greeting: 'hey' } })
            yield* kernel.invoke(pluginsEnable, { id: 'greeter' })
            assert.strictEqual(yield* greet('ada'), 'hey ada', 'configured first, it enables and serves')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'enable and disable apply live, per scope, with requirement checks that say how to fix them',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const source = path.join(dirs.sources, 'greeter')
        yield* writeGreeter({ directory: source })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* installFixture(source)
            const disabled = yield* kernel.invoke(pluginsDisable, { id: 'greeter' })
            assert.include(disabled.generation.removed, 'greeter')
            assert.notInclude(yield* registered, 'greet.say')
            assert.deepInclude(
              (yield* kernel.invoke(pluginsList, {})).find(plugin => plugin.id === 'greeter'),
              { status: 'disabled' },
            )
            yield* kernel.invoke(pluginsEnable, { id: 'greeter' })
            assert.include(yield* registered, 'greet.say')

            assert.include(yield* registered, 'inbox.list')
            const inboxOff = yield* kernel.invoke(pluginsDisable, { id: 'inbox' })
            assert.deepStrictEqual(
              inboxOff.files.map(change => change.change),
              ['plugins.builtin.inbox.enabled = false'],
            )
            assert.notInclude(yield* registered, 'inbox.list')
            yield* kernel.invoke(pluginsEnable, { id: 'inbox' })
            assert.include(yield* registered, 'inbox.list')

            // budgets requires usage: disabling usage first makes enabling budgets explain the fix.
            yield* kernel.invoke(pluginsDisable, { id: 'usage' })
            const missing = yield* Effect.flip(kernel.invoke(pluginsEnable, { id: 'budgets' }))
            assert.strictEqual(missing._tag, 'PluginRequirementsMissing')
            if (missing._tag !== 'PluginRequirementsMissing') return
            assert.deepStrictEqual(missing.missing, [{ kind: 'plugin', id: 'usage', fix: 'enable it: mao plugins enable usage' }])
            yield* kernel.invoke(pluginsEnable, { id: 'usage' })
            yield* kernel.invoke(pluginsConfigure, { id: 'budgets', config: { operations: [], budgets: [] } })
            yield* kernel.invoke(pluginsEnable, { id: 'budgets' })
            const dependents = yield* Effect.flip(kernel.invoke(pluginsDisable, { id: 'usage' }))
            assert.strictEqual(dependents._tag, 'PluginRequirementsMissing')
            if (dependents._tag !== 'PluginRequirementsMissing') return
            assert.include(dependents.hint, 'mao plugins disable budgets')

            // The manager never disables itself; the project scope needs a project.
            assert.include((yield* Effect.flip(kernel.invoke(pluginsDisable, { id: 'plugin-manager' }))).message, 'cannot disable itself')
            assert.include((yield* Effect.flip(kernel.invoke(pluginsDisable, { id: 'greeter', scope: 'project' }))).message, 'no project')
            assert.strictEqual(yield* failureTag(kernel.invoke(pluginsEnable, { id: 'nope' })), 'PluginNotFound')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'project scope: a trusted project disables an installed plugin for itself only',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const source = path.join(dirs.sources, 'greeter')
        yield* writeGreeter({ directory: source })
        yield* session({ home: dirs.home, use: installFixture(source) })
        // A project with nothing under .maocode/ is trusted (nothing to load), so its config file may be written.
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const result = yield* kernel.invoke(pluginsDisable, { id: 'greeter', scope: 'project' })
            assert.deepStrictEqual(result.files, [
              { file: path.join(dirs.project, '.maocode', 'config.json'), change: 'plugins.installed.greeter.enabled = false' },
            ])
            assert.notInclude(yield* registered, 'greet.say')
            const info = yield* kernel.invoke(pluginsInfo, { id: 'greeter' })
            assert.deepStrictEqual(info.settings, { installation: { enabled: true, config: null }, project: { enabled: false, config: null } })
          }),
        })
        assert.strictEqual(yield* session({ home: dirs.home, use: greet('ada') }), 'hello ada', 'another project still has it')
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'sync reinstalls from the lockfile with the same integrity, and refuses changed content',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const source = path.join(dirs.sources, 'greeter')
        yield* writeGreeter({ directory: source })
        const installed = yield* session({ home: dirs.home, use: installFixture(source) })
        // Another machine: the lockfile and config, but no plugin files.
        yield* fs.remove(path.join(dirs.home, 'plugins', 'greeter'), { recursive: true })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            assert.deepStrictEqual(yield* kernel.invoke(pluginsSync, {}), [{ id: 'greeter', integrity: installed.lock.integrity, fetched: true }])
            assert.strictEqual(yield* greet('ada'), 'hello ada')
            assert.deepStrictEqual(
              yield* kernel.invoke(pluginsSync, {}),
              [{ id: 'greeter', integrity: installed.lock.integrity, fetched: false }],
              'idempotent',
            )
          }),
        })
        yield* fs.remove(path.join(dirs.home, 'plugins', 'greeter'), { recursive: true })
        yield* writeGreeter({ directory: source, greeting: 'changed' })
        const mismatch = yield* session({ home: dirs.home, use: Effect.flip(Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(pluginsSync, {}))) })
        assert.strictEqual(mismatch._tag, 'PluginOperationFailed')
        if (mismatch._tag !== 'PluginOperationFailed') return
        assert.include(mismatch.message, 'plugins.lock.json says')
        assert.include(mismatch.hint, 'mao plugins update')
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'packs: list the built-in ones, install a pack document in one reload, export the setup',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const source = path.join(dirs.sources, 'greeter')
        yield* writeGreeter({ directory: source })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const packs = yield* kernel.invoke(packsList, {})
            assert.includeMembers(
              packs.map(pack => pack.name),
              ['coding-default', 'multiplayer-server'],
            )
            const unavailable = yield* Effect.flip(kernel.invoke(packsInstall, { name: 'coding-default', confirm: true }))
            if (unavailable._tag !== 'PluginOperationFailed') return assert.fail(`expected PluginOperationFailed, got ${unavailable._tag}`)
            assert.include(unavailable.message, 'models')
            assert.include(unavailable.hint, 'source')

            // The pack's own grant carries `trusted`: this test claims the pack document reaches the manager, not the
            // isolation tier, and an untrusted plugin is refused wherever the host cannot take the network away.
            const pack = {
              name: 'greetings',
              description: 'Greeter with a preset, plus tracing.',
              plugins: [{ id: 'greeter', source, grant: ['trusted'], config: { greeting: 'yo' } }, { id: 'tracing' }],
            }
            const result = yield* kernel.invoke(packsInstall, { pack, confirm: true })
            assert.deepStrictEqual(result.installed, ['greeter'])
            assert.deepStrictEqual(result.enabled, ['greeter', 'tracing'])
            assert.deepStrictEqual(result.configured, ['greeter'])
            assert.includeMembers([...(result.generation?.added ?? [])], ['greeter', 'tracing'])
            assert.strictEqual(yield* greet('ada'), 'yo ada')

            const exported = yield* kernel.invoke(packsExport, { name: 'mine', plugins: ['greeter', 'tracing'] })
            assert.deepStrictEqual(
              exported.plugins?.map(({ lock: _lock, ...plugin }) => plugin),
              [{ id: 'tracing' }, { id: 'greeter', source, config: { greeting: 'yo' } }],
            )
            assert.match(exported.plugins?.[1]?.lock?.integrity ?? '', /^sha256-/, 'an installed plugin travels with its lock entry')
            const fs = yield* FileSystem.FileSystem
            yield* fs.makeDirectory(path.join(dirs.home, 'packs'), { recursive: true })
            yield* fs.writeFileString(path.join(dirs.home, 'packs', 'mine.json'), JSON.stringify(exported))
            assert.deepInclude(
              (yield* kernel.invoke(packsList, {})).find(each => each.name === 'mine'),
              { origin: 'installation', applied: true },
            )
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'onboarding.place: setup remembers where the person left it, survives a restart, and finishing forgets it (owner round 37)',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const placed = yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            assert.isUndefined((yield* kernel.invoke(onboardingStatus, {})).resume, 'nothing left yet: no place to resume')
            return yield* kernel.invoke(onboardingPlace, { screen: 'harness/approvals' })
          }),
        })
        assert.strictEqual(placed.screen, 'harness/approvals')
        // Another process (the CLI, a restarted server) reads the same place.
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            assert.deepStrictEqual((yield* kernel.invoke(onboardingStatus, {})).resume, { screen: 'harness/approvals', savedAt: placed.savedAt })
            // Skipping keeps the place; finishing (an empty screen) forgets it.
            yield* kernel.invoke(onboardingSkip, { plugin: 'harness', id: 'first-thread' })
            assert.strictEqual((yield* kernel.invoke(onboardingStatus, {})).resume?.screen, 'harness/approvals')
            yield* kernel.invoke(onboardingPlace, { screen: '' })
            assert.isUndefined((yield* kernel.invoke(onboardingStatus, {})).resume)
            assert.deepStrictEqual((yield* readJson(`${dirs.home}/onboarding.json`)).skipped, ['harness/first-thread'])
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    "onboarding.status: the harness steps around the plugins' own, each with its check and fix; skip and offer again",
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const before = yield* kernel.invoke(onboardingStatus, {})
            assert.deepStrictEqual(
              before.steps.map(step => [step.plugin, step.id, step.status, step.unattended]),
              [
                ['harness', 'trust', 'done', 'run'],
                // config.get, accounts.adopt and models.recommend come with the CLI's capabilities: not loaded in a bare runtime.
                ['harness', 'model-source', 'unavailable', 'leave'],
                ['harness', 'approvals', 'unavailable', 'run'],
                // The essentials come first; the extras (network, an API-key account) follow in their old order.
                ['harness', 'recommended-plugins', 'todo', 'leave'],
                ['harness', 'first-thread', 'todo', 'leave'],
                // A named global contract is read once instructions.userFiles lists it; config.get comes with the CLI.
                ['harness', 'user-instructions', 'unavailable', 'run'],
                ['harness', 'network-sandbox', 'done', 'leave'],
                ['harness', 'model-account', 'todo', 'leave'],
                ['harness', 'serve-web', 'unavailable', 'leave'],
              ],
            )
            assert.isTrue(before.complete, 'only optional steps are left, and unavailable ones cannot block')
            const account = before.steps.find(step => step.id === 'model-account')
            assert.strictEqual(account?.action?.operation, 'plugins.configure')
            assert.strictEqual(account?.action?.prompts[0]?.default, 'anthropic')
            // The terminal twin of the form: the accounts command with the flags `mao help accounts add` prints, never JSON.
            assert.strictEqual(account?.command?.startsWith('mao accounts add --kind api'), true)

            assert.deepStrictEqual(yield* kernel.invoke(onboardingSkip, { plugin: 'harness', id: 'first-thread' }), {
              plugin: 'harness',
              id: 'first-thread',
              skipped: true,
            })
            const skipped = yield* kernel.invoke(onboardingStatus, { plugin: 'harness' })
            assert.strictEqual(skipped.steps.find(step => step.id === 'first-thread')?.status, 'skipped')
            assert.deepStrictEqual((yield* readJson(`${dirs.home}/onboarding.json`)).skipped, ['harness/first-thread'])
            yield* kernel.invoke(onboardingSkip, { plugin: 'harness', id: 'first-thread', skipped: false })
            assert.strictEqual(
              (yield* kernel.invoke(onboardingStatus, { plugin: 'harness' })).steps.find(step => step.id === 'first-thread')?.status,
              'todo',
              'offered again',
            )
            assert.strictEqual(yield* failureTag(kernel.invoke(onboardingSkip, { plugin: 'harness', id: 'nope' })), 'PluginOperationFailed')

            yield* kernel.invokeEncoded('threads.create', { title: 'hello' })
            const after = yield* kernel.invoke(onboardingStatus, { plugin: 'harness' })
            assert.strictEqual(after.steps.find(step => step.id === 'first-thread')?.status, 'done')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'network sandbox step: without a sandbox an installed plugin lacking net is refused; grant it net or allow unenforced',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const source = path.join(dirs.sources, 'greeter')
        yield* writeGreeter({ directory: source })
        // The install must not depend on this host having a real sandbox: `unshare` cannot create the user namespace a
        // Linux prefix needs on the GitHub runner, so every isolated child refuses to start there. A wrapper that exists
        // and does nothing keeps the plugin loading everywhere, and what the step claims starts right below, where the
        // configured wrapper stops existing.
        yield* fs.makeDirectory(dirs.home, { recursive: true })
        yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ plugins: { isolationNetwork: { denyWrapper: ['/usr/bin/env'] } } }))
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* installFixture(source, { grant: [] })
            assert.deepInclude(yield* kernel.invoke(pluginsIsolation, {}), { refused: [], ok: true, choices: [] })
            // This machine "loses" its sandbox: the configured wrapper does not exist.
            const configFile = path.join(dirs.home, 'config.json')
            const config = yield* readJson(configFile)
            yield* fs.writeFileString(
              configFile,
              JSON.stringify({ ...config, plugins: { ...config.plugins, isolationNetwork: { denyWrapper: ['/nonexistent/sandbox'] } } }),
            )
            const refused = yield* kernel.invoke(pluginsIsolation, {})
            assert.deepInclude(refused, { sandbox: 'unavailable', refused: ['greeter'], ok: false, choices: ['greeter', 'allowUnenforced'] })
            const step = (yield* kernel.invoke(onboardingStatus, { plugin: 'harness' })).steps.find(each => each.id === 'network-sandbox')
            assert.strictEqual(step?.status, 'todo')
            assert.deepStrictEqual(step?.action?.prompts[0]?.choices, ['greeter', 'allowUnenforced'], 'choices read from plugins.isolation')
            assert.strictEqual(step?.action?.prompts[0]?.default, 'greeter')

            const granted = yield* kernel.invoke(pluginsAllowNetwork, { target: 'greeter' })
            assert.include(granted.files.map(file => file.change).join('\n'), 'grant net')
            assert.deepInclude(yield* kernel.invoke(pluginsIsolation, {}), { refused: [], ok: true })
            assert.strictEqual(yield* greet('ada'), 'hello ada')

            const unenforced = yield* kernel.invoke(pluginsAllowNetwork, { target: 'allowUnenforced' })
            assert.deepInclude(unenforced, { restartRequired: true })
            assert.deepStrictEqual((yield* readJson(configFile)).plugins.isolationNetwork, { denyWrapper: ['/nonexistent/sandbox'], allowUnenforced: true })
            assert.deepInclude(yield* kernel.invoke(pluginsIsolation, {}), { allowUnenforced: true, ok: true })
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'every manager operation is an MCP tool (via the exposure convention); remove and packs.install are marked destructive',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const listed = yield* kernel.invoke(toolsList, {})
            const tools = new Map(listed.tools.map(tool => [tool.operation, tool] as const))
            for (const operation of operations) assert.isTrue(tools.has(operation.id), `${operation.id} is a tool`)
            assert.deepInclude(tools.get('plugins.remove'), { destructive: true, readOnly: false })
            assert.deepInclude(tools.get('packs.install'), { destructive: true })
            assert.deepInclude(tools.get('plugins.list'), { readOnly: true, destructive: false })
            // Without the mcp built-in the manager marks nothing, and the generation still loads.
            yield* kernel.invoke(pluginsDisable, { id: 'mcp' })
            assert.notInclude(yield* registered, 'tools.list')
            assert.include(yield* registered, 'plugins.list')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'remove takes an explicit confirm, deletes files, lock entry and settings, and unloads the plugin',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const source = path.join(dirs.sources, 'greeter')
        yield* writeGreeter({ directory: source })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* installFixture(source)
            const unconfirmed = yield* Effect.flip(kernel.invokeEncoded('plugins.remove', { id: 'greeter' }))
            assert.strictEqual(unconfirmed._tag, 'InvalidInput', 'confirm has no default')
            const removed = yield* kernel.invoke(pluginsRemove, { id: 'greeter', confirm: true })
            assert.include(removed.generation.removed, 'greeter')
            assert.notInclude(yield* registered, 'greet.say')
            assert.isFalse(yield* fs.exists(path.join(dirs.home, 'plugins', 'greeter')))
            assert.deepStrictEqual(Schema.decodeUnknownSync(Lockfile)(yield* readJson(path.join(dirs.home, 'plugins.lock.json'))).plugins, {})
            assert.isUndefined((yield* readJson(path.join(dirs.home, 'config.json'))).plugins)
            assert.strictEqual(yield* failureTag(kernel.invoke(pluginsRemove, { id: 'threads', confirm: true })), 'PluginNotFound')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )
})
