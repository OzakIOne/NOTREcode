import { assert, describe, it } from '@effect/vitest'
import * as HtmlModule from '@effect/ui/html'
import { Locator, TestHost } from '@effect/ui/testing'
import * as Ui from '@effect/ui'
import type { Component } from '@effect/ui'
import { uiContributions } from '@maocode/runtime-contracts/ui'
import { Kernel } from '@maocode/kernel'
import { Context, Effect, Exit, Layer, Option, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { local, type ProfileOptions, type Runtime } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

/**
 * The secrets plugin's control for every `secret:ALIAS` field (owner r18 #4, PP3 `SettingControl`): the field shows
 * whether its alias is Set or Missing, picks an existing alias, or creates a new one through `secrets.set`, and never a
 * value. The pick reaches the settings form as `SettingChanged`. It is Settings › Secrets' own module, drawn as a picker
 * when the form hands it a `setting`, so both read and act on the one list.
 */

/** The value a new secret is stored with: it must never reach the control's text or attributes. */
const value = 'tok-3f9a-very-secret'

const SetInput = Schema.Struct({ alias: Schema.String, value: Schema.String })

const now = Date.UTC(2026, 11, 5, 12, 0, 0)
const minute = 60_000

interface Row {
  readonly alias: string
  readonly set: boolean
  readonly uses?: ReadonlyArray<{ readonly source: string; readonly where: string }>
  readonly updatedAt?: number
  readonly lastUsedAt?: number
}

/** `secrets.list` and `secrets.set` answered from a list of rows, every call recorded. */
const server = (initial: ReadonlyArray<Row>) => {
  const rows = [...initial]
  const calls: Array<{ readonly operation: string; readonly input: unknown }> = []
  const invoke = (operation: string, input: Schema.Json): Effect.Effect<Schema.Json, unknown> =>
    Effect.sync(() => {
      calls.push({ operation, input })
      if (operation === 'secrets.list')
        return {
          secrets: rows.map(row => ({
            alias: row.alias,
            variable: `NOTRECODE_SECRET_${row.alias}`,
            state: row.set ? 'set' : 'missing',
            store: row.set ? 'env' : null,
            uses: row.uses ?? [],
            // Stored a day before its last replacement, so the row says Updated.
            createdAt: row.updatedAt === undefined ? null : row.updatedAt - 24 * 60 * minute,
            updatedAt: row.updatedAt ?? null,
            lastUsedAt: row.lastUsedAt ?? null,
          })),
          problems: [],
        }
      if (operation === 'secrets.set') {
        const asked = Option.getOrThrow(Schema.decodeUnknownOption(SetInput)(input))
        rows.push({ alias: asked.alias, set: true })
        return { alias: asked.alias, reference: `secret:${asked.alias}`, store: 'keychain', location: 'the login keychain' }
      }
      throw new Error(`the secret control called ${operation}, which it never should`)
    })
  return { calls, invoke }
}

/** The page's `IslandParams` as the module reads it: any tag works, the module only calls `use` on what it is handed. */
class Params extends Context.Service<Params, Readonly<Record<string, string>>>()('test/SecretControlParams') {}

interface Island {
  readonly component: Component.Members<string, {}, unknown, unknown, unknown, Params, any, any>
  readonly events: Schema.Top
}

/** What the module is handed: the namespaces it draws with, the calls it makes and the params tag it reads. */
interface ControlApi {
  readonly Schema: typeof Schema
  readonly Effect: typeof Effect
  readonly ui: typeof Ui
  readonly html: typeof HtmlModule
  readonly invoke: ReturnType<typeof server>['invoke']
  readonly params: typeof Params
}

const isFactory = (candidate: unknown): candidate is { readonly default: (api: ControlApi) => Partial<Island> } =>
  typeof candidate === 'object' && candidate !== null && 'default' in candidate && typeof candidate.default === 'function'

const isIsland = (candidate: unknown): candidate is Island =>
  typeof candidate === 'object' && candidate !== null && 'component' in candidate && 'events' in candidate && Schema.isSchema(candidate.events)

const strings = (node: TestHost.TestNode): ReadonlyArray<string> =>
  node._tag === 'Text'
    ? [node.text]
    : [
        ...Object.entries(node.attrs).flatMap(([name, text]) => [name, text]),
        ...Object.values(node.props).flatMap(prop => (typeof prop === 'string' ? [prop] : [])),
        ...node.children.flatMap(child => strings(child)),
      ]

/** The module mounted the way a settings form mounts it, for the setting `inbox.webPush.vapidKey` holding `current`. */
const control = (invoke: ReturnType<typeof server>['invoke'], current: Schema.Json) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(now)
    const module: unknown = yield* Effect.promise(() => import(new URL('../ui/secrets.js', import.meta.url).href))
    if (!isFactory(module)) return yield* Effect.die(new Error('ui/secrets.js has no default export'))
    const answered = yield* Effect.exit(Effect.sync(() => module.default({ Schema, Effect, ui: Ui, html: HtmlModule, invoke, params: Params })))
    if (!Exit.isSuccess(answered) || !isIsland(answered.value)) return yield* Effect.die(new Error('ui/secrets.js answered no island'))
    const params = { setting: 'inbox.webPush.vapidKey', label: 'Vapid key', value: JSON.stringify(current) }
    return yield* TestHost.mount(answered.value.component, {}).pipe(Effect.provideService(Params, Params.of(params)))
  })

const one = (root: TestHost.TestRoot<unknown, unknown, unknown>, locator: Locator.Locator) => Locator.query(root.container, locator)

const session = <A, E>(options: { readonly home: string; readonly profile?: ProfileOptions; readonly use: Effect.Effect<A, E, Kernel | Runtime> }) =>
  options.use.pipe(Effect.provide(local(options.profile).pipe(Layer.provide(environment({ NOTRECODE_HOME: options.home })))))

describe('the secrets plugin’s control for secret:ALIAS fields', () => {
  it.live(
    'the secrets plugin contributes it for the secret-ref format',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.writeJson(dirs.installationFile, {})
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, pluginLoad: 'off' },
          use: Effect.gen(function* () {
            const entries = yield* (yield* Kernel).invoke(uiContributions, {})
            const contributed = entries.find(entry => entry._tag === 'SettingControl')
            assert.deepStrictEqual(contributed, {
              _tag: 'SettingControl',
              plugin: 'secrets',
              id: 'secrets.reference',
              kind: 'secret-ref',
              title: 'Secret',
              source: { _tag: 'Module', path: 'ui/secrets.js' },
            })
          }),
        })
      }).pipe(Effect.provide(platform)),
    // Boots the local runtime (SQLite, every built-in): ~0.4 s idle, over 2 s at load 30.
    15_000,
  )

  it.effect('shows the alias and whether it is set, then picks another one', () =>
    Effect.gen(function* () {
      const api = server([
        { alias: 'VAPID', set: false },
        { alias: 'BRAVE', set: true },
      ])
      yield* Effect.scoped(
        Effect.gen(function* () {
          const root = yield* control(api.invoke, 'secret:VAPID')
          yield* TestHost.settle
          const trigger = root.get(Locator.attr('data-secret-control', 'inbox.webPush.vapidKey'))
          assert.strictEqual(trigger.attrs?.['data-secret-state'], 'missing')
          assert.include(root.text(), 'VAPID')
          assert.include(root.text(), 'Missing')
          Locator.fire(trigger, 'click')
          yield* TestHost.settle
          assert.strictEqual(one(root, Locator.attr('data-secret-option', 'VAPID'))?.attrs['aria-selected'], 'true')
          Locator.fire(root.get(Locator.attr('data-secret-option', 'BRAVE')), 'click')
          yield* TestHost.settle
          assert.deepStrictEqual(root.emitted, [{ _tag: 'SettingChanged', value: 'secret:BRAVE' }])
          assert.deepStrictEqual(
            api.calls.map(call => call.operation),
            ['secrets.list'],
          )
        }).pipe(Effect.provide(TestHost.layer())),
      )
    }),
  )

  it.effect('an empty field reads Choose a secret, and None takes a set one back out', () =>
    Effect.gen(function* () {
      const api = server([{ alias: 'BRAVE', set: true }])
      yield* Effect.scoped(
        Effect.gen(function* () {
          const empty = yield* control(api.invoke, null)
          yield* TestHost.settle
          assert.include(empty.text(), 'Choose a secret')
          assert.isUndefined(one(empty, Locator.attr('data-secret-option-none')), 'nothing to take out')
        }).pipe(Effect.provide(TestHost.layer())),
      )
      yield* Effect.scoped(
        Effect.gen(function* () {
          const root = yield* control(api.invoke, 'secret:BRAVE')
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secret-control')), 'click')
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secret-option-none')), 'click')
          yield* TestHost.settle
          assert.deepStrictEqual(root.emitted, [{ _tag: 'SettingChanged', value: null }])
        }).pipe(Effect.provide(TestHost.layer())),
      )
    }),
  )

  it.effect('creates a new secret named after the setting, stores it once and never draws the value', () =>
    Effect.gen(function* () {
      const api = server([{ alias: 'BRAVE', set: true }])
      yield* Effect.scoped(
        Effect.gen(function* () {
          const root = yield* control(api.invoke, null)
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secret-control')), 'click')
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secret-new')), 'click')
          yield* TestHost.settle
          // The name a person would pick: the setting's own name, as a variable.
          assert.strictEqual(root.get(Locator.attr('data-secret-name')).props?.['value'], 'VAPID_KEY')
          const field = root.get(Locator.attr('data-secret-value'))
          assert.strictEqual(field.attrs?.['type'], 'password')
          Locator.fire(field, 'input', { value })
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secret-save')), 'click')
          yield* TestHost.settle
          assert.deepStrictEqual(api.calls[1], { operation: 'secrets.set', input: { alias: 'VAPID_KEY', value } })
          assert.deepStrictEqual(root.emitted, [{ _tag: 'SettingChanged', value: 'secret:VAPID_KEY' }])
          assert.isFalse(
            strings(root.container).some(text => text.includes(value)),
            'the pasted value leaves the control once stored',
          )
        }).pipe(Effect.provide(TestHost.layer())),
      )
    }),
  )

  it.effect('names each key’s store, the settings that use it and when it was replaced and used; arrow keys and Enter pick', () =>
    Effect.gen(function* () {
      const api = server([
        {
          alias: 'ANTHROPIC_API_KEY',
          set: true,
          uses: [{ source: 'accounts', where: 'accounts.acc_7' }],
          updatedAt: now - 120 * minute,
          lastUsedAt: now - 5 * minute,
        },
        { alias: 'TYPESAFE_API_KEY', set: true, uses: [{ source: 'installation', where: 'plugins.builtin.decide.config.jev.credential' }] },
      ])
      yield* Effect.scoped(
        Effect.gen(function* () {
          const root = yield* control(api.invoke, null)
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secret-control')), 'click')
          yield* TestHost.settle
          const anthropic = strings(root.get(Locator.attr('data-secret-option', 'ANTHROPIC_API_KEY'))).join(' ')
          assert.include(anthropic, 'env')
          assert.include(anthropic, 'Used by accounts.acc_7')
          assert.include(anthropic, 'Updated 2h ago')
          assert.include(anthropic, 'Used 5m ago')
          const typesafe = strings(root.get(Locator.attr('data-secret-option', 'TYPESAFE_API_KEY'))).join(' ')
          assert.include(typesafe, 'Used by decide.jev.credential')
          assert.include(typesafe, 'Never used')
          // The filter finds a key by the setting that uses it.
          Locator.fire(root.get(Locator.attr('data-secret-filter')), 'input', { value: 'jev' })
          yield* TestHost.settle
          assert.deepStrictEqual(
            Locator.all(root.container, Locator.attr('data-secret-option')).map(option => option.attrs['data-secret-option']),
            ['TYPESAFE_API_KEY'],
          )
          Locator.fire(root.get(Locator.attr('data-secret-filter')), 'input', { value: '' })
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secret-filter')), 'keydown', { key: 'ArrowDown' })
          yield* TestHost.settle
          Locator.fire(root.get(Locator.attr('data-secret-filter')), 'keydown', { key: 'Enter' })
          yield* TestHost.settle
          assert.deepStrictEqual(root.emitted, [{ _tag: 'SettingChanged', value: 'secret:TYPESAFE_API_KEY' }])
        }).pipe(Effect.provide(TestHost.layer())),
      )
    }),
  )
})
