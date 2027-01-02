import { builtinPackage, PluginSources, readBuiltinOverrides, writeBuiltinEdit } from '@notrecode/runtime'
import { Clock, Effect, Exit, FileSystem, Option, Path, Schema } from 'effect'
import { draftSourceSkip } from './admission.ts'
import { type BuiltinEditDetail, IncomingConflict } from './contracts.ts'
import { Incoming } from './incoming.ts'
import { Store } from './store.ts'

/**
 * Step 4.3 of [plans/work/plugin-source.md](../../../plans/work/plugin-source.md): a change an installation made to a
 * built-in plugin is carried over the version a release ships, when NOTREcode itself updates.
 *
 * The three trees the merge needs are all on disk. B is the version the change was made against, kept beside the copy when
 * `plugins.edit.apply` wrote the record; E is the copy that runs, which the record names; N is the package folder the moved
 * checkout holds for that built-in now. `incoming.ts` merges them per file — the one three-way merge this installation
 * has, never a second one — and this module decides only what it did: a clean merge keeps one copy that holds both sides
 * and moves the record's base onto N, while a disagreement keeps the copy and the base as they are and records what
 * disagrees for the person who settles it.
 *
 * Nothing here runs any of the merged code. It is files: the next start composes the catalog from what the record names.
 */

/** A version of a built-in plugin: the package folder a release ships for it, and the version its package names. */
export interface BuiltinVersion {
  readonly directory: string
  readonly version: string | null
}

/**
 * What one update did with the copy this installation runs of a built-in, kept at `plugin-updates/<id>/carry.json`: the
 * next look at that plugin (`plugins.info`) reads it, so a person sees what the update did with their change. It is this
 * module's own stored note; the answer a channel prints is `BuiltinEditDetail` (`contracts.ts`).
 */
const BuiltinCarry = Schema.Struct({
  plugin: Schema.NonEmptyString,
  status: Schema.Literals(['carried', 'conflict', 'unusable']).annotate({
    description:
      '`carried`: the copy holds the version that ships and the change. `conflict`: both changed the same files, so the copy and its base stay as they were. `unusable`: nothing could be merged, and the copy still runs what it did.',
  }),
  /** The version the change was made against, and the one the update brought in; `null` where its package does not say. */
  from: Schema.NullOr(Schema.String),
  to: Schema.NullOr(Schema.String),
  /**
   * The copy and the base this note speaks of: the record's entry as it stood when the update carried it. A record that
   * names anything else since — a settled conflict, a new change — is not what this note is about any more.
   */
  directory: Schema.String,
  base: Schema.String,
  /** The files that disagree, structured as `plugins.edit.incoming` answers them; empty unless `status` is `conflict`. */
  conflicts: Schema.Array(IncomingConflict),
  /** Why nothing was carried, in one sentence; `null` unless `status` is `unusable`. */
  reason: Schema.NullOr(Schema.String),
  /** The one command that settles it. */
  next: Schema.String,
  /** When the carry ran, in milliseconds since the epoch. */
  at: Schema.Number,
})
type BuiltinCarry = typeof BuiltinCarry.Type

/** Where one built-in's last carry is recorded: beside the merges of `plugins.edit.incoming`, never inside the copy. */
const carryFile = (path: Path.Path, home: string, plugin: string) => path.join(home, 'plugin-updates', plugin, 'carry.json')

/** The folder of one kept copy of a built-in: `<home>/plugin-builtins/<id>/content/<hash>`, named by its own hash. */
const copyFolder = (path: Path.Path, home: string, plugin: string, integrity: string) =>
  path.join(home, 'plugin-builtins', plugin, Store.contentDirectory(integrity))

/** Whether a folder still holds exactly the tree a hash was made from. */
const holdsTree = Effect.fn('builtin copy matches')(function* (root: string, integrity: string) {
  const fs = yield* FileSystem.FileSystem
  if (!(yield* fs.exists(root))) return false

  return yield* Store.contentHash(root, draftSourceSkip).pipe(
    Effect.map(hash => hash === integrity),
    Effect.orElseSucceed(() => false),
  )
})

/** The version a package folder names, in the field a NOTREcode package keeps its own in; `null` when it says none. */
const Versioned = Schema.Struct({
  version: Schema.optionalKey(Schema.String),
  notrecode: Schema.optionalKey(Schema.Struct({ version: Schema.optionalKey(Schema.String) })),
})

const versionOf = Effect.fn('builtin copy version')(function* (root: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const text = yield* fs.readFileString(path.join(root, 'package.json')).pipe(Effect.option)
  if (Option.isNone(text)) return null

  return Option.getOrNull(
    Option.flatMap(Schema.decodeUnknownOption(Schema.fromJsonString(Versioned))(text.value), named =>
      Option.orElse(Option.fromNullishOr(named.notrecode?.version), () => Option.fromNullishOr(named.version)),
    ),
  )
})

/**
 * The package folder this installation ships of one built-in now, and the version its package names: `builtinPackage`'
 * answer, which reads the checkout this process runs from. A build that ships no source answers nothing.
 */
const shippingOf = (id: string): Effect.Effect<Option.Option<BuiltinVersion>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.map(builtinPackage(id), (ships): Option.Option<BuiltinVersion> =>
    Option.map(ships, (found): BuiltinVersion => ({ directory: found.directory, version: found.version ?? null })),
  ).pipe(Effect.orElseSucceed(() => Option.none<BuiltinVersion>()))

/** A version as a person reads it; a package that names none still gets one word for it. */
const named = (version: string | null) => (version === null ? 'a version its package does not name' : `version ${version}`)

/** What a list of files reads like in one sentence: one path, or how many. */
const someFiles = (files: ReadonlyArray<string>) => (files.length === 1 ? String(files[0]) : `${files.length} files`)

/** What one built-in's copy answers: it was carried, the two sides disagreed, or nothing could be merged. */
const answer = (input: {
  readonly plugin: string
  readonly status: BuiltinCarry['status']
  readonly from: string | null
  readonly to: string | null
  readonly directory: string
  readonly base: string
  readonly conflicts?: ReadonlyArray<BuiltinCarry['conflicts'][number]> | undefined
  readonly reason?: string | null | undefined
  readonly next: string
  readonly at: number
}): BuiltinCarry => ({
  plugin: input.plugin,
  status: input.status,
  from: input.from,
  to: input.to,
  directory: input.directory,
  base: input.base,
  conflicts: input.conflicts ?? [],
  reason: input.reason ?? null,
  next: input.next,
  at: input.at,
})

/** What the update did with one built-in's copy, written where the next look at that plugin reads it. */
const recorded = Effect.fn('builtin carry record')(function* (options: { readonly home: string; readonly report: BuiltinCarry }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = carryFile(path, options.home, options.report.plugin)
  yield* fs.makeDirectory(path.dirname(file), { recursive: true })
  yield* fs.writeFileString(file, `${JSON.stringify(options.report, null, 2)}\n`)

  return options.report
})

/** One built-in's copy, merged over the version that ships; `none` when it needs nothing or is not there any more. */
const carryOne = Effect.fn('builtin carry one')(function* (input: {
  readonly home: string
  readonly plugin: string
  readonly directory: string
  readonly base: string
  readonly authorOf: (id: string) => Effect.Effect<Option.Option<BuiltinVersion>, never, FileSystem.FileSystem | Path.Path>
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const id = input.plugin
  const editedRoot = path.resolve(input.home, input.directory)
  const baseRoot = copyFolder(path, input.home, id, input.base)
  const at = yield* Clock.currentTimeMillis
  const undo = `notre plugins edit undo ${id}`
  // The copy the record names is gone: the boot says why it does not run, so there is nothing here to merge.
  if (!(yield* fs.exists(editedRoot))) return Option.none<BuiltinCarry>()
  const from = yield* versionOf(baseRoot)
  const ships = Option.getOrNull(yield* input.authorOf(id).pipe(Effect.orElseSucceed(() => Option.none<BuiltinVersion>())))
  if (ships === null)
    return Option.some(
      yield* recorded({
        home: input.home,
        report: answer({
          plugin: id,
          status: 'unusable',
          from,
          to: null,
          directory: input.directory,
          base: input.base,
          reason: `this notrecode ships no source of ${id}, so the change cannot be carried over a newer version`,
          next: undo,
          at,
        }),
      }),
    )
  const shipsHash = yield* Store.contentHash(ships.directory, draftSourceSkip)
  const to = ships.version ?? (yield* versionOf(ships.directory))
  // The version that ships is the one the change was made against: nothing to carry, and the copy stays as it is.
  if (shipsHash === input.base) return Option.none<BuiltinCarry>()
  // Nothing could be merged, and the version that ships is there to be read: a draft of it is where a person settles it.
  const unusable = (reason: string) =>
    recorded({
      home: input.home,
      report: answer({
        plugin: id,
        status: 'unusable',
        from,
        to,
        directory: input.directory,
        base: input.base,
        reason,
        next: `notre plugins edit start ${id}`,
        at,
      }),
    })
  // B is what a merge reads the change against: without those files nothing can be merged, and the copy runs as it did.
  if (!(yield* holdsTree(baseRoot, input.base)))
    return Option.some(yield* unusable(`this installation no longer keeps the files of ${id} the change was made against (${input.base})`))
  const base = yield* Incoming.readTree(baseRoot)
  const edited = yield* Incoming.readTree(editedRoot)
  const author = yield* Incoming.readTree(ships.directory)
  const merged = Incoming.mergeTrees({ base, edited, author })
  if (merged.conflicts.length > 0)
    return Option.some(
      yield* recorded({
        home: input.home,
        report: answer({
          plugin: id,
          status: 'conflict',
          from,
          to,
          directory: input.directory,
          base: input.base,
          conflicts: merged.conflicts,
          next: `notre plugins edit start ${id}`,
          at,
        }),
      }),
    )
  // The merge nobody has looked at is written where nothing loads it, then read as the boot reads a copy: a folder that
  // is no longer that built-in's package would never run, so it is not what the record may name.
  const staged = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-builtin-carry-' })
  yield* Incoming.writeTree({ tree: merged.files, root: staged })
  const read = yield* PluginSources.packageDirectory(staged)
  const usable = Option.isSome(read) && !('problem' in read.value) && read.value.id === id && read.value.entryPath !== undefined
  if (!usable) return Option.some(yield* unusable(`the merged copy of ${id} is no longer that built-in's package: its manifest or its entry does not hold`))
  const kept = yield* BuiltinCopies.keep({ home: input.home, plugin: id, files: staged, integrity: yield* Store.contentHash(staged, draftSourceSkip) })
  // What the next change is made against: kept beside the copy, as an apply keeps it, so a later update merges against this.
  yield* BuiltinCopies.keep({ home: input.home, plugin: id, files: ships.directory, integrity: shipsHash })
  // The entry this carry read is read again, whole, just before it is written: a person who settled the change or moved the
  // record while the merge ran writes what they chose, and a carry that wrote over it would lose that choice silently.
  const still = (yield* readBuiltinOverrides(input.home)).overrides.find(each => each.plugin === id)
  if (still === undefined || still.directory !== input.directory || still.base !== input.base) return Option.none<BuiltinCarry>()
  const written = yield* writeBuiltinEdit({ home: input.home, plugin: id, directory: kept, base: shipsHash })
  if (written.problem !== null) return Option.some(yield* unusable(written.problem.reason))

  return Option.some(
    yield* recorded({
      home: input.home,
      report: answer({ plugin: id, status: 'carried', from, to, directory: kept, base: shipsHash, next: undo, at }),
    }),
  )
})

/** What an installation does with the copies it runs of built-ins, next to the merges of `plugins.edit.incoming`. */
export class BuiltinCopies {
  /**
   * The files of one tree, kept where the boot reads the copy a built-in's record names: written whole into a temporary
   * folder and renamed onto the folder its hash names, so a start reads all of it or none. A folder of that name that
   * holds exactly this content is that same copy, and is not written again.
   */
  static readonly keep = Effect.fn('builtin copy keep')(function* (options: {
    readonly home: string
    readonly plugin: string
    readonly files: string
    readonly integrity: string
  }) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const target = copyFolder(path, options.home, options.plugin, options.integrity)
    if (yield* holdsTree(target, options.integrity)) return target
    const directory = path.dirname(target)
    yield* fs.makeDirectory(directory, { recursive: true })
    const staged = yield* fs.makeTempDirectory({ directory })
    const kept = Effect.gen(function* () {
      yield* Store.copyTree({ from: options.files, to: staged, skip: draftSourceSkip })
      // What the copy holds is what runs, so it has to be the tree the caller hashed: a folder that changed while it was
      // being copied records nothing, and the copy that runs now is left as it is.
      const copied = yield* Store.contentHash(staged, draftSourceSkip)
      if (copied !== options.integrity)
        return yield* Store.failed(
          `the files of the draft of ${options.plugin} changed while they were being copied, so nothing was recorded and ${options.plugin} runs what it did`,
          `Apply the change again once ${options.files} stops changing: an apply keeps the tree it hashed and tested, and the draft stays yours to edit.`,
        )
      // A folder of that name that is not this content cannot be what a record should name: this copy replaces it whole.
      yield* fs.remove(target, { recursive: true, force: true })
      yield* fs.rename(staged, target)

      return target
    })

    return yield* kept.pipe(
      Effect.onExit(exit => (Exit.isSuccess(exit) ? Effect.void : fs.remove(staged, { recursive: true, force: true }).pipe(Effect.ignore))),
    )
  })

  /**
   * What an update does with the copies this installation runs of built-ins: each one is merged over the package folder
   * the moved checkout holds, the record moves onto that version when nothing disagrees, and a disagreement is recorded
   * with the command that settles it. A copy that needs nothing is left out of the answer, and one that cannot be merged
   * keeps running exactly what it did.
   */
  static readonly carry = Effect.fn('builtin carry all')(function* (options: {
    readonly home: string
    /**
     * What the built-in's package folder is now, after the update: `builtinPackage`'s answer, which reads the checkout
     * this process runs from. A test answers it with a folder it wrote; a build that ships no source answers nothing.
     */
    readonly authorOf?: ((id: string) => Effect.Effect<Option.Option<BuiltinVersion>, never, FileSystem.FileSystem | Path.Path>) | undefined
  }) {
    const authorOf =
      options.authorOf ??
      ((id: string) =>
        Effect.map(
          builtinPackage(id),
          Option.map(ships => ({ directory: ships.directory, version: ships.version ?? null })),
        ))
    const read = yield* readBuiltinOverrides(options.home)
    // One copy runs per built-in: a further entry for the same id is one the boot never reads.
    const named = new Map(read.overrides.map(override => [override.plugin, override] as const))
    // One after another: each record write reads the whole file, so two copies never write it at once.
    const carried = yield* Effect.forEach(
      [...named.values()],
      override =>
        Effect.scoped(carryOne({ home: options.home, plugin: override.plugin, directory: override.directory, base: override.base, authorOf })).pipe(
          // One copy a folder nobody can read does not cost the others their carry: the update itself already worked.
          Effect.catchCause(cause =>
            Effect.as(
              Effect.logWarning(`plugin-manager: the change to ${override.plugin} was not carried over this update; it runs what it did`, cause),
              Option.none<BuiltinCarry>(),
            ),
          ),
          Effect.withSpan('builtin carry', { attributes: { plugin: override.plugin } }),
        ),
      { concurrency: 1 },
    )

    return carried.flatMap(one => (Option.isSome(one) ? [one.value] : []))
  })

  /**
   * What a built-in's page says about the copy this installation runs of it (`plugins.info`): the version the change was
   * made against, the one that ships now, whether the copy holds it, and the one command that settles it. `null` when the
   * installation runs that built-in as it ships, so a person reads this line only when it tells them something.
   */
  static readonly noteOf = Effect.fn('builtin copy note')(function* (options: { readonly home: string; readonly plugin: string }) {
    const path = yield* Path.Path
    const id = options.plugin
    const undo = `notre plugins edit undo ${id}`
    const start = `notre plugins edit start ${id}`
    const entry = (yield* readBuiltinOverrides(options.home)).overrides.find(each => each.plugin === id)
    if (entry === undefined) return null
    const noted = Option.getOrNull(yield* BuiltinCopies.carryOf(options))
    // A note speaks of the copy and the base it was recorded on: once the record names anything else — a settled conflict,
    // a new change, an undo — what the update did is no longer this entry's news, and the page answers from the record.
    const report = noted !== null && noted.directory === entry.directory && noted.base === entry.base ? noted : null
    if (report !== null) {
      const conflicts = [...new Set(report.conflicts.flatMap(conflict => conflict.paths))]
      if (report.status === 'carried')
        return {
          changed: report.from,
          ships: report.to,
          state: 'carried',
          conflicts: [],
          message: `your change was made against ${named(report.from)} and is in ${named(report.to)}, which this installation ships; \`${undo}\` runs the built-in as it ships.`,
        } satisfies BuiltinEditDetail
      if (report.status === 'conflict')
        return {
          changed: report.from,
          ships: report.to,
          state: 'conflict',
          conflicts,
          message: `your change was made against ${named(report.from)} and this installation ships ${named(report.to)}, where ${someFiles(conflicts)} disagree${conflicts.length === 1 ? 's' : ''}, so your copy runs what it did; \`${start}\` opens a draft of the version that ships.`,
        } satisfies BuiltinEditDetail

      // No source to merge with: the copy is all that is left of the change, and only undoing it gives the built-in back.
      if (report.to === null)
        return {
          changed: report.from,
          ships: null,
          state: 'waiting',
          conflicts,
          message: `the change stays in your copy: this notrecode ships no source of ${id} to merge it with, so the copy keeps running what it did, and \`${undo}\` gives up the change.`,
        } satisfies BuiltinEditDetail

      return {
        changed: report.from,
        ships: report.to,
        state: 'waiting',
        conflicts,
        message: `nothing came over ${named(report.to)}: ${report.reason ?? 'the merge found nothing it could keep'}; \`${start}\` opens a draft of the version that ships.`,
      } satisfies BuiltinEditDetail
    }
    // No carry is recorded: the version that ships is newer than the one the copy was made against, and nothing has come
    // over it yet — an update that could not record one, or a checkout that moved under this installation.
    const ships = Option.getOrNull(yield* shippingOf(id))
    if (ships === null) return null
    const shipsHash = yield* Store.contentHash(ships.directory, draftSourceSkip).pipe(Effect.orElseSucceed(() => ''))
    if (shipsHash === entry.base) return null
    const changed = yield* versionOf(copyFolder(path, options.home, id, entry.base))

    return {
      changed,
      ships: ships.version,
      state: 'waiting',
      conflicts: [],
      message: `your change was made against ${named(changed)} and this installation ships ${named(ships.version)}, which it is not in; \`${start}\` opens a draft of the version that ships.`,
    } satisfies BuiltinEditDetail
  })

  /** What the last update did with one built-in's copy, or `none` when no update carried it yet. */
  static readonly carryOf = Effect.fn('builtin carry read')(function* (options: { readonly home: string; readonly plugin: string }) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const text = yield* fs.readFileString(carryFile(path, options.home, options.plugin)).pipe(Effect.option)
    if (Option.isNone(text)) return Option.none<BuiltinCarry>()

    return Schema.decodeUnknownOption(Schema.fromJsonString(BuiltinCarry))(text.value)
  })
}
