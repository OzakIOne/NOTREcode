import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import type { Plugin } from '@notrecode/kernel/plugin'
import { loadingFrom } from './builtin.ts'
import type { BuiltinEdit, BuiltinEditProblem, BuiltinPlugin, RuntimeServices } from './builtins.ts'
import type { EntryModule } from './distribution-bundle.ts'
import { entryDeclarationOf, type EntryDeclaration } from './distribution-entries.ts'
import { PluginSources } from './plugin-index.ts'
import { preparePluginApiSource } from './plugin-api.ts'

/**
 * The installation's record of the built-ins it edits (`plugin-overrides.json`, in its home): one entry per built-in, the
 * draft folder a change was written in and the base that draft started from. The boot reads it before the catalog is
 * composed, so the entry of an edited built-in loads the copy instead of its package, with the built-in's own manifest and
 * rights (`builtin.ts` `loadingFrom`).
 *
 * This read is deliberately plain: a file, one Schema, and the folder it names. It needs neither the kernel nor the plugin
 * manager, so an installation whose plugin manager is the very plugin being edited still starts, and recovery never relies
 * on the code it recovers from. Writing the record is the editing operation's job (`plugins.edit.apply`); a boot reads it.
 */

/** The file the installation keeps its selection in, beside `plugin-edits/` and `plugin-updates/`. */
const builtinOverridesFile = 'plugin-overrides.json'

/** One built-in an installation runs from an edited copy of its source. */
const BuiltinOverride = Schema.Struct({
  /** The built-in's id, as the catalog and `plugins.list` name it. */
  plugin: Schema.NonEmptyString,
  /** The draft's `files/` folder: the copy of the package folder that runs, which an agent edits. */
  directory: Schema.NonEmptyString,
  /** The integrity of the files the copy started from, as the draft recorded it. */
  base: Schema.NonEmptyString,
})
type BuiltinOverride = typeof BuiltinOverride.Type

const BuiltinOverrides = Schema.Struct({ overrides: Schema.Array(BuiltinOverride) })

/** What the record says, and whether it could be read at all. */
interface ReadBuiltinOverrides {
  /** The entries it names, in its order: the first entry for an id is the one that runs. */
  readonly overrides: ReadonlyArray<BuiltinOverride>
  /** Why nothing is selected because the file itself could not be read; `null` when it could, or when there is none. */
  readonly unreadable: BuiltinEditProblem | null
}

/** Why the record of edited built-ins cannot be used, with the one next step. */
const unreadableRecord = (file: string, problem: string): BuiltinEditProblem => ({
  reason: `${file} is not a record of edited built-in plugins (${problem}), so every built-in runs the version notrecode ships`,
  hint: `Delete ${file}, or name an entry the way \`notre plugins edit apply\` writes one: { "overrides": [{ "plugin": "<built-in>", "directory": "<its draft's files/>", "base": "<what it started from>" }] }.`,
})

/**
 * The entries an installation's record names. A missing file is an installation that edits nothing; a file that is not
 * this record is ignored whole, with the reason, so a hand edit that broke the JSON never stops the boot or a command.
 */
const readBuiltinOverrides = Effect.fn('builtin overrides read')(function* (home: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = path.join(home, builtinOverridesFile)
  const text = yield* fs.readFileString(file).pipe(Effect.option)
  if (Option.isNone(text)) return { overrides: [], unreadable: null } satisfies ReadBuiltinOverrides

  const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(BuiltinOverrides))(text.value)
  if (Option.isNone(decoded))
    return { overrides: [], unreadable: unreadableRecord(file, 'it does not match the fields an entry holds') } satisfies ReadBuiltinOverrides

  return { overrides: decoded.value.overrides, unreadable: null } satisfies ReadBuiltinOverrides
})

/** What one selected copy loads with: the declaration of its entry, imported by file URL. */
const copyLoad = (options: { readonly plugin: string; readonly entry: string; readonly url: string }) => {
  // oxlint-disable-next-line antislop/no-broad-object-parameters -- the config its own entry Schema decoded; an edited copy loads it by file URL, so its type is not known here
  return async (config: object): Promise<ReadonlyArray<Plugin<RuntimeServices>>> => {
    const module: EntryModule = await import(options.url)
    const declaration: EntryDeclaration | undefined = entryDeclarationOf(module, options.plugin)
    if (declaration === undefined) throw new Error(`${options.entry} exports no built-in entry named ${options.plugin}`)

    return 'load' in declaration ? declaration.load(config) : declaration.plugins(config)
  }
}

/** What the record names for one built-in: the copy that runs, else why it cannot. */
type CopyOf = { readonly edit: Omit<BuiltinEdit, 'skipped'> } | { readonly problem: BuiltinEditProblem }

/** One built-in's edited copy, read off the folder the record names: it must be that plugin's package, with an entry. */
const copyIn = Effect.fn('builtin overrides copy')(function* (override: BuiltinOverride, home: string) {
  const path = yield* Path.Path
  const directory = path.resolve(home, override.directory)
  const read = yield* PluginSources.packageDirectory(directory)
  if (Option.isNone(read))
    return {
      problem: {
        reason: `the edited copy of ${override.plugin} the record names in ${directory} holds no plugin package (no package.json, no notrecode.plugin.json)`,
        hint: `Point the record at the draft's files/ folder (\`notre plugins edit start ${override.plugin}\` answers where it is), or delete the entry to run ${override.plugin} as it ships.`,
      },
    } satisfies CopyOf
  if ('problem' in read.value)
    return {
      problem: { reason: `the edited copy of ${override.plugin} in ${directory} could not be read: ${read.value.problem}`, hint: read.value.hint },
    } satisfies CopyOf
  if (read.value.id !== override.plugin)
    return {
      problem: {
        reason: `the edited copy the record names for ${override.plugin} in ${directory} is a package of ${read.value.id}, so it does not run`,
        hint: `Point the record at a copy of ${override.plugin}'s own folder (\`notre plugins edit start ${override.plugin}\`), or delete the entry.`,
      },
    } satisfies CopyOf
  if (read.value.entryPath === undefined)
    return {
      problem: {
        reason: `the edited copy of ${override.plugin} in ${directory} declares no builtin entry for its package.json exports to name`,
        hint: `Copy the whole package folder of ${override.plugin} (\`notre plugins edit start ${override.plugin}\`), whose package.json names the entry this copy lost.`,
      },
    } satisfies CopyOf

  // The copy imports the public API through the shims beside it, which resolve through this process's module registry, as
  // an installed plugin's do. A host that registered none still runs a copy whose imports resolve beside it, so a shim that
  // cannot be written is not the boot's problem: the import says what it could not find.
  yield* preparePluginApiSource(directory).pipe(
    Effect.catchTag('PluginApiShimFailed', error =>
      Effect.logDebug(`the plugin API shims of the edited copy in ${directory} were not written, so its imports must resolve beside it: ${error.reason}`),
    ),
  )
  const url = (yield* path.toFileUrl(read.value.entryPath)).href

  return {
    edit: {
      directory,
      record: path.join(home, builtinOverridesFile),
      base: override.base,
      load: copyLoad({ plugin: override.plugin, entry: read.value.entryPath, url }),
    },
  } satisfies CopyOf
})

/** What a boot's read of the record selects, and everything it could not use, each with the one next step. */
interface SelectedBuiltinEdits {
  /** The catalog the boot composes: each entry the record names loads its copy (`entry.edit`), the others as they came. */
  readonly builtins: ReadonlyArray<BuiltinPlugin>
  /** Built-in id → why the copy the record names for it does not run, so the built-in does. */
  readonly skipped: Readonly<Record<string, BuiltinEditProblem>>
  /** Why the record itself could not be read, so no copy runs; `null` when it could, or when there is none. */
  readonly unreadable: BuiltinEditProblem | null
}

/**
 * A boot's catalog with each edited copy the installation's record selects in place of the entry it replaces. An entry no
 * record names comes back as it came, so a build whose installation edits nothing composes exactly the catalog it did
 * before. One copy runs per built-in: the record's first entry for an id wins, and an id this catalog does not hold is
 * answered with what to do instead of dropped in silence.
 */
export const selectedBuiltinEdits = Effect.fn('builtin overrides select')(function* (options: {
  readonly home: string
  readonly builtins: ReadonlyArray<BuiltinPlugin>
}) {
  const read = yield* readBuiltinOverrides(options.home)
  const known = new Set(options.builtins.map(entry => entry.id))
  const problems: globalThis.Array<readonly [string, BuiltinEditProblem]> = []
  const copies: globalThis.Array<readonly [string, Omit<BuiltinEdit, 'skipped'>]> = []
  const named = new Set<string>()
  const wanted: globalThis.Array<BuiltinOverride> = []
  for (const override of read.overrides) {
    if (named.has(override.plugin)) continue
    named.add(override.plugin)
    if (known.has(override.plugin)) wanted.push(override)
    else
      problems.push([
        override.plugin,
        {
          reason: `this notrecode has no built-in plugin named ${override.plugin}, so the edited copy the record names does not run`,
          hint: `Delete that entry of ${builtinOverridesFile}, or correct the id: \`notre plugins list\` names every built-in this installation has.`,
        },
      ])
  }
  const found = yield* Effect.forEach(wanted, override => Effect.map(copyIn(override, options.home), one => [override.plugin, one] as const))
  for (const [plugin, one] of found) {
    if ('problem' in one) problems.push([plugin, one.problem])
    else copies.push([plugin, one.edit])
  }
  const chosen = new Map(copies)

  return {
    builtins: options.builtins.map(entry => {
      const edit = chosen.get(entry.id)

      return edit === undefined ? entry : loadingFrom(entry, edit)
    }),
    skipped: Object.fromEntries(problems),
    unreadable: read.unreadable,
  } satisfies SelectedBuiltinEdits
})
