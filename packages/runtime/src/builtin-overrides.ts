import { Clock, Duration, Effect, FileSystem, Option, Path, Schema } from 'effect'
import type { Plugin } from '@notrecode/kernel/plugin'
import { loadingFrom } from './builtin.ts'
import type { BuiltinEdit, BuiltinEditProblem, BuiltinEditTrying, BuiltinPlugin, RuntimeServices } from './builtins.ts'
import type { EntryModule } from './distribution-bundle.ts'
import { entryDeclarationOf, type EntryDeclaration } from './distribution-entries.ts'
import { PluginSources } from './plugin-index.ts'
import { preparePluginApiSource } from './plugin-api.ts'

/**
 * The installation's record of the built-ins it edits (`plugin-overrides.json`, in its home): one entry per built-in, the
 * folder of the copy that runs and the base it started from. The boot reads it before the catalog is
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
  /**
   * The folder of the copy that runs: what `plugins.edit.apply` keeps under `<home>/plugin-builtins/<id>/`, named by the
   * hash of the files it hashed and tested — never the draft, which stays an agent's to edit.
   */
  directory: Schema.NonEmptyString,
  /** The integrity of the files the copy started from, as the draft it was made from recorded it. */
  base: Schema.NonEmptyString,
})
type BuiltinOverride = typeof BuiltinOverride.Type

const BuiltinOverrides = Schema.Struct({ overrides: Schema.Array(BuiltinOverride) })

/** The folder a starting copy is marked in, beside `plugin-edits/` and `plugin-updates/`. */
const builtinTryingFolder = 'plugin-trying'

/**
 * How long a start's lease holds without a renewal, and how often the starting process renews it: the pair the runs'
 * lease uses (`plugins/runs` `leaseMillis` and `heartbeatMillis`), so a reader of either waits the same time for an owner
 * that stopped renewing. Only a process that is gone — killed, or frozen hard enough that nothing of it runs — stops
 * writing inside the window, so this is how long a boot must assume a start it cannot ask may still be going.
 */
const leaseMillis = 15_000
const renewEveryMillis = 5_000

/**
 * One copy that is starting: the built-in, the folder it runs from, when its start was marked, and how long that start's
 * lease holds.
 */
const TryingCopy = Schema.Struct({
  /** The built-in's id, as the catalog and `plugins.list` name it. */
  plugin: Schema.NonEmptyString,
  /** The folder of the copy that runs, as the record names it. */
  directory: Schema.NonEmptyString,
  /** When its start was marked, in milliseconds since the epoch. */
  since: Schema.Number,
  /**
   * When that start's lease lapses, in milliseconds since the epoch, renewed every `renewEveryMillis` while it still waits
   * for its setups; `null` once it ended without finishing, which is what a setup that failed leaves.
   */
  until: Schema.NullOr(Schema.Number),
})

/** The mark of one built-in's copy: `<home>/plugin-trying/<id>.json`, which a boot reads to tell how its last start ended. */
const tryingFile = (path: Path.Path, home: string, plugin: string) => path.join(home, builtinTryingFolder, `${plugin}.json`)

/** The mark a boot reads in the installation's data, as it decodes: absent, unreadable or a hand edit that broke it is `none`. */
const readMark = (fs: FileSystem.FileSystem, file: string) =>
  fs.readFileString(file).pipe(
    Effect.option,
    Effect.map(text => Option.flatMap(text, value => Schema.decodeUnknownOption(Schema.fromJsonString(TryingCopy))(value))),
  )

/**
 * What the mark says about the copy's last start: no start at all, one another process is running now with the lease it
 * holds, or one that ended badly.
 */
type LastStart =
  | { readonly state: 'none' }
  | { readonly state: 'going'; readonly until: number }
  | { readonly state: 'unfinished'; readonly problem: BuiltinEditProblem }

/**
 * What the mark of a copy says about its last start, with the one next step when that start ended without finishing. The
 * mark is a lease in the installation's data: `loadingFrom` writes it before the copy's first setup runs and `watchSetups`
 * keeps it ahead of the clock until every setup of the copy answered, so the two cases a boot can meet are apart —
 *
 * - the lease still holds: a start another process is running right now. This boot runs the copy too, says nothing about a
 *   start that has not ended, and leaves the mark to the process that renews it — the lease it read goes with the answer, so
 *   that a start of the copy proving itself can let the mark go when nobody renewed it (`tryingCopy`);
 * - anything else — a setup that failed, a process killed or frozen before it cleared the mark, a file nothing can read —
 *   is a start that ended, and the built-in that ships runs instead.
 */
const lastStart = Effect.fn('builtin overrides last start')(function* (options: {
  readonly file: string
  readonly plugin: string
  readonly directory: string
}) {
  const fs = yield* FileSystem.FileSystem
  if (!(yield* fs.exists(options.file))) return { state: 'none' } satisfies LastStart
  const named = yield* readMark(fs, options.file)
  const until = Option.flatMap(named, copy => Option.fromNullishOr(copy.until))
  if (Option.isSome(until) && until.value > (yield* Clock.currentTimeMillis)) return { state: 'going', until: until.value } satisfies LastStart
  const from = Option.match(named, { onNone: () => options.directory, onSome: copy => copy.directory })

  return {
    state: 'unfinished',
    problem: {
      reason: `the last start of the edited copy of ${options.plugin} in ${from} never finished: a plugin it loads failed to set up, or the start stopped before every one of them answered, so ${options.plugin} runs the version that ships with notrecode`,
      hint: `Run \`notre plugins edit undo ${options.plugin}\` to drop that copy, or fix the draft and apply it again (\`notre plugins edit apply ${options.plugin}\`), then restart NOTREcode: nothing of that copy ran this time.`,
    },
  } satisfies LastStart
})

/** What the record says, and whether it could be read at all. */
export interface ReadBuiltinOverrides {
  /** The entries it names, in its order: the first entry for an id is the one that runs. */
  readonly overrides: ReadonlyArray<BuiltinOverride>
  /** Why nothing is selected because the file itself could not be read; `null` when it could, or when there is none. */
  readonly unreadable: BuiltinEditProblem | null
}

/** Why the record of edited built-ins cannot be used, with the one next step. */
const unreadableRecord = (file: string, problem: string): BuiltinEditProblem => ({
  reason: `${file} is not a record of edited built-in plugins (${problem}), so every built-in runs the version notrecode ships`,
  hint: `Delete ${file}, or name an entry the way \`notre plugins edit apply\` writes one: { "overrides": [{ "plugin": "<built-in>", "directory": "<the copy it keeps>", "base": "<what it started from>" }] }.`,
})

/**
 * The entries an installation's record names. A missing file is an installation that edits nothing; a file that is not
 * this record is ignored whole, with the reason, so a hand edit that broke the JSON never stops the boot or a command.
 *
 * An update reads it to carry those copies over the built-ins a newer release ships, and a plugin's page reads it back to
 * say which version a copy was made against: both read the same file the boot composes from.
 */
export const readBuiltinOverrides = Effect.fn('builtin overrides read')(function* (home: string) {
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

/** What writing or dropping an entry answered: the file, the entry it now names or dropped, and why it wrote nothing. */
interface WrittenBuiltinEdit {
  /** The record's file, whether it was written or not. */
  readonly file: string
  /** The entry the record now holds for that built-in, or the one a drop removed; `null` when it holds none for it. */
  readonly entry: BuiltinOverride | null
  /** Why nothing was written, so the file is exactly as it was; `null` when it was written. */
  readonly problem: BuiltinEditProblem | null
}

/**
 * The installation's record with one built-in's copy as the one that runs: `plugins.edit.apply` writes it, and the next
 * boot imports that copy in place of the built-in's package (`selectedBuiltinEdits`). The entry replaces every entry the
 * record holds for that id, so exactly one copy is selected per built-in, and it comes first.
 *
 * A file nothing can read is left as it is, with the reason: a person's hand edit is never silently overwritten.
 */
export const writeBuiltinEdit = Effect.fn('builtin overrides write')(function* (options: {
  readonly home: string
  /** The built-in's id, as the catalog and `plugins.list` name it. */
  readonly plugin: string
  /** The folder of the copy the next boot runs: what `plugins.edit.apply` keeps, named by its hash. */
  readonly directory: string
  /** What that copy started from, as the draft it was made from recorded it. */
  readonly base: string
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = path.join(options.home, builtinOverridesFile)
  const read = yield* readBuiltinOverrides(options.home)
  if (read.unreadable !== null) return { file, entry: null, problem: read.unreadable } satisfies WrittenBuiltinEdit
  const entry: BuiltinOverride = { plugin: options.plugin, directory: options.directory, base: options.base }
  const overrides = [entry, ...read.overrides.filter(each => each.plugin !== options.plugin)]
  yield* fs.makeDirectory(options.home, { recursive: true })
  yield* fs.writeFileString(file, `${JSON.stringify({ overrides }, null, 2)}\n`)
  // A copy applied now is a start nobody has judged yet: the mark an earlier start left no longer skips it.
  yield* fs.remove(tryingFile(path, options.home, options.plugin), { force: true }).pipe(Effect.ignore)

  return { file, entry, problem: null } satisfies WrittenBuiltinEdit
})

/**
 * The installation's record without the copy of one built-in: `plugins.edit.undo` drops it, so the built-in runs the
 * version this build ships from the next boot. Its other entries are kept, and a record nothing can read is left as it is,
 * with the reason. A record that names no copy of that id already says what an undo would, so it is not written again.
 */
export const dropBuiltinEdit = Effect.fn('builtin overrides drop')(function* (options: {
  readonly home: string
  /** The built-in's id, as the catalog and `plugins.list` name it. */
  readonly plugin: string
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = path.join(options.home, builtinOverridesFile)
  const read = yield* readBuiltinOverrides(options.home)
  if (read.unreadable !== null) return { file, entry: null, problem: read.unreadable } satisfies WrittenBuiltinEdit
  const dropped = read.overrides.find(each => each.plugin === options.plugin) ?? null
  if (dropped !== null) {
    yield* fs.writeFileString(file, `${JSON.stringify({ overrides: read.overrides.filter(each => each.plugin !== options.plugin) }, null, 2)}\n`)
    // Nothing of that copy runs any more, so no start of it is left unfinished.
    yield* fs.remove(tryingFile(path, options.home, options.plugin), { force: true }).pipe(Effect.ignore)
  }

  return { file, entry: dropped, problem: null } satisfies WrittenBuiltinEdit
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

/** What the record names for one built-in: the copy that runs with its mark, else why it cannot. */
type CopyOf = { readonly edit: Omit<BuiltinEdit, 'skipped'>; readonly tried: BuiltinEditTrying } | { readonly problem: BuiltinEditProblem }

/**
 * The mark one copy's start writes in the installation's data (`<home>/plugin-trying/<id>.json`): a lease, `until`, that
 * `renewing` keeps ahead of the clock for as long as the copy's setups are still answering.
 *
 * `otherStart` is the lease another process's start of that copy held when this boot read it (`lastStart`): this boot then
 * writes, renews and ends nothing, because a boot that made no start must not end somebody else's. It may let that mark go,
 * though, when every setup of its own start of the copy answered and nobody moved the lease since — the writer died, and the
 * mark would otherwise drop a copy that has just proven itself, a lease later, as a start that never finished. A mark a live
 * start still renews stays, and a renewal that lands between this look and the removal only writes the mark again.
 */
export const tryingCopy = Effect.fn('builtin overrides trying copy')(function* (options: {
  readonly file: string
  readonly plugin: string
  readonly directory: string
  readonly otherStart: { readonly until: number } | null
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  if (options.otherStart !== null) {
    const theirs = options.otherStart.until
    /** Whether that start is still renewing: a lease it moved past the one this boot read, and still ahead of the clock. */
    const stillHeld = Effect.gen(function* () {
      const until = Option.flatMap(yield* readMark(fs, options.file), copy => Option.fromNullishOr(copy.until))

      return Option.isSome(until) && until.value > (yield* Clock.currentTimeMillis) && until.value > theirs
    })

    return {
      file: options.file,
      mark: Effect.void,
      renewing: Effect.void,
      end: Effect.void,
      clear: Effect.andThen(stillHeld, held => (held ? Effect.void : fs.remove(options.file, { force: true }).pipe(Effect.ignore))),
    } satisfies BuiltinEditTrying
  }
  let since = 0
  /**
   * The mark as this start's: `since` the moment it was marked, `until` when its lease holds to, `null` once it ended.
   * Written aside and renamed into place, because another boot may read the file at any moment and must see a mark whole,
   * never half of a renewal. Every write is ignored and uninterruptible: an installation whose data cannot be written still
   * runs the copy, and a renewal cut in half by the interrupt that ends the start could land behind the file's removal.
   */
  const write = (until: number | null) =>
    Effect.gen(function* () {
      const aside = `${options.file}.next`
      yield* fs.makeDirectory(path.dirname(options.file), { recursive: true })
      yield* fs.writeFileString(aside, `${JSON.stringify({ plugin: options.plugin, directory: options.directory, since, until }, null, 2)}\n`)
      yield* fs.rename(aside, options.file)
    }).pipe(Effect.ignore, Effect.uninterruptible)

  return {
    file: options.file,
    mark: Effect.gen(function* () {
      since = yield* Clock.currentTimeMillis
      yield* write(since + leaseMillis)
    }),
    // The mark `mark` wrote already holds for `leaseMillis`, so the first renewal is not due before one interval of waiting:
    // each one moves the lease a whole wait ahead, and only a start that stopped writing lapses before a boot reads it.
    renewing: Effect.forever(
      Effect.gen(function* () {
        yield* Effect.sleep(Duration.millis(renewEveryMillis))
        yield* write((yield* Clock.currentTimeMillis) + leaseMillis)
      }),
    ),
    clear: fs.remove(options.file, { force: true }).pipe(Effect.ignore),
    end: Effect.suspend(() => write(null)),
  } satisfies BuiltinEditTrying
})

/** One built-in's edited copy, read off the folder the record names: it must be that plugin's package, with an entry. */
const copyIn = Effect.fn('builtin overrides copy')(function* (override: BuiltinOverride, home: string) {
  const path = yield* Path.Path
  const directory = path.resolve(home, override.directory)
  const file = tryingFile(path, home, override.plugin)
  // A copy whose last start did not finish does not run again: the built-in that ships serves, and the reason says which
  // copy it was and the one step that drops it. A start that is still going is not that: the copy runs, and the mark stays
  // the other process's to renew and to clear — unless this boot's own start of that copy answered and nobody renewed it
  // since, which is a writer that died and a copy that proved itself (`tryingCopy`).
  const start = yield* lastStart({ file, plugin: override.plugin, directory })
  if (start.state === 'unfinished') return { problem: start.problem } satisfies CopyOf
  const read = yield* PluginSources.packageDirectory(directory)
  if (Option.isNone(read))
    return {
      problem: {
        reason: `the edited copy of ${override.plugin} the record names in ${directory} holds no plugin package (no package.json, no notrecode.plugin.json)`,
        hint: `Run \`notre plugins edit apply ${override.plugin}\` again: it keeps the copy it hashed and tested under this installation's own data and records that, and the draft stays yours to edit. Or run \`notre plugins edit undo ${override.plugin}\` to run the built-in as it ships.`,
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
        hint: `Run \`notre plugins edit undo ${override.plugin}\` to run it as it ships, then \`notre plugins edit start ${override.plugin}\` and apply that draft: an apply records a copy of the draft's own files.`,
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
    tried: yield* tryingCopy({
      file,
      plugin: override.plugin,
      directory,
      otherStart: start.state === 'going' ? { until: start.until } : null,
    }),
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
  const copies: globalThis.Array<readonly [string, { readonly edit: Omit<BuiltinEdit, 'skipped'>; readonly tried: BuiltinEditTrying }]> = []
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
    else copies.push([plugin, one])
  }
  const chosen = new Map(copies)

  return {
    builtins: options.builtins.map(entry => {
      const copy = chosen.get(entry.id)

      return copy === undefined ? entry : loadingFrom(entry, copy.edit, copy.tried)
    }),
    skipped: Object.fromEntries(problems),
    unreadable: read.unreadable,
  } satisfies SelectedBuiltinEdits
})
