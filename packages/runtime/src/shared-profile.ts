import type { Schema } from 'effect'
import type { UserProfileFile } from './config.ts'

/** Top-level config fields that live in the installation or in a person's own profile, never in a project, by built-in id (`BuiltinPlugin.homeSettings`). */
export type HomeSettings = ReadonlyMap<string, ReadonlyArray<string>>

/** One home-only field a settings document adds or changes, by its setting key and its dotted path. */
interface HomeSettingChange {
  readonly key: string
  readonly path: string
}

/** The home-only field maps and change checks shared by boot, the config plugin and the plugin manager. */
export class HomeSettingsRules {
  /** The `homeSettings` fields of a built-in list, by id; an entry that declares none is left out. */
  static readonly of = (entries: ReadonlyArray<{ readonly id: string; readonly homeSettings?: ReadonlyArray<string> }>): HomeSettings =>
    new Map<string, ReadonlyArray<string>>(
      entries.flatMap(entry => (entry.homeSettings === undefined || entry.homeSettings.length === 0 ? [] : [[entry.id, entry.homeSettings] as const])),
    )

  /**
   * The first home-only field `after` adds or changes against `before`, by built-in id; `undefined` when none. A field
   * `after` removes is not a change, so a file that already holds one can be repaired or saved around.
   */
  static readonly change = (options: {
    readonly before: Schema.Json | undefined
    readonly after: Schema.Json | undefined
    readonly homeSettings: HomeSettings
  }): HomeSettingChange | undefined => {
    const plugins = isRecord(options.after) ? options.after['plugins'] : undefined
    const builtin = isRecord(plugins) ? plugins['builtin'] : undefined
    if (!isRecord(builtin)) return undefined
    for (const id of Object.keys(builtin)) {
      const fields = options.homeSettings.get(id)
      if (fields === undefined || fields.length === 0) continue
      const afterConfig = builtinConfigOf(options.after, id)
      if (afterConfig === undefined) continue
      const beforeConfig = builtinConfigOf(options.before, id)
      const field = fields.find(name => Object.hasOwn(afterConfig, name) && !sameJson(afterConfig[name], beforeConfig?.[name]))
      if (field !== undefined) return { key: `${id}.${field}`, path: `plugins.builtin.${id}.config.${field}` }
    }
    return undefined
  }
}

/**
 * What one shared profile may not carry. A profile committed at `<project>/.notrecode/profiles/<name>.json` is shared
 * with every collaborator, so it holds plugins and general settings: never a person's accounts, the alias of one of
 * their secrets, a model choice, the path of a file that exists on one machine, or a setting only the installation
 * or a person's own profile holds. The home profile of the same name layers those over it.
 */
export type SharedProfileProblem = {
  readonly kind: 'accounts' | 'secret' | 'model' | 'machine-path' | 'home-setting'
  /** The dotted path inside the document (`config.plugins.builtin.models.config.accounts.0.key`), or `accounts`. */
  readonly path: string
  /** The offending string for a machine path; nothing the other four kinds name is safe to print. */
  readonly value: string | null
}

/** The `config` subtree that is wholly a model choice: accounts, the default model, routes and prices. */
const MODELS_CONFIG = 'plugins.builtin.models.config'

/** The `config` subtree where a key named `model` or `defaultModel` chooses a model. */
const AGENT_LOOP_CONFIG = 'plugins.builtin.agent-loop.config'

/** The object keys that choose a model, anywhere under `AGENT_LOOP_CONFIG`. */
const MODEL_KEYS: ReadonlySet<string> = new Set(['model', 'defaultModel'])

/** One value of the walk, with the dotted path it sits at, so a problem can name the setting it found. */
type Walked = { readonly value: Schema.Json; readonly at: string }

/** One step down: the key (an index for an array item) and the value it reaches. */
type Child = { readonly key: string; readonly node: Walked }

/** A value's children in document order: array items by index, object keys in insertion order, a scalar none. */
const childrenOf = (node: Walked): ReadonlyArray<Child> =>
  Array.isArray(node.value)
    ? node.value.map((each, index) => ({ key: String(index), node: { value: each, at: `${node.at}.${index}` } }))
    : typeof node.value === 'object' && node.value !== null
      ? Object.entries(node.value).map(([key, each]) => ({ key, node: { value: each, at: `${node.at}.${key}` } }))
      : []

/**
 * The dotted paths of every `secret:ALIAS` reference a JSON value holds
 * (`config.plugins.builtin.models.config.accounts.0.key`). A profile committed in a project may hold none: the value
 * never appears in config, but the alias names a person's secret, and the file is shared.
 */
const secretReferencesIn = (node: Walked): ReadonlyArray<string> =>
  typeof node.value === 'string' ? (node.value.startsWith('secret:') ? [node.at] : []) : childrenOf(node).flatMap(child => secretReferencesIn(child.node))

/** The path of the first scalar under `node`: what a model subtree reports, the subtree itself when it holds none. */
const firstLeafPath = (node: Walked): string => {
  const first = childrenOf(node)[0]
  return first === undefined ? node.at : firstLeafPath(first.node)
}

const modelChoiceIn = (node: Walked, prefix: string): string | undefined => {
  // The whole models config chooses a model, whichever of its settings comes first.
  if (node.at === `${prefix}.${MODELS_CONFIG}`) return firstLeafPath(node)
  const agentLoop = `${prefix}.${AGENT_LOOP_CONFIG}`
  const inAgentLoop = node.at === agentLoop || node.at.startsWith(`${agentLoop}.`)
  for (const child of childrenOf(node)) {
    if (inAgentLoop && MODEL_KEYS.has(child.key)) return child.node.at
    const found = modelChoiceIn(child.node, prefix)
    if (found !== undefined) return found
  }
  return undefined
}

/** A path one machine owns: absolute, home-relative, or a Windows drive, outside the project everyone shares. */
const isMachinePath = (value: string, root: string | null): boolean => {
  if (!(value.startsWith('/') || value.startsWith('~/') || /^[A-Za-z]:[\\/]/.test(value))) return false
  return root === null || !(value === root || value.startsWith(`${root}/`))
}

const machinePathIn = (node: Walked, root: string | null): { readonly path: string; readonly value: string } | undefined => {
  if (typeof node.value === 'string') return isMachinePath(node.value, root) ? { path: node.at, value: node.value } : undefined
  for (const child of childrenOf(node)) {
    const found = machinePathIn(child.node, root)
    if (found !== undefined) return found
  }
  return undefined
}

const isRecord = (value: Schema.Json | undefined): value is { readonly [key: string]: Schema.Json } =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const sameJson = (left: Schema.Json | undefined, right: Schema.Json | undefined) => JSON.stringify(left) === JSON.stringify(right)

/** The `config` object of one built-in in a settings document (`plugins.builtin.<id>.config`), when it is an object. */
const builtinConfigOf = (document: Schema.Json | undefined, id: string) => {
  const plugins = isRecord(document) ? document['plugins'] : undefined
  const builtin = isRecord(plugins) ? plugins['builtin'] : undefined
  const entry = isRecord(builtin) ? builtin[id] : undefined
  return isRecord(entry) && isRecord(entry['config']) ? entry['config'] : undefined
}

/** The first field under `plugins.builtin.<id>.config` that only the installation or a person's own profile may hold. */
const homeSettingIn = (options: { readonly at: string; readonly config: Schema.Json | undefined; readonly homeSettings: HomeSettings }): string | undefined => {
  const change = HomeSettingsRules.change({ before: undefined, after: options.config, homeSettings: options.homeSettings })
  return change === undefined ? undefined : `${options.at}.${change.path}`
}

/**
 * The first personal value under one `config` object: a `secret:ALIAS` reference, then a model choice, then a machine
 * path, then a home-only setting, each depth-first in document order. `at` is the path the object sits at (`config`,
 * `imports.team/team-default.config`), so a problem names the setting a collaborator would see.
 */
const personalValueIn = (options: {
  readonly at: string
  readonly config: Schema.Json | undefined
  readonly project: string | null
  readonly homeSettings: HomeSettings
}) => {
  const root: Walked = { value: options.config ?? {}, at: options.at }
  const secret = secretReferencesIn(root)[0]
  if (secret !== undefined) return { kind: 'secret', path: secret, value: null } as const
  const model = modelChoiceIn(root, options.at)
  if (model !== undefined) return { kind: 'model', path: model, value: null } as const
  const machine = machinePathIn(root, options.project)
  if (machine !== undefined) return { kind: 'machine-path', path: machine.path, value: machine.value } as const
  const home = homeSettingIn({ at: options.at, config: options.config, homeSettings: options.homeSettings })
  if (home !== undefined) return { kind: 'home-setting', path: home, value: null } as const
  return undefined
}

/**
 * The first reason this profile may not be committed in a project: accounts, then a secret reference, then a model
 * choice, then a machine path, then a home-only setting, each depth-first in document order, the document's own
 * settings before the snapshots it embeds (an inherited account or approval is as personal as a written one).
 * `project` is the project root a machine path is allowed to name (a path inside the repository is shared by everyone
 * who has it), or `null` when there is none. `homeSettings` names the fields only the installation or a person's own
 * profile may hold, by built-in id. `undefined` means the document is shippable as a shared profile.
 */
export const sharedProfileProblem = (input: {
  readonly document: UserProfileFile
  readonly project: string | null
  readonly homeSettings: HomeSettings
}): SharedProfileProblem | undefined => {
  const document = input.document
  if ((document.accounts?.length ?? 0) > 0) return { kind: 'accounts', path: 'accounts', value: null }
  const project = input.project === null ? null : input.project.replace(/\/+$/, '')
  const own = personalValueIn({ at: 'config', config: document.config, project, homeSettings: input.homeSettings })
  if (own !== undefined) return own
  for (const [key, snapshot] of Object.entries(document.imports ?? {})) {
    if ((snapshot.accounts?.length ?? 0) > 0) return { kind: 'accounts', path: `imports.${key}.accounts`, value: null }
    const embedded = personalValueIn({ at: `imports.${key}.config`, config: snapshot.config, project, homeSettings: input.homeSettings })
    if (embedded !== undefined) return embedded
  }
  return undefined
}
