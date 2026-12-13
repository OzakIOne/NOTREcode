import { Option, Schema } from 'effect'
import type { CatalogData, CatalogPlugin, CatalogPreset, CatalogSetting, JsonValue } from './catalog.ts'

export type { JsonValue } from './catalog.ts'

/**
 * The profile builder's model, shared by the docs page (browser) and its tests: what the user
 * changed from the defaults, and the three ways to apply it. No Effect and no Node APIs, so a page bundles only this.
 */

export interface BuilderState {
  /** Built-in switches that differ from their default, by plugin id. */
  readonly switches: ReadonlyMap<string, boolean>
  /** Setting values that differ from their default, by key (`goals.defaultMaxRounds`). */
  readonly values: ReadonlyMap<string, JsonValue>
}

const emptyState: BuilderState = { switches: new Map(), values: new Map() }

type Change =
  | { readonly _tag: 'Switch'; readonly plugin: string; readonly enabled: boolean }
  | { readonly _tag: 'Setting'; readonly plugin: string; readonly key: string; readonly from: JsonValue; readonly to: JsonValue }

const sameJson = (left: JsonValue, right: JsonValue) => JSON.stringify(left) === JSON.stringify(right)

const isEnabled = (plugin: CatalogPlugin, state: BuilderState) => state.switches.get(plugin.id) ?? plugin.enabledByDefault

/** Settings the builder can write: not the switch itself (that is the plugin toggle), not secrets, not a whole-config blob. */
const editableSettings = (plugin: CatalogPlugin) =>
  plugin.settings.filter(setting => setting.key !== `${plugin.id}.enabled` && !setting.secret && setting.control._tag !== 'Json')

/** Why a value does not fit the setting, or `undefined` when it does. */
const invalidValue = (setting: CatalogSetting, value: JsonValue): string | undefined => {
  const control = setting.control
  if (control._tag === 'Boolean') return typeof value === 'boolean' ? undefined : 'expects true or false'
  if (control._tag === 'Choice')
    return typeof value === 'string' && control.choices.includes(value) ? undefined : `expects one of ${control.choices.join(', ')}`
  if (control._tag === 'Number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return 'expects a number'
    if (control.integer && !Number.isInteger(value)) return 'expects a whole number'
    if (control.minimum !== null && value < control.minimum) return `expects at least ${control.minimum}`
    if (control.maximum !== null && value > control.maximum) return `expects at most ${control.maximum}`
    return undefined
  }
  if (control._tag === 'Text') return typeof value === 'string' ? undefined : 'expects text'
  return 'edit this one with notre config set'
}

/**
 * What differs from a fresh installation, in catalog order: switches first, then the settings of plugins that end up
 * on. A value equal to its default, invalid, or set on a plugin that ends up off is not a change.
 */
const changes = (catalog: CatalogData, state: BuilderState): ReadonlyArray<Change> =>
  catalog.plugins.flatMap(plugin => {
    const enabled = isEnabled(plugin, state)
    const switched: ReadonlyArray<Change> = enabled === plugin.enabledByDefault ? [] : [{ _tag: 'Switch', plugin: plugin.id, enabled }]
    if (!enabled) return switched
    const settings = editableSettings(plugin).flatMap((setting): ReadonlyArray<Change> => {
      const value = state.values.get(setting.key)
      if (value === undefined || sameJson(value, setting.default) || invalidValue(setting, value) !== undefined) return []
      return [{ _tag: 'Setting', plugin: plugin.id, key: setting.key, from: setting.default, to: value }]
    })
    return [...switched, ...settings]
  })

const settingOf = (catalog: CatalogData, key: string) => catalog.plugins.flatMap(plugin => plugin.settings).find(setting => setting.key === key)

/** `notre config export`'s document (format `notrecode.config`, version 1) for these changes, every value at installation scope. */
const exportDocument = (options: { readonly catalog: CatalogData; readonly state: BuilderState; readonly exportedAt: string }) => {
  const list = changes(options.catalog, options.state)
  return {
    format: 'notrecode.config',
    version: 1,
    exportedAt: options.exportedAt,
    selection: { plugins: null, keys: null },
    settings: list.map(change =>
      change._tag === 'Switch'
        ? { key: `${change.plugin}.enabled`, scope: 'installation', value: change.enabled }
        : { key: change.key, scope: 'installation', value: change.to },
    ),
    plugins: {
      builtin: list.flatMap(change => (change._tag === 'Switch' ? [{ id: change.plugin, enabled: change.enabled, enabledByDefault: !change.enabled }] : [])),
      directories: [],
      installed: [],
    },
    secrets: [],
  }
}

type MutableJson = { [key: string]: JsonValue | MutableJson }

const isObject = (value: JsonValue | MutableJson | undefined): value is MutableJson => typeof value === 'object' && value !== null && !Array.isArray(value)

const setAt = (target: MutableJson, path: ReadonlyArray<string>, value: JsonValue) => {
  let cursor = target
  for (const segment of path.slice(0, -1)) {
    const next = cursor[segment]
    if (isObject(next)) cursor = next
    else {
      const created: MutableJson = {}
      cursor[segment] = created
      cursor = created
    }
  }
  const last = path.at(-1)
  if (last !== undefined) cursor[last] = value
}

const profileNamePattern = /^[a-z0-9][a-z0-9-]{0,39}$/u

/**
 * A named profile file (`.notrecode/profiles/<name>.json`, format `notrecode.profile`): the same changes written where a
 * config file keeps them (`plugins.builtin.<id>.enabled|config.<field>`). Settings a project file may not hold stay out.
 */
const profileFile = (options: { readonly catalog: CatalogData; readonly state: BuilderState; readonly name: string; readonly description: string }) => {
  const config: MutableJson = {}
  for (const change of changes(options.catalog, options.state)) {
    if (change._tag === 'Switch') {
      setAt(config, ['plugins', 'builtin', change.plugin, 'enabled'], change.enabled)
      continue
    }
    const setting = settingOf(options.catalog, change.key)
    if (setting !== undefined && setting.scopes.includes('project')) setAt(config, setting.path, change.to)
  }
  return {
    format: 'notrecode.profile',
    version: 1,
    name: options.name,
    ...(options.description.trim() === '' ? {} : { description: options.description.trim() }),
    config,
  }
}

const base64Url = (bytes: Uint8Array) => {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '')
}

/**
 * `<prefix><base64url(gzip(json))>`: the encoding `notre config export --share` (`notre1.`) and `notre profiles export`
 * (`notreprofile1.`) print, done in the browser.
 */
const shareString = async <A>(prefix: 'notre1.' | 'notreprofile1.', document: A) => {
  const compressed = new Blob([JSON.stringify(document)]).stream().pipeThrough(new CompressionStream('gzip'))
  return `${prefix}${base64Url(new Uint8Array(await new Response(compressed).arrayBuffer()))}`
}

/** Every built-in switched on: the "everything" preset. */
const everythingOn = (catalog: CatalogData): BuilderState => ({
  switches: new Map(catalog.plugins.filter(plugin => !plugin.enabledByDefault).map(plugin => [plugin.id, true] as const)),
  values: new Map(),
})

/** A built-in profile (`minimal`, `full`) as a starting point: its switches, nothing else. */
const presetState = (catalog: CatalogData, preset: CatalogPreset): BuilderState => {
  const plugins = new Map(catalog.plugins.map(plugin => [plugin.id, plugin] as const))
  const switches = new Map<string, boolean>()
  for (const [ids, enabled] of [
    [preset.enables, true],
    [preset.disables, false],
  ] as const)
    for (const id of ids) if (plugins.get(id)?.enabledByDefault === !enabled) switches.set(id, enabled)
  return { switches, values: new Map() }
}

/** One POSIX shell word: an apostrophe inside a single-quoted string is written `'\''`. */
const shellQuoted = (text: string) => `'${text.replaceAll("'", "'\\''")}'`

/** One `notre config set` line per change: the manual way to apply the same thing. */
const setCommands = (catalog: CatalogData, state: BuilderState) =>
  changes(catalog, state).map(change =>
    change._tag === 'Switch'
      ? `notre config set ${change.plugin}.enabled ${change.enabled}`
      : `notre config set ${change.key} ${shellQuoted(JSON.stringify(change.to))}`,
  )

/**
 * The state in the URL fragment, so a configuration can be linked: `on=a,b&off=c&set.<key>=<json>`. Unknown plugins
 * and keys are dropped when the page reads it back.
 */
const stateToHash = (state: BuilderState) => {
  const params = new URLSearchParams()
  const on = [...state.switches].filter(([, enabled]) => enabled).map(([id]) => id)
  const off = [...state.switches].filter(([, enabled]) => !enabled).map(([id]) => id)
  if (on.length > 0) params.set('on', on.sort().join(','))
  if (off.length > 0) params.set('off', off.sort().join(','))
  for (const [key, value] of [...state.values].sort(([left], [right]) => (left < right ? -1 : 1))) params.set(`set.${key}`, JSON.stringify(value))
  return params.toString()
}

/** A JSON value out of the URL fragment: the schema decides, so a bad link is dropped, not half-read. */
const JsonFromText = Schema.fromJsonString(Schema.Json)
const parseJson = (text: string): JsonValue | undefined => Option.getOrUndefined(Schema.decodeUnknownOption(JsonFromText)(text))

const stateFromHash = (catalog: CatalogData, hash: string): BuilderState => {
  const params = new URLSearchParams(hash.replace(/^#/u, ''))
  const plugins = new Map(catalog.plugins.map(plugin => [plugin.id, plugin] as const))
  const switches = new Map<string, boolean>()
  for (const [name, enabled] of [
    ['on', true],
    ['off', false],
  ] as const)
    for (const id of (params.get(name) ?? '').split(',')) {
      const plugin = plugins.get(id)
      if (plugin !== undefined && plugin.enabledByDefault !== enabled) switches.set(id, enabled)
    }
  const values = new Map<string, JsonValue>()
  for (const [name, text] of params) {
    if (!name.startsWith('set.')) continue
    const setting = settingOf(catalog, name.slice('set.'.length))
    const value = parseJson(text)
    if (setting !== undefined && value !== undefined && invalidValue(setting, value) === undefined) values.set(setting.key, value)
  }
  return { switches, values }
}

/** The builder's model: pure functions over the catalog data and a state, for the page and its tests. */
export const ProfileBuilder = {
  emptyState,
  isEnabled,
  editableSettings,
  invalidValue,
  changes,
  exportDocument,
  profileNamePattern,
  profileFile,
  shareString,
  everythingOn,
  presetState,
  setCommands,
  stateToHash,
  stateFromHash,
}
