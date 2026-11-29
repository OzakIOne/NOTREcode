import { CurrentInvocation } from '@maocode/kernel'
import { ConfigLayers, InstallationConfigFile, ProjectConfigFile } from '@maocode/runtime'
import { Clock, Effect, Option, PubSub, Schema, Stream } from 'effect'
import {
  type Applied,
  type ConfigChange,
  ConfigConfirmationRequired,
  type ConfigExport,
  ConfigImportInvalid,
  ConfigKeyUnknown,
  type ConfigScope,
  ConfigScopeRefused,
  ConfigValueInvalid,
  type ExportedPlugins,
  type ExportedSetting,
  type ExportResult,
  type ImportChange,
  type ImportResult,
  type SetResult,
  type WriteResult,
} from './contracts.ts'
import { ConfigShare, SecretReferences } from './portable.ts'
import { type SettingDefinition, SettingsCatalog, type SettingsRegistry, withDeprecation } from './registry.ts'
import { ConfigDocument, type FileLayer, type Layers, type ProfileLayer, resolveSetting, validateDocument } from './resolve.ts'
import type { ConfigStoreShape, ConfigTarget, JsonObject } from './store.ts'

export interface ConfigServiceOptions {
  readonly registry: SettingsRegistry
  readonly store: ConfigStoreShape
  /** The runtime's project; `null` when it runs without one. */
  readonly project: string | null
  /** Whether the runtime loads this project's `.maocode/` (trust); an inactive project layer is shown, never applied. */
  readonly projectActive: (project: string) => Effect.Effect<boolean>
  readonly env: (name: string) => string | undefined
  /** Whether a `secret:ALIAS` resolves here (its value is never read out). */
  readonly secretExists: (alias: string) => Effect.Effect<boolean>
  /** The plugin manager's installed list (`plugins.list`), when one serves it. */
  readonly installedPlugins: Effect.Effect<Schema.Json | null>
  /**
   * Applies what was just written to the running runtime (`LiveConfig.apply`). Without it (a store outside a runtime)
   * writes are only saved.
   */
  readonly applyLive?: Effect.Effect<Applied>
}

/** Settings that loosen or widen what agents may do: only a person changes them, at any scope. */
const humanOnlyKeys = new Set(['approvals.mode', 'trust.default', 'trust.reaskOnChange'])

/** Refuses a non-human caller: approval and trust settings (and profiles that carry them) change only for a person. */
const ensureHuman = (key: string, scope: ConfigScope | 'profile', force = false) =>
  Effect.gen(function* () {
    if (!force && !humanOnlyKeys.has(key)) return
    const invocation = yield* CurrentInvocation
    if (invocation.participant.kind === 'human') return
    return yield* new ConfigScopeRefused({
      key,
      scope: scope === 'profile' ? 'installation' : scope,
      message: `${invocation.participant.kind} "${invocation.participant.id}" cannot change ${key}`,
      hint: `Only a person changes approval and trust settings. Ask the user to run \`mao config set ${key} …\` themselves.`,
    })
  })

const JsonRecord = Schema.Record(Schema.String, Schema.Json)

/**
 * The selected user profile as a file layer, by the runtime's own selection (`ConfigLayers.profile`): `MAOCODE_PROFILE`,
 * the installation's choice for the project, its default, the project's suggestion. `null` when none is selected.
 */
const readProfileLayer = (options: {
  readonly store: ConfigStoreShape
  readonly installation: JsonObject
  readonly project: { readonly path: string; readonly document: JsonObject; readonly active: boolean } | null
  readonly requested: string | undefined
  /** `mao --safe` / `MAOCODE_SAFE=1`: the boot applied no profile, so reads show none either. */
  readonly safe?: boolean
}) =>
  Effect.gen(function* () {
    // The recovery boot layers no profile: a read must not claim a value from one the process ignored.
    if (options.safe === true) return { resolved: null, layer: null }
    const installation = Option.getOrElse(Schema.decodeUnknownOption(InstallationConfigFile)(options.installation), () => ({}))
    const loaded = options.project !== null && options.project.active ? options.project : null
    const projectFile = Option.getOrElse(Schema.decodeUnknownOption(ProjectConfigFile)(loaded?.document ?? {}), () => ({}))
    const resolved = yield* ConfigLayers.profile({
      store: options.store,
      project: loaded?.path ?? null,
      installation,
      projectFile,
      requested: options.requested ?? '',
    }).pipe(
      Effect.mapError(
        error =>
          new ConfigValueInvalid({
            key: 'profile.default',
            message: error.message,
            hint: error._tag === 'InvalidConfig' ? error.hint : 'Check MAOCODE_PROFILE; `mao profiles list` shows the profiles.',
          }),
      ),
    )
    if (resolved === null || resolved.active.source === 'missing') return { resolved, layer: null }
    const document = yield* Effect.orDie(Schema.decodeUnknownEffect(JsonRecord)(resolved.config))
    const chain = resolved.active.chain.length === 0 ? '' : ` (extends ${resolved.active.chain.join(' → ')})`
    const layer: ProfileLayer = {
      document,
      location: `${resolved.active.file ?? `builtin:${resolved.active.name}`}${chain}`,
      active: true,
      name: resolved.active.name,
      suggested: resolved.active.selectedBy === 'project',
    }
    return { resolved, layer }
  })

interface Where {
  readonly project?: string | null | undefined
  readonly thread?: string | undefined
}

const defaultShareMaxBytes = 4096

const isObject = (value: Schema.Json | undefined): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Plugin ids in a plugin manager's list: an array of `{ id }` rows, or an object holding one under `plugins`. */
const rowsOf = (installed: Schema.Json | null): ReadonlyArray<Schema.Json> =>
  Array.isArray(installed) ? installed : isObject(installed) && Array.isArray(installed['plugins']) ? installed['plugins'] : []

const pluginIdsOf = (installed: Schema.Json | null): ReadonlyArray<string> =>
  rowsOf(installed).flatMap(row => (isObject(row) && typeof row['id'] === 'string' ? [row['id']] : []))

/** The list without `kind: 'builtin'` rows: the built-ins ship with every installation, so a share names only what to install. */
const nonBuiltinRows = (installed: Schema.Json | null): Schema.Json | null => {
  if (installed === null) return null
  return rowsOf(installed).filter(row => !(isObject(row) && row['kind'] === 'builtin'))
}

/** What `profiles.*` shares with `config.*`: the person-only guard and the profile layer as `config.get` reads it. */
export class ConfigAccess {
  static readonly ensureHuman = ensureHuman
  static readonly readProfileLayer = readProfileLayer
}

export const makeConfigService = (options: ConfigServiceOptions) =>
  Effect.gen(function* () {
    const registry = options.registry
    const store = options.store
    // audit-justified unbounded-queue: one change per config write, at human speed; watchers need every scope that changed
    const changes = yield* PubSub.unbounded<ConfigChange>()

    const projectOf = (where: Where) => (where.project === undefined ? options.project : where.project)

    const readTarget = (target: ConfigTarget) =>
      Effect.map(
        store.read(target),
        Option.getOrElse((): JsonObject => ({})),
      )

    const readLayers = Effect.fn('config read layers')(function* (where: Where) {
      const project = projectOf(where)
      const safe = (options.env('MAOCODE_SAFE') ?? '') !== ''
      const installation: FileLayer = {
        document: yield* readTarget({ scope: 'installation' }),
        location: store.location({ scope: 'installation' }),
        active: true,
      }
      const projectLayer: FileLayer | null =
        project === null || safe
          ? null
          : {
              document: yield* readTarget({ scope: 'project', project }),
              location: store.location({ scope: 'project', project }),
              active: yield* options.projectActive(project),
            }
      const thread = where.thread
      const threadLayer: FileLayer | null =
        thread === undefined
          ? null
          : { document: yield* readTarget({ scope: 'thread', thread }), location: store.location({ scope: 'thread', thread }), active: true }
      const profile = yield* readProfileLayer({
        store,
        installation: installation.document,
        project: project === null || projectLayer === null ? null : { path: project, document: projectLayer.document, active: projectLayer.active },
        requested: options.env('MAOCODE_PROFILE'),
        safe,
      })
      const layers: Layers = { installation, profile: profile.layer, project: projectLayer, thread: threadLayer, env: options.env }
      return layers
    })

    const definitionOf = (key: string) =>
      Effect.gen(function* () {
        const definition = registry.byKey.get(key)
        if (definition !== undefined) return definition
        const suggestions = SettingsCatalog.suggest(registry, key)
        return yield* new ConfigKeyUnknown({
          key,
          suggestions,
          message: `no setting is named ${key}`,
          hint: `${suggestions.length === 0 ? '' : `Did you mean ${suggestions.join(', ')}? `}\`mao config search <words>\` finds a setting; \`mao config schema\` lists them all.`,
        })
      })

    const pluginKnown = (plugin: string) =>
      registry.plugins.some(entry => entry.id === plugin)
        ? Effect.void
        : Effect.fail(
            new ConfigKeyUnknown({
              key: plugin,
              suggestions: registry.plugins.map(entry => entry.id),
              message: `no plugin named ${plugin} has settings here`,
              hint: `Use one of ${registry.plugins.map(entry => entry.id).join(', ')}.`,
            }),
          )

    const selected = (filter: { readonly key?: string | undefined; readonly plugin?: string | undefined }) =>
      Effect.gen(function* () {
        if (filter.key !== undefined) return [yield* definitionOf(filter.key)]
        if (filter.plugin !== undefined) {
          yield* pluginKnown(filter.plugin)
          return registry.settings.filter(definition => definition.info.plugin === filter.plugin)
        }
        return registry.settings
      })

    const get = Effect.fn('config get')(function* (input: Where & { readonly key?: string | undefined; readonly plugin?: string | undefined }) {
      const definitions = yield* selected(input)
      const layers = yield* readLayers(input)
      return { settings: definitions.map(definition => resolveSetting(definition, layers)) }
    })

    const schema = Effect.fn('config schema')(function* (input: { readonly key?: string | undefined; readonly plugin?: string | undefined }) {
      if (input.key !== undefined) {
        const definition = yield* definitionOf(input.key)
        const plugin = registry.plugins.find(entry => entry.id === definition.info.plugin)
        return { plugins: [{ id: definition.info.plugin, description: plugin?.description ?? '', settings: [definition.info] }] }
      }
      if (input.plugin !== undefined) yield* pluginKnown(input.plugin)
      return { plugins: input.plugin === undefined ? registry.plugins : registry.plugins.filter(entry => entry.id === input.plugin) }
    })

    const targetOf = (definition: SettingDefinition | null, scope: ConfigScope, where: Where) =>
      Effect.gen(function* () {
        if (definition !== null && !definition.info.scopes.includes(scope))
          return yield* new ConfigScopeRefused({
            key: definition.info.key,
            scope,
            message: `${definition.info.key} cannot be set at the ${scope} scope`,
            hint: `It takes ${definition.info.scopes.join(', ')}.${definition.info.scopes.includes('installation') ? ' Drop --project/--thread to set it for the installation.' : ''}`,
          })
        const key = definition?.info.key ?? scope
        if (scope === 'installation') return { scope } satisfies ConfigTarget
        if (scope === 'thread') {
          if (where.thread === undefined)
            return yield* new ConfigScopeRefused({
              key,
              scope,
              message: 'the thread scope needs a thread id',
              hint: 'Pass --thread <id> (or set MAO_THREAD_ID).',
            })
          return { scope, thread: where.thread } satisfies ConfigTarget
        }
        const project = projectOf(where)
        if (project === null)
          return yield* new ConfigScopeRefused({
            key,
            scope,
            message: 'the project scope needs a project',
            hint: 'Run it inside the project, or pass --project <dir>.',
          })
        return { scope, project } satisfies ConfigTarget
      })

    /** Runs the live apply after an installation or project write; thread values are read per call and need none. */
    const applyAfter = (scopes: ReadonlyArray<ConfigScope>) =>
      options.applyLive === undefined || scopes.every(scope => scope === 'thread') ? Effect.succeed(null) : options.applyLive

    const writeValidated = (target: Exclude<ConfigTarget, { readonly scope: 'profile' }>, document: JsonObject) =>
      Effect.gen(function* () {
        yield* validateDocument({ registry, scope: target.scope, document })
        yield* store.write(target, document)
      })

    const whereOf = (target: ConfigTarget, where: Where): Where =>
      target.scope === 'project'
        ? { project: target.project, thread: where.thread }
        : target.scope === 'thread'
          ? { project: projectOf(where), thread: target.thread }
          : where

    const change = Effect.fn('config change')(function* (
      input: Where & {
        readonly key: string
        readonly scope?: ConfigScope | undefined
        readonly value: Schema.Json | undefined
      },
    ) {
      const definition = yield* definitionOf(input.key)
      // `--thread <id>` alone means the thread scope: writing the installation while naming a thread would surprise.
      const scope = input.scope ?? (input.thread === undefined ? 'installation' : 'thread')
      const target = yield* targetOf(definition, scope, input)
      yield* ensureHuman(definition.info.key, scope)
      const before = yield* readTarget(target)
      const previous = ConfigDocument.getAt(before, definition.info.path)
      const after =
        input.value === undefined ? ConfigDocument.unsetAt(before, definition.info.path) : ConfigDocument.setAt(before, definition.info.path, input.value)
      yield* writeValidated(target, after).pipe(
        Effect.mapError(error =>
          error._tag === 'ConfigValueInvalid'
            ? // A Schema decode error carries its path on the following lines (`at ["server"]["port"]`): the setting's own
              // name is already in the message, and a reader never needs the path.
              new ConfigValueInvalid({
                key: definition.info.key,
                message: `${definition.info.key}: ${error.message.split('\n')[0] ?? error.message}`,
                hint: error.hint,
              })
            : error,
        ),
      )
      yield* PubSub.publish(changes, { key: definition.info.key, scope, value: input.value ?? null })
      const applied = ConfigDocument.sameJson(previous, input.value) ? null : yield* applyAfter([scope])
      const effective = resolveSetting(definition, yield* readLayers(whereOf(target, input)))
      const result: SetResult = {
        key: definition.info.key,
        scope,
        location: store.location(target),
        previous: previous ?? null,
        value: input.value ?? null,
        apply: definition.info.apply,
        restartRequired: definition.info.apply === 'restart' && scope !== 'thread' && !ConfigDocument.sameJson(previous, input.value),
        effective,
        note: effective.note,
        live: applied,
      }
      return result
    })

    const diff = Effect.fn('config diff')(function* (input: Where & { readonly plugins?: ReadonlyArray<string> | undefined }) {
      for (const plugin of input.plugins ?? []) yield* pluginKnown(plugin)
      const layers = yield* readLayers(input)
      const wanted = input.plugins === undefined ? null : new Set(input.plugins)
      const modified = registry.settings
        .filter(definition => wanted === null || wanted.has(definition.info.plugin))
        .map(definition => resolveSetting(definition, layers))
        .filter(setting => setting.modified)
      const plugins = [...new Set(modified.map(setting => setting.plugin))]
      const now = yield* Clock.currentTimeMillis
      const today = new Date(now).toISOString().slice(0, 10)
      const stale = modified.flatMap(setting => {
        const deprecated = setting.deprecated
        if (deprecated === undefined) return []
        return [
          {
            key: setting.key,
            plugin: setting.plugin,
            deprecated,
            // ISO dates compare as strings; a setting with no removal date is deprecated, never stale.
            removalPassed: deprecated.removeAfter !== undefined && deprecated.removeAfter < today,
          },
        ]
      })
      return {
        groups: plugins.map(plugin => ({
          plugin,
          settings: modified
            .filter(setting => setting.plugin === plugin)
            .map(setting =>
              withDeprecation(
                {
                  key: setting.key,
                  value: setting.value,
                  default: setting.default,
                  hasDefault: setting.hasDefault,
                  source: setting.source,
                  layers: setting.layers,
                  apply: setting.apply,
                },
                setting.deprecated,
              ),
            ),
        })),
        count: modified.length,
        stale,
      }
    })

    const search = Effect.fn('config search')(function* (
      input: Where & {
        readonly query: string
        readonly modified?: boolean | undefined
        readonly limit?: number | undefined
      },
    ) {
      const tokens = input.query.split(/\s+/).filter(word => word.length > 0)
      const onlyModified = input.modified === true || tokens.includes('@modified')
      const words = tokens.filter(word => word !== '@modified')
      const layers = yield* readLayers(input)
      const hits = registry.settings
        .map(definition => ({ setting: resolveSetting(definition, layers), score: words.length === 0 ? 1 : SettingsCatalog.score(definition.info, words) }))
        .filter(hit => hit.score > 0 && (!onlyModified || hit.setting.modified))
        .sort((left, right) => right.score - left.score || left.setting.key.localeCompare(right.setting.key))
      return { hits: hits.slice(0, input.limit ?? 50), total: hits.length }
    })

    const effectiveValue = (layers: Layers, key: string) => {
      const definition = registry.byKey.get(key)
      return definition === undefined ? undefined : resolveSetting(definition, layers).value
    }

    const exportConfig = Effect.fn('config export')(function* (input: {
      readonly plugins?: ReadonlyArray<string> | undefined
      readonly keys?: ReadonlyArray<string> | undefined
      readonly scopes?: ReadonlyArray<'installation' | 'project'> | undefined
      readonly includePlugins?: boolean | undefined
      readonly full?: boolean | undefined
      readonly project?: string | null | undefined
    }) {
      for (const plugin of input.plugins ?? []) yield* pluginKnown(plugin)
      for (const key of input.keys ?? []) yield* definitionOf(key)
      const full = input.full === true
      const everything = input.plugins === undefined && input.keys === undefined
      const pluginSet = new Set(input.plugins ?? [])
      const keySet = new Set(input.keys ?? [])
      const definitions = registry.settings.filter(definition => everything || pluginSet.has(definition.info.plugin) || keySet.has(definition.info.key))
      const scopes = new Set<ConfigScope>(input.scopes ?? ['installation', 'project'])
      const layers = yield* readLayers({ project: input.project })
      const redacted: Array<string> = []
      const settings: Array<ExportedSetting> = definitions.flatMap(definition =>
        resolveSetting(definition, layers)
          .layers.filter(layer => (layer.source === 'installation' || layer.source === 'project') && scopes.has(layer.source))
          .map(layer => ({
            key: definition.info.key,
            scope: layer.source === 'project' ? ('project' as const) : ('installation' as const),
            value: SecretReferences.redact(layer.value, `${layer.source}:${definition.info.key}`, redacted),
          })),
      )
      const plugins: ExportedPlugins | null =
        input.includePlugins === false
          ? null
          : {
              builtin: registry.builtins
                .map(entry => {
                  const enabled = effectiveValue(layers, `${entry.id}.enabled`)
                  return { id: entry.id, enabled: typeof enabled === 'boolean' ? enabled : entry.enabledByDefault, enabledByDefault: entry.enabledByDefault }
                })
                .filter(entry => full || entry.enabled !== entry.enabledByDefault),
              directories: (() => {
                const directories = effectiveValue(layers, 'plugins.directories')
                return Array.isArray(directories) ? directories.filter(item => typeof item === 'string') : []
              })(),
              installed: full ? yield* options.installedPlugins : nonBuiltinRows(yield* options.installedPlugins),
            }
      const document: ConfigExport = {
        format: 'maocode.config',
        version: 1,
        exportedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
        selection: { plugins: input.plugins ?? null, keys: input.keys ?? null },
        settings,
        plugins,
        secrets: SecretReferences.aliases(settings.map(setting => setting.value)),
      }
      const share = yield* ConfigShare.encode(document)
      const limit = effectiveValue(layers, 'config.shareMaxBytes')
      const maxBytes = typeof limit === 'number' ? limit : defaultShareMaxBytes
      const bytes = share.length
      const result: ExportResult = { document, share: bytes <= maxBytes ? share : null, bytes, redacted }
      return result
    })

    const importConfig = Effect.fn('config import')(function* (input: {
      readonly document?: Schema.Json | undefined
      readonly share?: string | undefined
      readonly plugins?: ReadonlyArray<string> | undefined
      readonly mode?: 'merge' | 'replace' | undefined
      readonly apply?: boolean | undefined
      readonly confirm?: boolean | undefined
      readonly project?: string | null | undefined
    }) {
      if ((input.document === undefined) === (input.share === undefined))
        return yield* new ConfigImportInvalid({
          message: 'config.import takes exactly one of document or share',
          hint: 'Pass the JSON document (`mao config import <file>`) or the `mao1.` share string.',
        })
      const document = input.share !== undefined ? yield* ConfigShare.decode(input.share) : yield* ConfigShare.decodeDocument(input.document)
      if (input.apply === true && input.confirm !== true)
        return yield* new ConfigConfirmationRequired({
          message: 'applying an import rewrites config files and needs confirm: true',
          hint: 'Preview it first without apply, then re-run with apply: true and confirm: true (`mao config import <file> --apply --yes`).',
        })
      const mode = input.mode ?? 'merge'
      const wanted = input.plugins === undefined ? null : new Set(input.plugins)
      const where: Where = { project: input.project }
      const pluginOfKey = (key: string) => registry.byKey.get(key)?.info.plugin ?? key.split('.')[0] ?? key
      const entries = document.settings.filter(entry => wanted === null || wanted.has(pluginOfKey(entry.key)))
      const known = entries.flatMap(entry => {
        const definition = registry.byKey.get(entry.key)
        return definition === undefined ? [] : [{ entry, definition }]
      })

      const localIds = new Set([...registry.plugins.map(plugin => plugin.id), ...pluginIdsOf(yield* options.installedPlugins)])
      const unknownKeys = entries.filter(entry => !registry.byKey.has(entry.key))
      const remoteInstalled = pluginIdsOf(document.plugins?.installed ?? null).filter(id => wanted === null || wanted.has(id))
      const unknownIds = [...new Set([...unknownKeys.map(entry => pluginOfKey(entry.key)), ...remoteInstalled.filter(id => !localIds.has(id))])]
      const unknownPlugins = unknownIds.map(id => ({
        id,
        keys: unknownKeys.filter(entry => pluginOfKey(entry.key) === id).map(entry => entry.key),
        hint: `${id} is not installed here: install it (\`mao plugins install ${id}\`), then import again; its settings are skipped until then.`,
      }))

      // Documents per target scope, read once; every change applies to them in memory before anything is validated.
      const targets = new Map<string, { readonly target: ConfigTarget; before: JsonObject; after: JsonObject }>()
      const documentFor = (target: ConfigTarget) =>
        Effect.gen(function* () {
          const id = store.location(target)
          const existing = targets.get(id)
          if (existing !== undefined) return existing
          const before = yield* readTarget(target)
          const created = { target, before, after: before }
          targets.set(id, created)
          return created
        })

      const changesList: Array<ImportChange> = []
      // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- each change applies to the document the previous one produced
      for (const item of known) {
        const target = yield* targetOf(item.definition, item.entry.scope, where)
        const slot = yield* documentFor(target)
        const from = ConfigDocument.getAt(slot.before, item.definition.info.path)
        slot.after = ConfigDocument.setAt(slot.after, item.definition.info.path, item.entry.value)
        changesList.push({
          key: item.entry.key,
          plugin: item.definition.info.plugin,
          scope: item.entry.scope,
          action: ConfigDocument.sameJson(from, item.entry.value) ? 'unchanged' : 'set',
          from: from ?? null,
          to: item.entry.value,
          apply: item.definition.info.apply,
        })
      }

      if (mode === 'replace') {
        const plugins = wanted ?? new Set(document.selection.plugins ?? (document.selection.keys === null ? registry.plugins.map(plugin => plugin.id) : []))
        const keys = new Set(document.selection.keys ?? [])
        const scopes = new Set<ConfigScope>(['installation', ...document.settings.map(entry => entry.scope)])
        const named = new Set(known.map(item => `${item.entry.scope}:${item.entry.key}`))
        // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- unsets apply in order to the shared per-scope documents
        for (const definition of registry.settings) {
          if (!plugins.has(definition.info.plugin) && !keys.has(definition.info.key)) continue
          // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- same documents as the loop above
          for (const scope of definition.info.scopes) {
            if (scope === 'thread' || !scopes.has(scope) || named.has(`${scope}:${definition.info.key}`)) continue
            if (scope === 'project' && projectOf(where) === null) continue
            const target = yield* targetOf(definition, scope, where)
            const slot = yield* documentFor(target)
            const from = ConfigDocument.getAt(slot.before, definition.info.path)
            if (from === undefined) continue
            slot.after = ConfigDocument.unsetAt(slot.after, definition.info.path)
            changesList.push({ key: definition.info.key, plugin: definition.info.plugin, scope, action: 'unset', from, to: null, apply: definition.info.apply })
          }
        }
      }

      for (const slot of targets.values()) yield* validateDocument({ registry, scope: slot.target.scope, document: slot.after })
      if (input.apply === true)
        yield* Effect.forEach(
          changesList.filter(item => item.action !== 'unchanged'),
          item => ensureHuman(item.key, item.scope),
          { discard: true },
        )

      const referenced = SecretReferences.aliases([...document.secrets.map(alias => `secret:${alias}`), ...entries.map(entry => entry.value)])
      const missingSecrets = yield* Effect.filter(referenced, alias => Effect.map(options.secretExists(alias), exists => !exists))

      const effective = changesList.filter(item => item.action !== 'unchanged')
      const restartRequired = effective.some(item => item.apply === 'restart')
      const applied = input.apply === true
      if (applied) {
        for (const slot of targets.values()) if (!ConfigDocument.sameJson(slot.before, slot.after)) yield* store.write(slot.target, slot.after)
        for (const item of effective) yield* PubSub.publish(changes, { key: item.key, scope: item.scope, value: item.to })
      }
      const appliedLive = applied && effective.length > 0 ? yield* applyAfter(effective.map(item => item.scope)) : null
      const result: ImportResult = {
        applied,
        mode,
        changes: changesList,
        unknownPlugins,
        missingSecrets,
        restartRequired: applied && restartRequired,
        hint: applied
          ? `Wrote ${effective.length} change${effective.length === 1 ? '' : 's'}; a running runtime applies them now.${restartRequired ? ' Restart `mao serve` or the web app for the restart-only ones (`runtime.info.pendingRestart` lists them).' : ''}${missingSecrets.length === 0 ? '' : ` Provide ${missingSecrets.map(alias => `MAOCODE_SECRET_${alias}`).join(', ')} before the settings that use them work.`}`
          : `Nothing was written. ${effective.length} change${effective.length === 1 ? '' : 's'} would apply: re-run with apply and confirm (\`mao config import <file> --apply --yes\`).`,
        live: appliedLive,
      }
      return result
    })

    const write = Effect.fn('config write')(function* (
      input: Where & {
        readonly document: Schema.Json
        readonly scope?: ConfigScope | undefined
        readonly dryRun?: boolean | undefined
      },
    ) {
      const scope = input.scope ?? 'installation'
      const target = yield* targetOf(null, scope, input)
      if (!isObject(input.document))
        return yield* new ConfigValueInvalid({ key: null, message: 'a config document is one JSON object', hint: 'Wrap the settings in { … }.' })
      const before = yield* readTarget(target)
      const after = input.document
      yield* validateDocument({ registry, scope, document: after })
      yield* Effect.forEach(
        registry.settings.filter(
          definition => !ConfigDocument.sameJson(ConfigDocument.getAt(before, definition.info.path), ConfigDocument.getAt(after, definition.info.path)),
        ),
        definition => ensureHuman(definition.info.key, scope),
        { discard: true },
      )
      const changed: Array<ImportChange> = registry.settings.flatMap(definition => {
        const from = ConfigDocument.getAt(before, definition.info.path)
        const to = ConfigDocument.getAt(after, definition.info.path)
        if (ConfigDocument.sameJson(from, to)) return []
        return [
          {
            key: definition.info.key,
            plugin: definition.info.plugin,
            scope,
            action: to === undefined ? ('unset' as const) : ('set' as const),
            from: from ?? null,
            to: to ?? null,
            apply: definition.info.apply,
          },
        ]
      })
      if (input.dryRun !== true) {
        yield* store.write(target, after)
        for (const item of changed) yield* PubSub.publish(changes, { key: item.key, scope, value: item.to })
      }
      const result: WriteResult = {
        scope,
        location: store.location(target),
        changes: changed,
        restartRequired: input.dryRun !== true && scope !== 'thread' && changed.some(item => item.apply === 'restart'),
        live: input.dryRun === true || changed.length === 0 ? null : yield* applyAfter([scope]),
      }
      return result
    })

    const location = Effect.fn('config location')(function* (input: Where & { readonly scope?: ConfigScope | undefined }) {
      const scope = input.scope ?? 'installation'
      const target = yield* targetOf(null, scope, input)
      return { scope, location: store.location(target), document: yield* readTarget(target) }
    })

    return {
      schema,
      get,
      set: (input: Where & { readonly key: string; readonly value: Schema.Json; readonly scope?: ConfigScope | undefined }) => change(input),
      unset: (input: Where & { readonly key: string; readonly scope?: ConfigScope | undefined }) => change({ ...input, value: undefined }),
      diff,
      search,
      export: exportConfig,
      import: importConfig,
      write,
      location,
      changes: Stream.fromPubSub(changes),
      /** For `profiles.*`: the same layers, and the live apply after an installation write. */
      readLayers,
      applyLive: applyAfter(['installation']),
      publish: (change: ConfigChange) => PubSub.publish(changes, change),
    }
  })

export type ConfigService = Effect.Success<ReturnType<typeof makeConfigService>>
