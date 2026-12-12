import { assert, describe, it } from '@effect/vitest'
import * as HtmlModule from '@effect/ui/html'
import { Locator, TestHost } from '@effect/ui/testing'
import * as Ui from '@effect/ui'
import type { Component } from '@effect/ui'
import { uiContributions } from '@maocode/runtime-contracts/ui'
import { Kernel } from '@maocode/kernel'
import { Effect, Exit, Layer, Option, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { local, type ProfileOptions, type Runtime } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

/**
 * Settings › Secrets on the plugin UI API (`plans/30-effect-ui.md`, phase 2b): the section asks the page for an
 * Effect UI body, draws every `secret:ALIAS` the installation references with the backend that resolves it, and never a
 * value. Removing a stored key is a person's decision, so the row asks first and the call carries `confirm: true`.
 *
 * This test hands the factory the plugin UI API and mounts the island it answers with.
 */

/** The value this installation holds: it must never reach the section, its attributes or a log. */
const value = 'tok-3f9a-very-secret'

/** One row `secrets.list` answers: an alias, the variable it reads, the backend that resolves it, and where it is used. */
interface Row {
  readonly alias: string
  readonly variable: string
  readonly store: string | null
  readonly uses: ReadonlyArray<{ readonly source: string; readonly where: string }>
  readonly createdAt?: number
  readonly updatedAt?: number
  readonly lastUsedAt?: number
  readonly scopes?: ReadonlyArray<'global' | 'project' | 'local'>
}

/** The page's clock in these tests: a row's times are drawn relative to it. */
const now = Date.UTC(2026, 11, 5, 12, 0, 0)
const minute = 60_000
const hour = 60 * minute
const day = 24 * hour

/** A key stored in the keychain, referenced by an account. */
const anthropic: Row = {
  alias: 'ANTHROPIC_API_KEY',
  variable: 'NOTRECODE_SECRET_ANTHROPIC_API_KEY',
  store: 'keychain',
  uses: [{ source: 'accounts', where: 'accounts.acc_7' }],
}

/** A variable the server's own environment holds, referenced by a plugin's config. */
const vapid: Row = {
  alias: 'VAPID',
  variable: 'NOTRECODE_SECRET_VAPID',
  store: 'env',
  uses: [{ source: 'installation', where: 'plugins.builtin.inbox.config.webPush.vapidKey' }],
}

/** What `secrets.remove` takes: the alias, and the explicit confirmation a destructive call needs. */
const RemoveInput = Schema.Struct({ alias: Schema.String, confirm: Schema.Literal(true) })

/** What `secrets.set` takes from the page: the alias and the pasted value, and `replace` only over a stored key. */
const RevealInput = Schema.Struct({ alias: Schema.String })

const SetInput = Schema.Struct({ alias: Schema.String, value: Schema.String, replace: Schema.optionalKey(Schema.Literal(true)) })

/** A reference nothing stores yet: the config writes it, the environment does not hold it. */
const brave: Row = {
  alias: 'BRAVE',
  variable: 'NOTRECODE_SECRET_BRAVE',
  store: null,
  uses: [{ source: 'installation', where: 'plugins.builtin.web-tools.config.search.apiKey' }],
}

/**
 * The two calls this section makes, answered from a list of rows: a removal empties the row's backend (the alias stays
 * referenced by the config that wrote it) and names the store it came from.
 */
const server = (initial: ReadonlyArray<Row>, paired: ReadonlyArray<Row> = []) => {
  const rows = [...initial]
  const calls: Array<{ readonly operation: string; readonly input: unknown }> = []
  const listOf = (listed: ReadonlyArray<Row>) => ({
    secrets: listed.map(row => ({
      alias: row.alias,
      variable: row.variable,
      state: row.store === null ? 'missing' : 'set',
      store: row.store,
      scopes: [...(row.scopes ?? ['global'])],
      uses: row.uses.map(use => ({ source: use.source, where: use.where })),
      createdAt: row.createdAt ?? null,
      updatedAt: row.updatedAt ?? null,
      lastUsedAt: row.lastUsedAt ?? null,
    })),
    problems: [],
  })
  const invoke = (operation: string, input: Schema.Json): Effect.Effect<Schema.Json, unknown> =>
    Effect.sync(() => {
      calls.push({ operation, input })
      if (operation === 'secrets.list') return listOf(rows)
      if (operation === 'web.servers') return { servers: [{ name: 'worker-b', url: 'http://worker-b.tail1234.ts.net:7397' }] }
      if (operation === 'projects.list') return { projects: [{ path: '/srv/app', name: 'app', addedAt: null, lastUsedAt: 0, threads: 0 }] }
      if (operation === 'runtime.info') return { project: null }
      if (operation === 'web.serverInvoke') return listOf(paired)
      if (operation === 'secrets.reveal') {
        const asked = Option.getOrThrow(Schema.decodeUnknownOption(RevealInput)(input))
        return { alias: asked.alias, value, store: 'keychain' }
      }
      if (operation === 'secrets.set') {
        const asked = Option.getOrThrow(Schema.decodeUnknownOption(SetInput)(input))
        const index = rows.findIndex(row => row.alias === asked.alias)
        const stored = rows[index]
        if (stored !== undefined && stored.store !== null && asked.replace !== true) throw new Error(`${asked.alias} is stored already`)
        if (stored === undefined) rows.push({ alias: asked.alias, variable: `NOTRECODE_SECRET_${asked.alias}`, store: 'keychain', uses: [] })
        else rows[index] = { ...stored, store: 'keychain' }
        return { alias: asked.alias, reference: `secret:${asked.alias}`, store: 'keychain', location: 'the login keychain' }
      }
      if (operation === 'secrets.remove') {
        const asked = Option.getOrThrow(Schema.decodeUnknownOption(RemoveInput)(input))
        const index = rows.findIndex(row => row.alias === asked.alias)
        const stored = rows[index]
        if (stored === undefined || stored.store === null) throw new Error(`${asked.alias} holds nothing`)
        rows[index] = { ...stored, store: null }
        return { alias: stored.alias, store: stored.store }
      }
      throw new Error(`the secrets section called ${operation}, which it never should`)
    })
  return { calls, invoke }
}

/** The calls that read or change a secret: the menus' own reads (`web.servers`, `projects.list`) left out. */
const secretCalls = (calls: ReadonlyArray<{ readonly operation: string }>) =>
  calls.map(call => call.operation).filter(operation => operation.startsWith('secrets.'))

/** What a module is handed: the namespaces it draws with, and the calls it makes. */
interface SecretsApi {
  readonly Schema: typeof Schema
  readonly Effect: typeof Effect
  readonly ui: typeof Ui
  readonly html: typeof HtmlModule
  readonly invoke: (operation: string, input: Schema.Json) => Effect.Effect<Schema.Json, unknown>
}

/** The island a module answers with: the component to mount, and the events it emits. */
interface Island {
  readonly component: Component.Members<string, {}, unknown, unknown, unknown, never, any, any>
  readonly events: Schema.Top
}

/** A module's default export: a function answering the island. */
const isFactory = (candidate: unknown): candidate is { readonly default: (api: SecretsApi) => object } =>
  typeof candidate === 'object' && candidate !== null && 'default' in candidate && typeof candidate.default === 'function'

const isIsland = (candidate: unknown): candidate is Island =>
  typeof candidate === 'object' &&
  candidate !== null &&
  'component' in candidate &&
  typeof candidate.component === 'function' &&
  'events' in candidate &&
  Schema.isSchema(candidate.events)

/** Every string the tree holds: each text, and each attribute name and value an element carries. */
const strings = (node: TestHost.TestNode): ReadonlyArray<string> =>
  node._tag === 'Text'
    ? [node.text]
    : [...Object.entries(node.attrs).flatMap(([name, text]) => [name, text]), ...node.children.flatMap(child => strings(child))]

/** The row an alias is drawn on, or nothing once the read stops naming it. */
const rowOf = (root: TestHost.TestRoot<unknown, unknown, unknown>, alias: string) =>
  Locator.query(root.container, Locator.attr('data-secret-alias', alias))?.attrs ?? {}

/** The one element a locator matches, or `undefined`. */
const one = (root: TestHost.TestRoot<unknown, unknown, unknown>, locator: Locator.Locator) => Locator.query(root.container, locator)

/** The module's source, handed the plugin UI API, mounted the way the page mounts the island it answers with. */
const section = (invoke: SecretsApi['invoke']) =>
  Effect.gen(function* () {
    const specifier = new URL('../ui/secrets.js', import.meta.url).href
    const module: unknown = yield* Effect.promise(() => import(specifier))
    assert.isTrue(isFactory(module), 'ui/secrets.js exports a default factory')
    if (!isFactory(module)) return yield* Effect.die(new Error('ui/secrets.js has no default export'))
    const answered = yield* Effect.exit(Effect.sync(() => module.default({ Schema, Effect, ui: Ui, html: HtmlModule, invoke })))
    assert.isTrue(Exit.isSuccess(answered) && isIsland(answered.value), 'the module answers the island { component, events }')
    if (!Exit.isSuccess(answered) || !isIsland(answered.value)) return yield* Effect.die(new Error('ui/secrets.js answered no Effect UI island'))
    return yield* TestHost.mount(answered.value.component, {})
  })

/** One process lifetime on `home`, as an entry point runs it: `use` runs inside the runtime layer, closed when it ends. */
const session = <A, E>(options: { readonly home: string; readonly profile?: ProfileOptions; readonly use: Effect.Effect<A, E, Kernel | Runtime> }) =>
  options.use.pipe(Effect.provide(local(options.profile).pipe(Layer.provide(environment({ NOTRECODE_HOME: options.home })))))

describe('Settings › Secrets on the plugin UI API', () => {
  it.live(
    'the producer contributes the section as its ui/secrets.js module',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.writeJson(dirs.installationFile, {})
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, pluginLoad: 'off' },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const entries = yield* kernel.invoke(uiContributions, {})
            const section = entries.find(entry => entry._tag === 'SettingsSection' && entry.id === 'secrets.settings')
            assert.isDefined(section, 'the secrets section is contributed as a Settings section')
            if (section === undefined || section._tag !== 'SettingsSection') return
            assert.strictEqual(section.source?._tag, 'Module')
            if (section.source?._tag !== 'Module') return
            assert.strictEqual(section.source.path, 'ui/secrets.js')
          }),
        })
      }).pipe(Effect.provide(platform)),
    // Boots the local runtime (SQLite, every built-in): ~0.4 s idle, over 2 s at load 30.
    15_000,
  )

  it.effect('draws both aliases with the backend that resolves each, and no value anywhere', () =>
    Effect.gen(function* () {
      const api = server([anthropic, vapid])
      yield* Effect.scoped(
        Effect.gen(function* () {
          const root = yield* section(api.invoke)
          yield* TestHost.settle
          assert.deepStrictEqual(secretCalls(api.calls), ['secrets.list'], 'the section reads once, at mount')
          assert.strictEqual(one(root, Locator.attr('data-secret-alias', 'ANTHROPIC_API_KEY')) === undefined, false)
          assert.strictEqual(rowOf(root, 'ANTHROPIC_API_KEY')['data-secret-store'], 'keychain')
          assert.strictEqual(rowOf(root, 'VAPID')['data-secret-store'], 'env')
          assert.strictEqual(Locator.all(root.container, Locator.attr('data-secret-alias')).length, 2)
          // The alias, the variable it reads and the backend that resolves it, never the value or a prefix of it.
          assert.include(root.text(), 'ANTHROPIC_API_KEY')
          assert.include(root.text(), 'NOTRECODE_SECRET_VAPID')
          assert.include(root.text(), 'keychain')
          const drawn = strings(root.container)
          assert.isFalse(
            drawn.some(text => text.includes(value)),
            'no secret value, its prefix or its length reaches the page',
          )
        }).pipe(Effect.provide(TestHost.layer())),
      )
    }),
  )

  it.effect('says when each key was created, last replaced and last used, relative to now', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(now)
      const api = server([
        { ...anthropic, createdAt: now - 3 * day, updatedAt: now - 2 * hour, lastUsedAt: now - 5 * minute },
        { ...vapid, lastUsedAt: now - 40 * day },
        { ...brave },
      ])
      yield* Effect.scoped(
        Effect.gen(function* () {
          const root = yield* section(api.invoke)
          yield* TestHost.settle
          const timesOf = (alias: string) => Locator.query(root.get(Locator.attr('data-secret-alias', alias)), Locator.attr('data-secret-times'))
          const anthropicTimes = timesOf('ANTHROPIC_API_KEY')
          assert.isDefined(anthropicTimes)
          const text = (node: TestHost.TestNode | undefined) => (node === undefined ? '' : strings(node).join(' '))
          assert.include(text(anthropicTimes), 'Created 3d ago')
          assert.include(text(anthropicTimes), 'Updated 2h ago')
          assert.include(text(anthropicTimes), 'Used 5m ago')
          // The exact time is one hover away.
          assert.include(text(anthropicTimes), new Date(now - 5 * minute).toISOString().slice(0, 16).replace('T', ' '))
          // Only the environment holds VAPID: no stored time, but it was resolved before.
          assert.notInclude(text(timesOf('VAPID')), 'Created')
          assert.include(text(timesOf('VAPID')), 'Used 40d ago')
          assert.include(text(timesOf('BRAVE')), 'Never used')
        }).pipe(Effect.provide(TestHost.layer())),
      )
    }),
  )

  it.effect('asks before it removes a stored key, and keeps it when the person says no', () =>
    Effect.gen(function* () {
      const api = server([anthropic, vapid])
      yield* Effect.scoped(
        Effect.gen(function* () {
          const root = yield* section(api.invoke)
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secret-remove', 'ANTHROPIC_API_KEY')), 'click')
          yield* TestHost.settle
          // Asked, not removed: one read so far, and the question names the alias and the backend it would leave.
          assert.deepStrictEqual(secretCalls(api.calls), ['secrets.list'])
          assert.include(root.text(), 'Remove the stored key for secret:ANTHROPIC_API_KEY from keychain?')
          assert.isDefined(one(root, Locator.attr('data-secret-alias', 'ANTHROPIC_API_KEY')))
          Locator.fire(root.get(Locator.attr('data-secret-keep', 'ANTHROPIC_API_KEY')), 'click')
          yield* TestHost.settle
          assert.deepStrictEqual(secretCalls(api.calls), ['secrets.list'], 'saying no sends nothing')
          assert.notInclude(root.text(), 'Remove the stored key for')
          assert.isDefined(one(root, Locator.attr('data-secret-remove', 'ANTHROPIC_API_KEY')))
        }).pipe(Effect.provide(TestHost.layer())),
      )
    }),
  )

  it.effect('removes the key once confirmed, with the confirmation the call asks for, then reads the list again', () =>
    Effect.gen(function* () {
      const api = server([anthropic, vapid])
      yield* Effect.scoped(
        Effect.gen(function* () {
          const root = yield* section(api.invoke)
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secret-remove', 'ANTHROPIC_API_KEY')), 'click')
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secret-remove-confirmed', 'ANTHROPIC_API_KEY')), 'click')
          yield* TestHost.settle
          assert.deepStrictEqual(
            secretCalls(api.calls),
            ['secrets.list', 'secrets.remove', 'secrets.list'],
            'the removal is followed by the read that shows what is left',
          )
          assert.deepStrictEqual(api.calls.find(call => call.operation === 'secrets.remove')?.input, { alias: 'ANTHROPIC_API_KEY', confirm: true })
          // The alias is still referenced by the config that wrote it: the row stays, and says nothing resolves it now.
          assert.strictEqual(rowOf(root, 'ANTHROPIC_API_KEY')['data-secret-store'], '')
          assert.include(root.text(), 'Missing')
          // Nothing is stored any more: Delete stays in its column, disabled, and says why.
          assert.strictEqual(root.get(Locator.attr('data-secret-remove', 'ANTHROPIC_API_KEY')).attrs?.['disabled'], '')
          // The environment's alias was never touched, and can still be removed.
          assert.isDefined(one(root, Locator.attr('data-secret-remove', 'VAPID')))
        }).pipe(Effect.provide(TestHost.layer())),
      )
    }),
  )

  it.effect('draws one row per alias with its status, its source and where it is used, and filters them by name', () =>
    Effect.gen(function* () {
      const api = server([anthropic, vapid, brave])
      yield* Effect.scoped(
        Effect.gen(function* () {
          const root = yield* section(api.invoke)
          yield* TestHost.settle
          assert.strictEqual(rowOf(root, 'BRAVE')['data-secret-state'], 'missing')
          assert.strictEqual(rowOf(root, 'VAPID')['data-secret-state'], 'set')
          // Raw config never sits on the page: no textarea, no JSON.
          assert.isUndefined(one(root, Locator.tag('textarea')))
          const field = root.get(Locator.attr('data-secrets-filter'))
          Locator.fire(field, 'input', { value: 'bra' })
          yield* TestHost.settle
          assert.strictEqual(Locator.all(root.container, Locator.attr('data-secret-alias')).length, 1)
          assert.isDefined(one(root, Locator.attr('data-secret-alias', 'BRAVE')))
        }).pipe(Effect.provide(TestHost.layer())),
      )
    }),
  )

  it.effect('sets a missing value from its row, sends it once and never draws it again', () =>
    Effect.gen(function* () {
      const api = server([brave])
      yield* Effect.scoped(
        Effect.gen(function* () {
          const root = yield* section(api.invoke)
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secret-set', 'BRAVE')), 'click')
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secret-value')), 'input', { value })
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secret-save')), 'click')
          yield* TestHost.settle
          assert.deepStrictEqual(secretCalls(api.calls), ['secrets.list', 'secrets.set', 'secrets.list'])
          assert.deepStrictEqual(api.calls.find(call => call.operation === 'secrets.set')?.input, { alias: 'BRAVE', value })
          assert.strictEqual(rowOf(root, 'BRAVE')['data-secret-state'], 'set')
          assert.isFalse(
            strings(root.container).some(text => text.includes(value)),
            'the pasted value leaves the page once saved',
          )
        }).pipe(Effect.provide(TestHost.layer())),
      )
    }),
  )

  it.effect('adds a new secret by name and value', () =>
    Effect.gen(function* () {
      const api = server([vapid])
      yield* Effect.scoped(
        Effect.gen(function* () {
          const root = yield* section(api.invoke)
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secrets-add')), 'click')
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secret-name')), 'input', { value: 'GITHUB' })
          Locator.fire(root.get(Locator.attr('data-secret-value')), 'input', { value })
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secret-save')), 'click')
          yield* TestHost.settle
          assert.deepStrictEqual(
            api.calls.find(call => call.operation === 'secrets.set'),
            { operation: 'secrets.set', input: { alias: 'GITHUB', value } },
          )
          assert.strictEqual(rowOf(root, 'GITHUB')['data-secret-state'], 'set')
          // Stored, not yet referenced: the row says so instead of pointing at a mapping that does not name it.
          const github = strings(root.get(Locator.attr('data-secret-alias', 'GITHUB'))).join(' ')
          assert.include(github, 'Not used by a setting')
          assert.notInclude(github, 'secrets mapping')
        }).pipe(Effect.provide(TestHost.layer())),
      )
    }),
  )
  it.effect('Add secret ▾ › Add for a provider… pre-fills the variable the provider reads its key from', () =>
    Effect.gen(function* () {
      const api = server([anthropic])
      const providers = [
        { id: 'anthropic', label: 'Anthropic', models: 4, available: true, keyVariable: 'ANTHROPIC_API_KEY' },
        { id: 'deepseek', label: 'DeepSeek', models: 2, available: false, keyVariable: 'DEEPSEEK_API_KEY' },
        { id: 'offline', label: 'Offline', models: 1, available: true, keyVariable: null },
      ]
      const invoke: SecretsApi['invoke'] = (operation, input) => (operation === 'models.providers' ? Effect.succeed(providers) : api.invoke(operation, input))
      yield* Effect.scoped(
        Effect.gen(function* () {
          const root = yield* section(invoke)
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secrets-add-menu')), 'click')
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secrets-add-provider')), 'click')
          yield* TestHost.settle
          const offered = Locator.all(root.container, Locator.attr('data-secrets-provider-option')).map(node => node.attrs['data-secrets-provider-option'])
          assert.deepStrictEqual(offered, ['anthropic', 'deepseek'], 'a provider that needs no key is not offered')
          Locator.fire(root.get(Locator.attr('data-secrets-provider-option', 'deepseek')), 'click')
          yield* TestHost.settle
          assert.strictEqual(root.get(Locator.attr('data-secret-name')).props?.['value'], 'DEEPSEEK_API_KEY')
          assert.isUndefined(one(root, Locator.attr('data-secrets-provider-option')), 'picking closes the menu')
          // A provider whose key is stored already opens that row's Replace form instead of a duplicate.
          Locator.fire(root.get(Locator.attr('data-secret-cancel')), 'click')
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secrets-add-menu')), 'click')
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secrets-add-provider')), 'click')
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secrets-provider-option', 'anthropic')), 'click')
          yield* TestHost.settle
          assert.isDefined(one(root, Locator.attr('data-secret-form', 'ANTHROPIC_API_KEY')))
          assert.isUndefined(one(root, Locator.attr('data-secret-name')))
        }).pipe(Effect.provide(TestHost.layer())),
      )
    }),
  )

  it.effect('a table: Name sorts both ways, and the scope filter keeps the aliases a config layer names', () =>
    Effect.gen(function* () {
      const api = server([
        { ...anthropic, scopes: ['local'] },
        { ...brave, scopes: ['global', 'project'] },
        { ...vapid, scopes: ['global'] },
      ])
      yield* Effect.scoped(
        Effect.gen(function* () {
          const root = yield* section(api.invoke)
          yield* TestHost.settle
          const aliases = () => Locator.all(root.container, Locator.attr('data-secret-alias')).map(row => row.attrs['data-secret-alias'])
          assert.deepStrictEqual(aliases(), ['ANTHROPIC_API_KEY', 'BRAVE', 'VAPID'])
          Locator.fire(root.get(Locator.attr('data-secrets-sort')), 'click')
          yield* TestHost.settle
          assert.deepStrictEqual(aliases(), ['VAPID', 'BRAVE', 'ANTHROPIC_API_KEY'])
          Locator.fire(root.get(Locator.attr('data-secrets-scope', 'project')), 'click')
          yield* TestHost.settle
          assert.deepStrictEqual(aliases(), ['BRAVE'])
          assert.strictEqual(root.get(Locator.attr('data-secrets-scope', 'project')).attrs?.['aria-pressed'], 'true')
          Locator.fire(root.get(Locator.attr('data-secrets-scope', 'local')), 'click')
          yield* TestHost.settle
          assert.deepStrictEqual(aliases(), ['ANTHROPIC_API_KEY'])
          // The scope and the store are named under the alias, as dshfiles' Name cell does.
          assert.include(strings(root.get(Locator.attr('data-secret-alias', 'ANTHROPIC_API_KEY'))).join(' '), 'local')
          Locator.fire(root.get(Locator.attr('data-secrets-filter')), 'input', { value: 'nothing-like-it' })
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secrets-clear')), 'click')
          yield* TestHost.settle
          assert.deepStrictEqual(aliases(), ['VAPID', 'BRAVE', 'ANTHROPIC_API_KEY'], 'Clear filters drops the filter and the scope')
        }).pipe(Effect.provide(TestHost.layer())),
      )
    }),
  )

  it.effect('reveals a value only when asked, through secrets.reveal, and hides it again after 15 seconds', () =>
    Effect.gen(function* () {
      const api = server([anthropic, brave])
      yield* Effect.scoped(
        Effect.gen(function* () {
          const root = yield* section(api.invoke)
          yield* TestHost.settle
          assert.isFalse(
            strings(root.container).some(text => text.includes(value)),
            'masked until asked',
          )
          // A missing value has nothing to reveal: its cell offers to set it.
          assert.isUndefined(one(root, Locator.attr('data-secret-reveal', 'BRAVE')))
          Locator.fire(root.get(Locator.attr('data-secret-reveal', 'ANTHROPIC_API_KEY')), 'click')
          yield* TestHost.settle
          assert.deepStrictEqual(api.calls.find(call => call.operation === 'secrets.reveal')?.input, { alias: 'ANTHROPIC_API_KEY' })
          assert.include(strings(root.get(Locator.attr('data-secret-revealed', 'ANTHROPIC_API_KEY'))).join(' '), value)
          yield* TestClock.adjust('14 seconds')
          yield* TestHost.settle
          assert.isDefined(one(root, Locator.attr('data-secret-revealed', 'ANTHROPIC_API_KEY')))
          yield* TestClock.adjust('1 second')
          yield* TestHost.settle
          assert.isUndefined(one(root, Locator.attr('data-secret-revealed')))
          assert.isFalse(
            strings(root.container).some(text => text.includes(value)),
            'hidden again',
          )
        }).pipe(Effect.provide(TestHost.layer())),
      )
    }),
  )

  it.effect('a revealed value lives only in its DOM node: the readable model and page reads never hold it', () =>
    Effect.gen(function* () {
      const api = server([anthropic])
      yield* Effect.scoped(
        Effect.gen(function* () {
          const root = yield* section(api.invoke)
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secret-reveal', 'ANTHROPIC_API_KEY')), 'click')
          yield* TestHost.settle
          const node = root.get(Locator.attr('data-secret-revealed', 'ANTHROPIC_API_KEY'))
          assert.include(strings(node).join(' '), value, 'the person sees it')
          assert.notInclude(JSON.stringify(root.model()), value, 'the model WebMCP and DevTools read is redacted')
          assert.strictEqual(node.attrs?.['data-webmcp-sensitive'], '', 'page reads skip the node')
          yield* TestClock.adjust('15 seconds')
          yield* TestHost.settle
          assert.isUndefined(one(root, Locator.attr('data-secret-revealed')))
        }).pipe(Effect.provide(TestHost.layer())),
      )
    }),
  )

  it.effect('Copy reveals through the same person-only call and never draws the value', () =>
    Effect.gen(function* () {
      const api = server([anthropic])
      yield* Effect.scoped(
        Effect.gen(function* () {
          const root = yield* section(api.invoke)
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secret-copy', 'ANTHROPIC_API_KEY')), 'click')
          yield* TestHost.settle
          assert.deepStrictEqual(secretCalls(api.calls), ['secrets.list', 'secrets.reveal'])
          assert.isFalse(
            strings(root.container).some(text => text.includes(value)),
            'copying never draws the value',
          )
          // No browser here: no clipboard, and the page says how to copy instead.
          assert.include(root.text(), 'Reveal the value and copy it by hand')
        }).pipe(Effect.provide(TestHost.layer())),
      )
    }),
  )

  it.effect('reads a paired server through web.serverInvoke, and offers no reveal, copy or edit there', () =>
    Effect.gen(function* () {
      const api = server([anthropic], [{ ...vapid, store: 'keychain' }])
      yield* Effect.scoped(
        Effect.gen(function* () {
          const root = yield* section(api.invoke)
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secrets-host')), 'click')
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secrets-host-option', 'worker-b')), 'click')
          yield* TestHost.settle
          assert.deepStrictEqual(api.calls.find(call => call.operation === 'web.serverInvoke')?.input, {
            server: 'worker-b',
            operation: 'secrets.list',
            input: {},
          })
          assert.isDefined(one(root, Locator.attr('data-secret-alias', 'VAPID')))
          assert.isUndefined(one(root, Locator.attr('data-secret-alias', 'ANTHROPIC_API_KEY')))
          assert.isUndefined(one(root, Locator.attr('data-secret-reveal')))
          assert.strictEqual(root.get(Locator.attr('data-secret-copy', 'VAPID')).attrs?.['disabled'], '')
          assert.strictEqual(root.get(Locator.attr('data-secret-replace', 'VAPID')).attrs?.['disabled'], '')
          assert.strictEqual(root.get(Locator.attr('data-secret-remove', 'VAPID')).attrs?.['disabled'], '')
        }).pipe(Effect.provide(TestHost.layer())),
      )
    }),
  )

  it.effect('reads the project folder the person picks', () =>
    Effect.gen(function* () {
      const api = server([vapid])
      yield* Effect.scoped(
        Effect.gen(function* () {
          const root = yield* section(api.invoke)
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secrets-project')), 'click')
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secrets-project-option', '/srv/app')), 'click')
          yield* TestHost.settle
          assert.deepStrictEqual(
            api.calls.filter(call => call.operation === 'secrets.list').map(call => call.input),
            [{}, { project: '/srv/app' }],
          )
          assert.include(strings(root.get(Locator.attr('data-secrets-project'))).join(' '), 'app')
        }).pipe(Effect.provide(TestHost.layer())),
      )
    }),
  )
})
