// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { EffectiveSetting, SettingInfo } from '@notrecode/config/contracts'
import { Effect, Schema } from 'effect'
import { SettingShape } from '@notrecode/web-plugin/settings-form/shape'
import { ConfigMessage, ConfigNoDeps, LoadConfig, SetConfigValue } from '../src/ui/settings-form.ts'

/**
 * Settings › General › Page regions after the r85 forms round (owner: a record keyed by region id, each region three token
 * lists of raw ids). `web.regions` names each of the page's regions (`x-regions`: its title and slot), and the item
 * names come from the registry (`ui.contributions`), as a plugin renaming one shows: one card per region, the names in
 * Shown, the rest in Available, the id
 * on the caption only, and an item whose plugin is not loaded kept where it is with the id it has.
 */

const jsonOf = (schema: Schema.Top): Schema.Json =>
  Schema.decodeUnknownSync(Schema.Json)(JSON.parse(JSON.stringify(Schema.toJsonSchemaDocument(schema).schema)))

/** The same JSON Schema as a record: a document's own shape, checked here rather than asserted at each use. */
const jsonRecordOf = (schema: Schema.Top): Readonly<Record<string, Schema.Json>> => {
  const json = jsonOf(schema)
  if (typeof json !== 'object' || json === null || Array.isArray(json)) throw new Error('a JSON Schema document is an object')
  return Object.fromEntries(Object.entries(json))
}

/** `web.regions`' schema as the registry sends it: its item source and the page's own region names. */
const regionsSchema = {
  ...jsonRecordOf(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        hidden: Schema.optionalKey(Schema.Array(Schema.String)),
        order: Schema.optionalKey(Schema.Array(Schema.String)),
        shown: Schema.optionalKey(Schema.Array(Schema.String)),
      }),
    ),
  ),
  'x-regions': {
    'statusbar.items': { title: 'Status bar', slot: 'statusbar.items' },
    'shell.notices': { title: 'Notices', slot: 'shell.notices' },
  },
} satisfies Schema.Json

const info = (fields: { readonly key: string; readonly jsonSchema: Readonly<Record<string, Schema.Json>> }): SettingInfo => ({
  plugin: 'web',
  description: '',
  path: fields.key.split('.'),
  scopes: ['installation'],
  saves: 'installation',
  apply: 'live',
  secret: false,
  hasDefault: true,
  default: {},
  env: null,
  ...fields,
})

/** One load, list of settings fresh drawn: `Loaded` keeps the previous list, so a case that must not double a setting builds its own. */
/** The slot items a load carries, as `Loaded` takes them: by slot, each with its id, title and plugin. */
type Slots = Readonly<Record<string, ReadonlyArray<{ readonly id: string; readonly title: string; readonly plugin: string }>>>

const fresh = (
  values: Readonly<Record<string, Schema.Json>>,
  extra: { readonly slotItems?: Slots; readonly pluginNames?: Readonly<Record<string, string>> } = {},
) =>
  ConfigMessage.Loaded({
    plugins: [{ id: 'web', title: 'Web', description: '', settings: infos }],
    settings: Object.entries(values).map(([key, value]) => setting(key, value)),
    themes: [],
    ...extra,
  })

const setting = (key: string, value: Schema.Json): EffectiveSetting =>
  ({
    plugin: 'web',
    source: 'installation',
    default: {},
    hasDefault: true,
    modified: true,
    layers: [],
    apply: 'live',
    scopes: ['installation'],
    secret: false,
    description: '',
    note: null,
    key,
    value,
  }) satisfies EffectiveSetting

/** `web.regions`' JSON Schema as the registry sends it: the layout record, its items' source and the page's regions. */
const infos = [info({ key: 'web.regions', jsonSchema: regionsSchema })]

/** The items the registry holds for the status bar, as their plugins declare them. */
const slotItems = [
  { id: 'host-monitor.memory', title: 'Memory', plugin: 'host-monitor' },
  { id: 'sessions', title: 'Session length', plugin: 'sessions' },
  { id: 'host-monitor.cpu', title: 'CPU', plugin: 'host-monitor' },
]

const loaded = ConfigMessage.Loaded({
  plugins: [{ id: 'web', title: 'Web', description: '', settings: infos }],
  slotItems: { 'statusbar.items': slotItems },
  pluginNames: { 'host-monitor': 'Host monitor', sessions: 'Sessions' },
  settings: [setting('web.regions', { 'statusbar.items': { hidden: ['sessions'], shown: ['host-monitor.cpu'], order: ['host-monitor.memory'] } })],
  themes: [],
})

const card = (region: string) => Locator.attr('data-region-card', region)
const zone = (region: string, shown: 'shown' | 'available') => Locator.inside(card(region), Locator.attr('data-region-zone', shown))
const zoneItem = (region: string, shown: 'shown' | 'available', id: string) => Locator.inside(zone(region, shown), Locator.attr('data-region-item', id))

describe('Settings › Page regions is one card per region with names, not three lists of ids', () => {
  it('the shape keeps each region’s own name and slot; item names come from the registry, never from here', () => {
    const shape = SettingShape.of(infos[0]?.jsonSchema ?? null)
    assert.strictEqual(shape.kind, 'record')
    if (shape.kind !== 'record') return
    assert.deepStrictEqual(
      [...(shape.regions ?? new Map())],
      [
        ['statusbar.items', { title: 'Status bar', slot: 'statusbar.items' }],
        ['shell.notices', { title: 'Notices', slot: 'shell.notices' }],
      ],
    )
  })

  it.effect('a card per region splits the region into Shown and Available, under each item’s own name', () =>
    Effect.gen(function* () {
      // General is the web UI's own settings: the form scoped to `web` draws it.
      const s = yield* HtmlScene.make(ConfigNoDeps, { plugin: 'web', query: '', modifiedOnly: false })
      s.resolve(LoadConfig, loaded)
        .expect(card('statusbar.items'))
        .toExist()
        // The region's own name as the title, its technical id beside it: the card, not a token list of ids.
        // Its own name and its id head the card; the saved order comes first and the hidden item sits in Available
        // (by its raw id until the slot answers with names).
        .expect(card('statusbar.items'))
        // The name the plugin declares, then the plugin's own name; the id it was declared with stays the fallback.
        .toHaveText(/^Status barShown \(1\)MemoryHost monitor/)
        .expect(zoneItem('statusbar.items', 'shown', 'host-monitor.memory'))
        .toExist()
        .expect(zoneItem('statusbar.items', 'available', 'sessions'))
        .toExist()
        .expect(zoneItem('statusbar.items', 'available', 'sessions'))
        .toExist()
    }),
  )

  it.effect('Hide and Add write the region’s item lists, one click each', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ConfigNoDeps, { plugin: 'web', query: '', modifiedOnly: false })
      s.resolve(LoadConfig, loaded)
        .click(Locator.inside(zone('statusbar.items', 'shown'), Locator.attr('data-region-item-action', 'host-monitor.memory/hide')))
        .expectExact(
          SetConfigValue.make({
            scope: null,
            key: 'web.regions',
            value: { 'statusbar.items': { hidden: ['sessions'], shown: ['host-monitor.cpu'], order: [] } },
          }),
        )
        .resolve(SetConfigValue, ConfigMessage.Saved({ key: 'web.regions', notice: 'Saved' }))
        .resolve(LoadConfig, loaded)
    }),
  )

  it.effect('a plugin renaming its item shows the new name, with no edit to the page', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ConfigNoDeps, { plugin: 'web', query: '', modifiedOnly: false })
      s.resolve(
        LoadConfig,
        fresh(
          { 'web.regions': { 'statusbar.items': { hidden: ['sessions'], shown: [], order: ['host-monitor.memory'] } } },
          // The same item, renamed by its plugin in this build.
          {
            slotItems: { 'statusbar.items': slotItems.map(item => (item.id === 'host-monitor.memory' ? { ...item, title: 'Memory pressure' } : item)) },
            pluginNames: { 'host-monitor': 'Host monitor', sessions: 'Sessions' },
          },
        ),
      )
        .expect(card('statusbar.items'))
        .toHaveText(/Memory pressureHost monitor/)
        // An item nobody declares (a plugin turned off) reads by its id, the generic fallback.
        .expect(zoneItem('statusbar.items', 'shown', 'host-monitor.memory'))
        .toExist()
    }),
  )

  it.effect('an item the registry never declares reads by its id', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ConfigNoDeps, { plugin: 'web', query: '', modifiedOnly: false })
      s.resolve(
        LoadConfig,
        fresh(
          { 'web.regions': { 'statusbar.items': { hidden: [], shown: [], order: ['gone-plugin.chip'] } } },
          { slotItems: { 'statusbar.items': [] }, pluginNames: {} },
        ),
      )
        .expect(zoneItem('statusbar.items', 'shown', 'gone-plugin.chip'))
        .toHaveText(/^gone-plugin\.chip/)
    }),
  )
})
