import * as NodeServices from '@effect/platform-node/NodeServices'
// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { ConfigStores, makeConfigService, SettingsCatalog, withConfigBuiltin } from '@notrecode/config'
import type { EffectiveSetting, PluginSettings } from '@notrecode/config/contracts'
import { distributionBuiltins } from '@notrecode/runtime'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { Effect } from 'effect'
import { describeError } from '@notrecode/web-plugin/errors'
import { ConfigMessage, ConfigNoDeps, LoadSource, SetConfigValue } from '../src/ui/settings-form.ts'

/** The distribution's built-in entries, the runtime's and those its plugin packages carry. */
const builtinPlugins = await Effect.runPromise(distributionBuiltins().pipe(Effect.provide(NodeServices.layer)))

/**
 * Settings › General read the way a person reads it: a group heading says what the plugin is, and a value the runtime
 * refuses explains itself in the field instead of quoting the operation and a command the page cannot run.
 */

const builtins = withConfigBuiltin(builtinPlugins)
const registry = SettingsCatalog.make({ builtins })

const field = Locator.attr('id', 'setting-runs-pollIntervalMillis')
const notice = Locator.attr('id', 'config-notice')

/** The panel's data as the runtime serves it: the real registry and the values the real service resolves. */
const panel = Effect.gen(function* () {
  const service = yield* makeConfigService({
    registry,
    store: yield* ConfigStores.memory([]),
    project: null,
    projectActive: () => Effect.succeed(true),
    env: () => undefined,
    secretExists: () => Effect.succeed(false),
    installedPlugins: Effect.succeed(null),
  })
  const { settings } = yield* service.get({})
  /** The poll interval as a person had saved it, so the field shows a number the runtime would take. */
  const saved = (value: number | null): ReadonlyArray<EffectiveSetting> =>
    settings
      .filter(setting => setting.plugin === 'runs')
      .map(setting => (setting.key === 'runs.pollIntervalMillis' ? { ...setting, value, modified: value !== null, source: 'installation' } : setting))
  // The runtime's own refusal, worded by the page's own error mapping: what the field used to show verbatim.
  const refusal = describeError(yield* Effect.flip(service.set({ key: 'runs.pollIntervalMillis', value: 1 })))

  return { plugins: registry.plugins, settings: saved(1000), saved: (value: number | null) => saved(value), refusal }
})

/** The real registry's lists that declare their known ids (the status bar's chips, the budget's operations): read once, answered unreadable here. */
const unread = ConfigMessage.LoadedSource({ key: 'none', items: null })

const loaded = (data: { readonly plugins: ReadonlyArray<PluginSettings>; readonly settings: ReadonlyArray<EffectiveSetting> }) =>
  ConfigMessage.Loaded({ plugins: data.plugins, settings: data.settings, themes: [] })

describe('Settings › General: plugin titles and a refusal in the field', () => {
  it.effect('a value the runtime refuses says its reason in the field, without the tag or a command', () =>
    Effect.gen(function* () {
      const data = yield* panel
      assert.match(data.refusal, /config is invalid/u, 'the operation names the plugin, as the field used to repeat it')
      assert.match(data.refusal, /notre config/u, 'and hands out a CLI command the page cannot run')

      const s = yield* HtmlScene.make(ConfigNoDeps, { plugin: '', query: '', modifiedOnly: false })
      s.subscription('config:0', loaded(data))
        .resolve(LoadSource, unread)
        .resolve(LoadSource, unread)
        // The declared pickers: operations and accounts ask their own lists, answered unreadable here.
        .resolve(LoadSource, ConfigMessage.LoadedSource({ key: JSON.stringify(['operations.list', null]), items: null }))
        .resolve(LoadSource, ConfigMessage.LoadedSource({ key: JSON.stringify(['accounts.list', null]), items: null }))
        // A group starts closed: its head is what a person presses to reach the fields.
        .click(Locator.attr('id', 'config-group-runs'))
        .change(field, '250')
        .resolve(SetConfigValue, ConfigMessage.Saved({ key: 'runs.pollIntervalMillis', notice: 'Saved runs.pollIntervalMillis.' }))
        .subscription('config:1', loaded({ ...data, settings: data.saved(250) }))
        .expect(notice)
        .toHaveText('Saved runs.pollIntervalMillis.')
        .expect(HtmlLocator.role('button', { name: 'Undo the change to runs.pollIntervalMillis' }))
        .toHaveAttribute('class', buttonClasses.ghostSm)
        .change(field, '500')
        .resolve(SetConfigValue, ConfigMessage.Refused({ key: 'runs.pollIntervalMillis', message: data.refusal }))
        // The notice was about the value before this one: it cannot stay beside a value that was not saved.
        .expect(notice)
        .toHaveText('')
        .expect(HtmlLocator.role('alert'))
        .toHaveText('Expected a value between 10 and 3600000')

      const alert = Locator.textOf(s.get(HtmlLocator.role('alert')))
      assert.notMatch(alert, /config is invalid|notre /u, 'neither the operation nor a command reaches the field')
    }),
  )

  it.effect('a value the field itself refuses says what it takes, and the Saved notice goes too', () =>
    Effect.gen(function* () {
      const data = yield* panel
      const s = yield* HtmlScene.make(ConfigNoDeps, { plugin: '', query: '', modifiedOnly: false })
      s.subscription('config:0', loaded(data))
        .resolve(LoadSource, unread)
        .resolve(LoadSource, unread)
        // The declared pickers: operations and accounts ask their own lists, answered unreadable here.
        .resolve(LoadSource, ConfigMessage.LoadedSource({ key: JSON.stringify(['operations.list', null]), items: null }))
        .resolve(LoadSource, ConfigMessage.LoadedSource({ key: JSON.stringify(['accounts.list', null]), items: null }))
        // A group starts closed: its head is what a person presses to reach the fields.
        .click(Locator.attr('id', 'config-group-runs'))
        .change(field, '250')
        .resolve(SetConfigValue, ConfigMessage.Saved({ key: 'runs.pollIntervalMillis', notice: 'Saved runs.pollIntervalMillis.' }))
        .subscription('config:1', loaded({ ...data, settings: data.saved(250) }))
        .expect(notice)
        .toHaveText('Saved runs.pollIntervalMillis.')
        // Refused before it is sent: the earlier notice is about a value this one did not keep.
        .change(field, '1')
        .expect(notice)
        .toHaveText('')
        .expect(HtmlLocator.role('alert'))
        .toHaveText('The value must be a whole number from 10 to 3600000. Enter one in that range, or Reset.')
    }),
  )

  it.effect('each group heading is the plugin title under its description, with the id on a smaller line', () =>
    Effect.gen(function* () {
      const data = yield* panel
      const runs = data.plugins.find(plugin => plugin.id === 'runs')
      assert.isDefined(runs, 'the registry lists the runs plugin')
      assert.strictEqual(runs?.title, 'Runs')

      const s = yield* HtmlScene.make(ConfigNoDeps, { plugin: '', query: '', modifiedOnly: false })
      s.subscription('config:0', loaded(data))
        .resolve(LoadSource, unread)
        .resolve(LoadSource, unread)
        // The declared pickers: operations and accounts ask their own lists, answered unreadable here.
        .resolve(LoadSource, ConfigMessage.LoadedSource({ key: JSON.stringify(['operations.list', null]), items: null }))
        .resolve(LoadSource, ConfigMessage.LoadedSource({ key: JSON.stringify(['accounts.list', null]), items: null }))
        .expect(Locator.attr('id', 'config-group-runs-title'))
        .toHaveText('Runs')
      const heading = Locator.textOf(s.get(Locator.attr('id', 'config-group-runs-title')))
      assert.notStrictEqual(heading, 'runs', 'a heading is not the raw plugin id')
      assert.include(Locator.textOf(s.get(Locator.attr('data-plugin', 'runs'))), runs?.description ?? '<no description>')
    }),
  )

  it.effect('a failed first read says why, and the wait line no longer says it is reading', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ConfigNoDeps, { plugin: '', query: '', modifiedOnly: false })
      // The form says it is reading under the target row, never above it (settings-wait-line.effect.test.ts).
      s.expect(Locator.attr('id', 'config-wait')).toHaveText('Reading settings…')
      s.subscription('config:0', ConfigMessage.Failed({ message: 'boom' }))
      s.expect(HtmlLocator.role('alert')).toHaveText(/^Couldn’t read the settings\. Nothing was changed\.\s*Boom\.\s*Retry$/u)
      s.expect(Locator.attr('id', 'config-wait')).toBeAbsent()
      s.expect(Locator.attr('id', 'config-count')).toHaveText('')
      s.click(HtmlLocator.role('button', { name: 'Retry' }))
      s.expect(HtmlLocator.role('alert')).toBeAbsent()
      s.expect(Locator.attr('id', 'config-wait')).toHaveText('Reading settings…')
      s.subscription('config:1', ConfigMessage.Failed({ message: 'boom' }))
    }),
  )
})
