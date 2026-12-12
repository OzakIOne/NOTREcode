import { ContentHash } from '@maocode/kernel/hash'
import { kebab } from '@maocode/runtime-contracts/kebab'
import { Config, Effect, FileSystem, Option, Path, Schema } from 'effect'
import { projectPath } from '../project.ts'

/**
 * What this installation says about its plugins, read from the config files, the lock and this build's declarations: no
 * boot, and no manifest machinery. The pre-boot guards run this for a typed command line (`./manifest.ts` composes them
 * into `mao ops exposed` and the refusals), so it is a module of its own rather than part of the manifest a boot writes:
 * a command that only asks "is this plugin off?" must not compile the code that builds the command table.
 */

/**
 * One file per project: the same installation exposes different operations where a project adds plugins. The home is
 * resolved like `runtimePaths` does (and like the LKG store), without importing the runtime: `--help` must stay cheap.
 */
export const locate = Effect.gen(function* () {
  const path = yield* Path.Path
  const explicit = yield* Config.option(Config.String('NOTRECODE_HOME'))
  const userHome = yield* Config.option(Config.String('HOME'))
  const home = Option.isSome(explicit)
    ? path.resolve(explicit.value)
    : path.join(
        Option.getOrElse(userHome, () => '.'),
        '.maocode',
      )
  const project = yield* projectPath
  return {
    home,
    project,
    // A short stable file name per project path.
    file: path.join(home, 'cache', 'cli-commands', `${ContentHash.short(project)}.json`),
  }
})

/** What this installation says about one plugin id: installed and off, installed and on, a built-in of this build that is off, or nothing. */
export type PluginState = 'absent' | 'enabled' | 'disabled' | 'builtin-off'

/** One plugin's config entry: its switch, and, for a built-in, the config its `enabledWhen` reads. */
const PluginEntry = Schema.Struct({ enabled: Schema.optionalKey(Schema.Boolean), config: Schema.optionalKey(Schema.Json) })

/** `plugins.installed.<id>`, `plugins.builtin.<id>` and `plugins.lock.json`'s `plugins.<id>`: what an install records, without a boot. */
const InstalledConfig = Schema.Struct({
  plugins: Schema.optionalKey(
    Schema.Struct({
      installed: Schema.optionalKey(Schema.Record(Schema.String, PluginEntry)),
      builtin: Schema.optionalKey(Schema.Record(Schema.String, PluginEntry)),
    }),
  ),
})
const PluginLock = Schema.Struct({ plugins: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)) })

const readJson = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return yield* fs.readFileString(file)
  }).pipe(Effect.option)

/**
 * The config layers that can install or switch a plugin, project last: a project entry overrides the installation's, and
 * the profile this invocation asks for (`NOTRECODE_PROFILE`) layers over both, its project copy last, as the runtime does.
 */
const installedConfigs = (where: { readonly home: string; readonly project: string }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const profile = Option.getOrElse(yield* Config.option(Config.String('NOTRECODE_PROFILE')).pipe(Effect.orElseSucceed(() => Option.none())), () => '')
    const layers = [
      path.join(where.home, 'config.json'),
      path.join(where.project, '.maocode', 'config.json'),
      ...(profile === '' ? [] : [path.join(where.home, 'profiles', `${profile}.json`), path.join(where.project, '.maocode', 'profiles', `${profile}.json`)]),
    ]
    return yield* Effect.forEach(layers, file =>
      readJson(file).pipe(
        Effect.map(text =>
          Option.isSome(text) ? Schema.decodeUnknownOption(Schema.fromJsonString(InstalledConfig))(text.value) : Option.none<typeof InstalledConfig.Type>(),
        ),
      ),
    )
  })

/**
 * One built-in entry of this build as the pre-boot guard reads it, written by `node --run regen` beside the exposed
 * snapshot (`builtinPlacements` in `./builtin-operations.gen.ts`): the runtime's catalogue is about a hundred chunks of
 * contracts and settings, and a guard that only asks "is this word a plugin that is off?" must not load them.
 */
export interface BuiltinPlacement {
  readonly id: string
  /** `isBuiltinEnabled` with nothing recorded for it: its default, or what its `enabledWhen` answers for an empty config. */
  readonly enabled: boolean
  /** It declares an `enabledWhen`: a recorded config can switch it on, which only the catalogue can decide. */
  readonly conditional: boolean
  /** Its manifest's `capabilities.operations` prefixes (`traces.*`, `hooks.*`). */
  readonly operations: ReadonlyArray<string>
}

const builtinPlacements = Effect.promise(() => import('./builtin-operations.gen.ts')).pipe(
  Effect.map(module => module.builtinPlacements),
  Effect.orElseSucceed((): ReadonlyArray<BuiltinPlacement> => []),
)

/** The switches this installation records for one built-in, both config layers and the profile's, project last. */
const builtinSettings = (id: string, layers: ReadonlyArray<Option.Option<typeof InstalledConfig.Type>>): typeof PluginEntry.Type => {
  let settings: typeof PluginEntry.Type = {}
  for (const layer of layers) {
    if (Option.isNone(layer)) continue
    const entry = layer.value.plugins?.builtin?.[id]
    if (entry !== undefined) settings = { ...settings, ...entry }
  }
  return settings
}

/**
 * Whether `id` is a built-in of this build that is off: a switch this installation records for it first, else the default
 * of the entry this build declares (`isBuiltinEnabled`, the boot's own decision). A recorded switch answers alone, which is
 * how a built-in the CLI profile composes is named without loading it; the rest is the generated placements, and only a
 * conditional entry with a recorded config asks the runtime's catalogue (`./builtin-condition.ts`). An entry that is on,
 * or an id nothing declares, answers `absent`, so the caller keeps its generic line.
 */
const builtinPluginState = (options: {
  readonly id: string
  readonly settings: typeof PluginEntry.Type
}): Effect.Effect<'absent' | 'enabled' | 'builtin-off'> =>
  Effect.gen(function* () {
    // A recorded switch is the whole answer: on means a missing command is a load failure, off is this build's entry
    // turned off, which no reinstall fixes.
    if (options.settings.enabled !== undefined) return options.settings.enabled ? ('enabled' as const) : ('builtin-off' as const)
    const placement = (yield* builtinPlacements).find(each => each.id === options.id)
    if (placement === undefined) return 'absent' as const
    const config = options.settings.config
    const enabled =
      placement.conditional && config !== undefined
        ? yield* Effect.flatMap(
            Effect.promise(() => import('./builtin-condition.ts')),
            module => module.enabledUnderConfig({ id: options.id, config }),
          )
        : placement.enabled
    return enabled === false ? ('builtin-off' as const) : ('absent' as const)
  })

/**
 * What this installation says about one plugin id, as the files and this build's declarations say it: `disabled`
 * (installed and switched off), `enabled` (installed and on, so a missing command is a load failure), `builtin-off` (a
 * built-in of this build, off) or `absent`. Read, never booted: a command a turned-off plugin used to add is refused
 * before any runtime exists.
 */
export const pluginState = (id: string): Effect.Effect<PluginState, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const where = yield* locate
    const path = yield* Path.Path
    const layers = yield* installedConfigs(where)
    const lockText = yield* readJson(path.join(where.home, 'plugins.lock.json'))
    const locked =
      Option.isSome(lockText) &&
      Option.match(Schema.decodeUnknownOption(Schema.fromJsonString(PluginLock))(lockText.value), {
        onNone: () => false,
        onSome: lock => lock.plugins?.[id] !== undefined,
      })
    let state: 'absent' | 'disabled' | 'enabled' = locked ? 'enabled' : 'absent'
    for (const layer of layers) {
      if (Option.isNone(layer)) continue
      const entry = layer.value.plugins?.installed?.[id]
      if (entry !== undefined) state = entry.enabled === false ? 'disabled' : 'enabled'
    }
    if (state !== 'absent') return state
    const builtin = yield* builtinPluginState({ id, settings: builtinSettings(id, layers) })
    if (builtin !== 'absent') return builtin
    // A plugin this build declares off while no distribution entry here carries it (`codemode`, the same table the
    // refusals place its operations from): nothing recorded means off, not a word nobody knows.
    return Object.hasOwn(dormantOperations, id) ? 'builtin-off' : 'absent'
  }).pipe(Effect.orElseSucceed(() => 'absent' as const))

/**
 * Built-in entries whose operations sit under a group another plugin also serves, so the operation id alone names the
 * wrong plugin: `code.run` is codemode's, while `code.*` is code-intel's group. The entry declares no
 * `capabilities.operations` prefix for them (its manifest only requires `models`), so the placement is declared here,
 * beside the refusal that reads it. Every id below is an entry this build ships off (`enabledByDefault: false`), which is
 * why a config that names none still means off; enabling one makes the exposure table answer and nothing here proves.
 */
const dormantOperations = { codemode: ['code.run', 'code.api'] } satisfies Record<string, ReadonlyArray<string>>

/** One built-in's command placement, as data a refusal reads: the plugin, the command words it would serve, and whether silence means off. */
interface Placement {
  readonly plugin: string
  /** The command words: a typed line that spells these, or starts with them, is this placement's (`traces`, `code run`). */
  readonly words: ReadonlyArray<string>
  /** Nothing recorded means off: a built-in this build does not load until a config turns it on, and that declares no entry. */
  readonly offWhenUnrecorded: boolean
}

/**
 * The command words of a declared operation prefix: a group prefix (`traces.*`) names the group (`traces`), and a single
 * operation names its own command (`code.run` → `code run`).
 */
const wordsOfPrefix = (prefix: string) => (prefix.endsWith('.*') ? [kebab(prefix.slice(0, -2))] : prefix.split('.').map(kebab))

/**
 * Whether a typed command line belongs to a placement: the line starts with the placement's own words, so `mao traces`
 * and `mao traces list` are the tracing plugin's group and `mao code run` is codemode's command. The reverse (`mao code`
 * for a placement spelled `code run`) is no evidence: that word belongs to the plugin whose group it is.
 */
const spells = (placement: ReadonlyArray<string>, words: ReadonlyArray<string>): boolean =>
  placement.length > 0 && placement.length <= words.length && placement.every((word, index) => words[index] === word)

/**
 * Every command placement this build declares, read as data: the generated built-in placements (`traces.*` is the tracing
 * plugin's, `hooks.*` the external-hooks one), the operations a default installation exposes (`accounts.list` is
 * `ai-accounts`'s), and the dormants above. Nothing here is a list of words: a group word is a plugin's because that
 * plugin's manifest or exposure spells it.
 */
const placements = Effect.gen(function* () {
  const exposed = yield* Effect.promise(() => import('./builtin-operations.gen.ts')).pipe(Effect.orElseSucceed(() => undefined))
  const declared = (exposed?.builtinPlacements ?? []).flatMap(entry =>
    entry.operations.map(prefix => ({ plugin: entry.id, words: wordsOfPrefix(prefix), offWhenUnrecorded: false })),
  ) satisfies ReadonlyArray<Placement>
  // One placement per group an exposed operation names (`accounts.list` → the `accounts` group of `ai-accounts`): the word a
  // person types when the plugin is off is the group, and the operation ids of a default installation are the declaration
  // that says whose group it is.
  const exposedBy = (exposed?.builtinOperations ?? []).flatMap(operation =>
    operation.origin?.kind === 'builtin'
      ? [{ plugin: operation.origin.plugin, words: operation.operation.split('.').slice(0, 1).map(kebab), offWhenUnrecorded: false }]
      : [],
  )
  const dormant = Object.entries(dormantOperations).flatMap(([plugin, operations]) =>
    operations.map(operation => ({ plugin, words: operation.split('.').map(kebab), offWhenUnrecorded: true })),
  )
  return [...declared, ...exposedBy, ...dormant] satisfies ReadonlyArray<Placement>
})

/**
 * The plugin this installation has off that would answer this command line, or `undefined` when that cannot be proven:
 * no placement spells the words, the plugins it spells are on, or more than one of them is off. A refusal that cannot name
 * one plugin leaves the existing answer alone rather than guessing.
 */
export const offOwnerOf = (
  words: ReadonlyArray<string>,
): Effect.Effect<{ readonly plugin: string; readonly state: 'disabled' | 'builtin-off' } | undefined, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const matched = (yield* placements).filter(placement => spells(placement.words, words))
    const states = yield* Effect.forEach(
      [...new Set(matched.map(placement => placement.plugin))],
      plugin => Effect.map(pluginState(plugin), state => ({ plugin, state })),
      { concurrency: 4 },
    )
    const off: ReadonlyArray<{ readonly plugin: string; readonly state: 'disabled' | 'builtin-off' }> = states.flatMap(owner => {
      if (owner.state === 'disabled' || owner.state === 'builtin-off') return [{ plugin: owner.plugin, state: owner.state }]
      // Nothing recorded, and the declaration says silence means off (`codemode`): it is off, as a built-in this build
      // does not load until a config turns it on.
      const dormant = matched.some(placement => placement.plugin === owner.plugin && placement.offWhenUnrecorded)
      return owner.state === 'absent' && dormant ? [{ plugin: owner.plugin, state: 'builtin-off' as const }] : []
    })
    // No placement, every plugin it names is on, or more than one is off: nothing proves who owns the word, so the caller
    // keeps the answer it already had rather than guessing one.
    if (off.length !== 1) return undefined
    return off[0]
  }).pipe(Effect.orElseSucceed(() => undefined))

/**
 * Whether this installation's config names a plugin of its own: any `plugins.builtin.<id>` or `plugins.installed.<id>`
 * entry, or a `plugins.lock.json` that holds one. A default installation's config names none, which is what makes the
 * built-in snapshot a default installation's command list and no one else's. Read, never booted.
 */
export const configNamesPlugins = Effect.gen(function* () {
  const where = yield* locate
  const path = yield* Path.Path
  const layers = yield* installedConfigs(where)
  const named = layers.some(layer =>
    Option.match(layer, {
      onNone: () => false,
      onSome: config => Object.keys(config.plugins?.builtin ?? {}).length > 0 || Object.keys(config.plugins?.installed ?? {}).length > 0,
    }),
  )
  if (named) return true
  const lockText = yield* readJson(path.join(where.home, 'plugins.lock.json'))
  return (
    Option.isSome(lockText) &&
    Option.match(Schema.decodeUnknownOption(Schema.fromJsonString(PluginLock))(lockText.value), {
      onNone: () => false,
      onSome: lock => Object.keys(lock.plugins ?? {}).length > 0,
    })
  )
}).pipe(Effect.orElseSucceed(() => false))
