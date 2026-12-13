// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { EffectiveSetting, SettingInfo } from '@notrecode/config/contracts'
import { Effect, Schema } from 'effect'
import { ConfigMessage, ConfigNoDeps, LoadConfig, SetConfigValue } from '../src/ui/settings-form.ts'

/**
 * The settings form is drawn by every view that shows a plugin's settings (the Settings section, Settings › Plugins, a
 * plugin panel's Settings tab), so two of them can be open at once: each keeps its own drafts and its own writes.
 */

const regionsSchema = {
  ...Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Json))(
    JSON.parse(
      JSON.stringify(
        Schema.toJsonSchemaDocument(
          Schema.Record(
            Schema.String,
            Schema.Struct({
              hidden: Schema.optionalKey(Schema.Array(Schema.String)),
              order: Schema.optionalKey(Schema.Array(Schema.String)),
              shown: Schema.optionalKey(Schema.Array(Schema.String)),
            }),
          ),
        ).schema,
      ),
    ),
  ),
  'x-regions': { 'statusbar.items': { title: 'Status bar', slot: 'statusbar.items' } },
} satisfies Schema.Json

const regions: SettingInfo = {
  key: 'web.regions',
  plugin: 'web',
  description: '',
  path: ['web', 'regions'],
  scopes: ['installation'],
  saves: 'installation',
  apply: 'live',
  secret: false,
  hasDefault: true,
  default: {},
  env: null,
  jsonSchema: regionsSchema,
}

const value = { 'statusbar.items': { hidden: [], shown: [], order: ['host-monitor.memory', 'host-monitor.cpu'] } }

const effective: EffectiveSetting = {
  key: 'web.regions',
  plugin: 'web',
  source: 'installation',
  value,
  default: {},
  hasDefault: true,
  modified: true,
  layers: [],
  apply: 'live',
  scopes: ['installation'],
  secret: false,
  description: '',
  note: null,
}

const loaded = ConfigMessage.Loaded({
  plugins: [{ id: 'web', title: 'Web', description: '', settings: [regions] }],
  slotItems: {
    'statusbar.items': [
      { id: 'host-monitor.memory', title: 'Memory', plugin: 'host-monitor' },
      { id: 'host-monitor.cpu', title: 'CPU', plugin: 'host-monitor' },
    ],
  },
  pluginNames: { 'host-monitor': 'Host monitor' },
  settings: [effective],
  themes: [],
})

const props = { plugin: 'web', query: '', modifiedOnly: false }

const shown = (id: string) =>
  Locator.inside(
    Locator.inside(Locator.attr('data-region-card', 'statusbar.items'), Locator.attr('data-region-zone', 'shown')),
    Locator.attr('data-region-item', id),
  )

const hide = (id: string) =>
  Locator.inside(
    Locator.inside(Locator.attr('data-region-card', 'statusbar.items'), Locator.attr('data-region-zone', 'shown')),
    Locator.attr('data-region-item-action', `${id}/hide`),
  )

describe('settings form', () => {
  it.effect('two forms of one plugin keep their own state: a write from one leaves the other as it was', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(ConfigNoDeps, props)
      const second = yield* HtmlScene.make(ConfigNoDeps, props)
      first.resolve(LoadConfig, loaded)
      second.resolve(LoadConfig, loaded)

      first.click(hide('host-monitor.memory'))

      const writes = (scene: typeof first) => scene.pending.filter(entry => entry.command.name === 'config-island/SetConfigValue').length
      assert.strictEqual(writes(first), 1, 'the first form saved its Hide')
      assert.strictEqual(writes(second), 0, 'the second form sent nothing')
      second.expect(shown('host-monitor.memory')).toExist().expect(shown('host-monitor.cpu')).toExist()

      first.resolve(SetConfigValue, ConfigMessage.Saved({ key: 'web.regions', notice: 'Saved' })).resolve(LoadConfig, loaded)
    }),
  )
})
