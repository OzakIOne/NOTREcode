import { Cause, Console, Effect, FileSystem, Option, Path, Schema } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { HttpClient, HttpClientError } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { listFiles } from './content-hash.ts'

/**
 * `builtin-sources.json`: where a release's built-in plugins came from, and what each of their files hashed to then.
 *
 * A bundle carries the built-in plugins' code, not their files: someone who wants to read or change one has nothing to
 * open. This index says, at the commit the release was built from, which folder of the source repository each built-in
 * package was built from, its version, and the sha256 of every file that folder held, so a later line can fetch a
 * package's folder at `sourceCommit` and refuse a file whose hash differs. The files listed are the ones git tracks at
 * that commit that the draft copy reads (`listFiles` in `content-hash.ts`), so a plugin's source is the same set of files
 * wherever it is read: a fetch of the commit can answer every one of them, and a file the working tree gained has no
 * business in an index of a commit it is not part of.
 */

/** One file of a built-in package's source. */
const BuiltinSourceFile = Schema.Struct({
  /** Relative to the package's `directory`, with `/` separators. */
  path: Schema.String,
  /** The sha256 of the file's bytes, hex. */
  sha256: Schema.String,
})

const BuiltinSourcePackage = Schema.Struct({
  /** The package's folder in the source repository, repository-relative: `plugins/inspect`. */
  directory: Schema.String,
  version: Schema.String,
  /**
   * The built-in plugin ids this package's `./builtin` module carries: one package may hold several, and a person names
   * the plugin (`inspect`) where the index holds the package (`@notrecode/inspect`).
   */
  ids: Schema.optionalKey(Schema.Array(Schema.String)),
  files: Schema.Array(BuiltinSourceFile),
})
type BuiltinSourcePackage = typeof BuiltinSourcePackage.Type

const BuiltinSourceIndex = Schema.Struct({
  format: Schema.Literal('notrecode.builtin-sources'),
  version: Schema.Literal(1),
  /** The commit this release was built from: a fetch of a package's source reads its folder at it. */
  sourceCommit: Schema.String,
  packages: Schema.Record(Schema.String, BuiltinSourcePackage),
})
type BuiltinSourceIndex = typeof BuiltinSourceIndex.Type

/** What the index says of one built-in package: its name, folder and files, and the commit they were hashed at. */
export type BuiltinSourceEntry = { readonly sourceCommit: string; readonly package: string } & BuiltinSourcePackage

export class BuiltinSourceInvalid extends Schema.TaggedError<BuiltinSourceInvalid>()('BuiltinSourceInvalid', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** A package's `package.json`, as this index reads it: the version it answers with. */
const PackageVersion = Schema.fromJsonString(Schema.Struct({ version: Schema.String }))

/** One built-in package the build ships: its package name, its folder in the source repository, and the ids it carries. */
interface BuiltinSourcePackageSource {
  readonly package: string
  readonly directory: string
  /** The built-in ids the package's `./builtin` module carries; absent, the index names none and an edit cannot find it. */
  readonly ids?: ReadonlyArray<string> | undefined
}

/**
 * What `git`, run in a checkout, prints for `args`: one entry per path, NUL-separated so a name that holds a newline
 * stays one entry. A git that cannot answer is a typed refusal, because an index nobody could read from the commit is
 * worse than no index: a build that cannot say what it tracks writes none.
 */
const gitPaths = Effect.fn('builtin sources git')(function* (options: {
  readonly root: string
  readonly commit: string
  readonly args: ReadonlyArray<string>
}): Effect.fn.Return<ReadonlyArray<string>, BuiltinSourceInvalid, ChildProcessSpawner.ChildProcessSpawner> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

  return yield* spawner.string(ChildProcess.make('git', options.args, { cwd: options.root })).pipe(
    Effect.mapError(
      error =>
        new BuiltinSourceInvalid({
          message: `git could not say what ${options.commit.slice(0, 12)} holds: ${error.message}`,
          hint: 'Build inside the checkout with git installed, then rebuild: the build reads this index from git.',
        }),
    ),
    Effect.map(text => text.split('\0').filter(entry => entry !== '')),
  )
})

/**
 * The `builtin-sources.json` a build writes: every built-in package it ships, with the version of its `package.json` and
 * the sha256 of each file of its folder that git tracks at `sourceCommit` and that the draft copy reads (`listFiles`).
 * `None` is a checkout that moved past the commit: the index would name files the release does not ship, or hash files
 * the commit does not have, so the build writes none and says why in one line. A package that cannot be read is a typed
 * refusal rather than an entry with no files: an index that lists a package it does not know is worse than none.
 */
export const builtinSourcesText = Effect.fn('builtin sources text')(function* (options: {
  readonly root: string
  /** The commit the release is built from (`git rev-parse HEAD`); the fetch of a package's source reads it. */
  readonly sourceCommit: string
  readonly packages: ReadonlyArray<BuiltinSourcePackageSource>
}): Effect.fn.Return<Option.Option<string>, BuiltinSourceInvalid, FileSystem.FileSystem | Path.Path | Digest.Digest | ChildProcessSpawner.ChildProcessSpawner> {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const digest = yield* Digest.Digest
  const folders = options.packages.map(packageSource => packageSource.directory)
  // A tracked file the working tree changed is the commit's file at another content: hashing it here and fetching the
  // commit later would disagree. An untracked file is not part of the commit either, so neither side lists it.
  const changed = yield* gitPaths({
    root: options.root,
    commit: options.sourceCommit,
    args: ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=no', '--', ...folders],
  })
  if (changed.length > 0) {
    const named = [
      ...new Set(
        changed.map(entry => {
          const file = entry.slice(3)

          return folders.find(folder => file === folder || file.startsWith(`${folder}/`)) ?? file
        }),
      ),
    ]
    yield* Console.log(
      `builtin-sources.json\tnot written: ${named.join(', ')} ${named.length === 1 ? 'holds' : 'hold'} uncommitted changes, and an index of ${options.sourceCommit.slice(0, 12)} would name files this release does not ship`,
    )

    return Option.none()
  }
  const listed = yield* Effect.forEach(
    options.packages,
    packageSource =>
      Effect.gen(function* () {
        const folder = path.join(options.root, packageSource.directory)
        const { version } = yield* fs.readFileString(path.join(folder, 'package.json')).pipe(Effect.flatMap(Schema.decodeUnknownEffect(PackageVersion)))
        // What the commit holds, not what the folder holds: a fetch of this folder at the commit answers exactly these.
        const tracked = new Set(
          (yield* gitPaths({
            root: options.root,
            commit: options.sourceCommit,
            args: ['ls-tree', '-r', '-z', '--name-only', options.sourceCommit, '--', packageSource.directory],
          })).map(entry => entry.slice(packageSource.directory.length + 1)),
        )
        const files = yield* Effect.forEach(
          (yield* listFiles(folder)).filter(file => tracked.has(file)),
          file =>
            Effect.flatMap(fs.readFile(path.join(folder, file)), bytes => digest.digestHex(Digest.sha256, bytes)).pipe(
              Effect.map(sha256 => ({ path: file, sha256 })),
            ),
          { concurrency: 16 },
        )

        return [packageSource.package, { directory: packageSource.directory, version, ids: packageSource.ids ?? [], files }] as const
      }).pipe(
        // Every way a package can fail to be read (no `package.json`, no version in it, a file removed under the walk)
        // is one refusal with the hint that names the folder, so a build never reports a hash it could not take.
        Effect.mapError(
          error =>
            new BuiltinSourceInvalid({
              message: `${packageSource.directory} is not a source this build can index: ${error.message}`,
              hint: `Check that ${packageSource.directory} holds a readable package.json with a version, then rebuild.`,
            }),
        ),
      ),
    { concurrency: 8 },
  )
  const index: BuiltinSourceIndex = {
    format: 'notrecode.builtin-sources',
    version: 1,
    sourceCommit: options.sourceCommit,
    packages: Object.fromEntries(listed),
  }

  return Option.some(`${JSON.stringify(index, null, 2)}\n`)
})

const decodeIndex = Schema.decodeUnknownEffect(Schema.fromJsonString(BuiltinSourceIndex))

/** The index `text` holds; a malformed one is a typed refusal, never an empty index. */
const readIndex = (text: string) =>
  decodeIndex(text).pipe(
    Effect.mapError(
      () =>
        new BuiltinSourceInvalid({
          message: 'builtin-sources.json is not the index a release writes',
          hint: 'Rebuild the bundle (`node apps/cli/build.ts --no-binaries`): the build writes this file beside it.',
        }),
    ),
  )

/** The entry `package` has in the index, or none when the index does not ship it. A malformed index is a typed refusal. */
export const readBuiltinSource = Effect.fn('builtin source read')(function* (options: {
  readonly text: string
  readonly package: string
}): Effect.fn.Return<Option.Option<BuiltinSourceEntry>, BuiltinSourceInvalid> {
  const index = yield* readIndex(options.text)

  return Option.map(Option.fromUndefinedOr(index.packages[options.package]), entry => ({
    ...entry,
    package: options.package,
    sourceCommit: index.sourceCommit,
  }))
})

/**
 * The entry of the package whose `./builtin` module carries `plugin`: a person names the plugin (`inspect`) where the
 * index is keyed by the package it comes from (`@notrecode/inspect`), and one package may carry several plugins. Read
 * here alone: what a person reaches is a draft of the plugin they named, never the index in their hands.
 */
const readBuiltinSourceFor = Effect.fn('builtin source for')(function* (options: {
  readonly text: string
  readonly plugin: string
}): Effect.fn.Return<Option.Option<BuiltinSourceEntry>, BuiltinSourceInvalid> {
  const index = yield* readIndex(options.text)
  const found = Object.entries(index.packages).find(([, entry]) => (entry.ids ?? []).includes(options.plugin))

  return Option.map(Option.fromUndefinedOr(found), ([name, entry]) => ({ ...entry, package: name, sourceCommit: index.sourceCommit }))
})

/** The source a release's index names could not be read at all: offline, an address that answers nothing, no index. */
export class BuiltinSourceUnavailable extends Schema.TaggedError<BuiltinSourceUnavailable>()('BuiltinSourceUnavailable', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** What answered is not what the index says the commit holds: the whole fetch is refused and nothing of it is kept. */
export class BuiltinSourceChanged extends Schema.TaggedError<BuiltinSourceChanged>()('BuiltinSourceChanged', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The index this build carries (`apps/cli/build.ts` defines it into the bundle), or `null` for a run from sources. */
const releaseBuiltinSources = (): string | null => globalThis.NOTRE_BUILTIN_SOURCES ?? null

/**
 * Whether this build carries that index: `true` for a release, `false` for a run from sources, which holds the files of
 * its built-ins itself. A reader that has another way to the source (`plugins.anatomy` names the checkout's folder) asks
 * this first, so a build from sources keeps its own answer instead of one about a release it is not.
 */
export const carriesBuiltinSources = (): boolean => releaseBuiltinSources() !== null

/**
 * What this build's own index says about `plugin`, as a draft of it starts: a release carries the index and fetches the
 * files of the package that plugin's entry comes from, at `sourceCommit`. A build with no index (a run from sources,
 * which holds the files itself) and a plugin no package in the index carries are refusals that name the next step,
 * never an empty package.
 */
export const releaseBuiltinSource = Effect.fn('builtin source release')(function* (options: {
  readonly plugin: string
}): Effect.fn.Return<BuiltinSourceEntry, BuiltinSourceInvalid | BuiltinSourceUnavailable> {
  const text = releaseBuiltinSources()
  if (text === null)
    return yield* new BuiltinSourceUnavailable({
      message: `${options.plugin} is a built-in plugin, and this build carries no index of the source it came from`,
      hint: `A release carries it and a build from sources does not: run \`notre update\` to install the release, then run \`notre plugins edit start ${options.plugin}\`, or install from a source checkout.`,
    })
  const entry = Option.getOrUndefined(yield* readBuiltinSourceFor({ text, plugin: options.plugin }))
  if (entry === undefined)
    return yield* new BuiltinSourceUnavailable({
      message: `${options.plugin} is a built-in plugin whose package this release's index does not carry, so its files cannot be fetched`,
      hint: `Run \`notre update\` to reinstall this release, then run \`notre plugins edit start ${options.plugin}\`, or install from a source checkout.`,
    })

  return entry
})

/**
 * The files of one built-in package at the commit its release was built from, read over the URL pattern a setting names
 * (`{commit}` and `{path}` are replaced), each checked against the index and written into `into`. A file whose sha256
 * differs, a file the commit does not hold, a fetch that fails and a build with no index all refuse the whole thing and
 * leave `into` as they found it: a draft that started from half a package would be a change nobody can apply. One span
 * per fetch, naming the package, how many files and how many bytes, never their content.
 */
export const fetchBuiltinSource = Effect.fn('builtin-source fetch')(function* (options: {
  /** The plugin a person edits (`inspect`): every message and hint names it, not the package its entry comes from. */
  readonly plugin: string
  readonly entry: BuiltinSourceEntry
  /** The URL pattern: `{commit}` and `{path}` are replaced, so a fork or a mirror is one setting. */
  readonly url: string
  readonly into: string
}): Effect.fn.Return<
  { readonly files: number; readonly bytes: number },
  BuiltinSourceInvalid | BuiltinSourceUnavailable | BuiltinSourceChanged,
  FileSystem.FileSystem | Path.Path | Digest.Digest | HttpClient.HttpClient
> {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const digest = yield* Digest.Digest
  const commit = options.entry.sourceCommit
  const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)
  const hint = `Connect to the internet and retry \`notre plugins edit start ${options.plugin}\`, or install from a source checkout.`
  if (!options.url.includes('{commit}') || !options.url.includes('{path}'))
    return yield* new BuiltinSourceUnavailable({
      message: `the address a built-in's source is fetched from has no {commit} or no {path}: ${options.url}`,
      hint: `Set plugins.builtinSource.url to a URL that holds both, such as its default, then run \`notre plugins edit start ${options.plugin}\`.`,
    })
  // A path the index names is relative to the package's folder: one that leaves it would write outside the draft, and it
  // is refused before a single file is asked for.
  const leaving = options.entry.files.find(file => path.isAbsolute(file.path) || file.path.split('/').includes('..'))
  if (leaving !== undefined)
    return yield* new BuiltinSourceChanged({
      message: `this release's index names ${leaving.path} inside ${options.plugin}, which is not a file of that folder`,
      hint: `Nothing was fetched and nothing changed. Run \`notre update\` to reinstall this release, then run \`notre plugins edit start ${options.plugin}\`, or install from a source checkout.`,
    })
  const at = (file: string) => options.url.replaceAll('{commit}', commit).replaceAll('{path}', `${options.entry.directory}/${file}`)
  /** Why one file did not arrive: a file the commit does not hold is a disagreement, anything else is the network. */
  const refused = (file: string, error: HttpClientError.HttpClientError | Cause.TimeoutError) =>
    HttpClientError.isHttpClientError(error) && error.response?.status === 404
      ? new BuiltinSourceChanged({
          message: `${options.entry.directory}/${file} is not in ${commit.slice(0, 12)}, though this release's index lists it`,
          hint: `Run \`notre update\` to reinstall this release, then run \`notre plugins edit start ${options.plugin}\`, or install from a source checkout.`,
        })
      : new BuiltinSourceUnavailable({ message: `the source of ${options.plugin} could not be read: ${at(file)} did not answer (${error.message})`, hint })
  const read = yield* Effect.forEach(
    options.entry.files,
    file =>
      Effect.gen(function* () {
        const bytes = new Uint8Array(
          yield* client.get(at(file.path)).pipe(
            Effect.flatMap(response => response.arrayBuffer),
            Effect.timeout('30 seconds'),
            Effect.mapError(error => refused(file.path, error)),
          ),
        )

        return { file, bytes, actual: yield* digest.digestHex(Digest.sha256, bytes) }
      }),
    { concurrency: 8 },
  )
  const wrong = read.filter(each => each.actual !== each.file.sha256)
  if (wrong.length > 0)
    return yield* new BuiltinSourceChanged({
      message: `${wrong.map(each => each.file.path).join(', ')} of ${options.plugin} ${wrong.length === 1 ? 'is' : 'are'} not what this release's index says ${commit.slice(0, 12)} holds`,
      hint: `Nothing was fetched and nothing changed. Run \`notre update\` to reinstall this release, then run \`notre plugins edit start ${options.plugin}\`, or install from a source checkout.`,
    })
  const bytes = read.reduce((total, each) => total + each.bytes.length, 0)
  yield* Effect.annotateCurrentSpan({ plugin: options.plugin, files: read.length, bytes })
  yield* Effect.forEach(
    read,
    each =>
      Effect.gen(function* () {
        const file = path.join(options.into, each.file.path)
        yield* fs.makeDirectory(path.dirname(file), { recursive: true })
        yield* fs.writeFile(file, each.bytes)
      }).pipe(
        Effect.mapError(
          error =>
            new BuiltinSourceUnavailable({
              message: `the files of ${options.plugin} could not be kept: ${error.message}`,
              hint: `Check that ${options.into} is writable and has room, then run \`notre plugins edit start ${options.plugin}\`.`,
            }),
        ),
      ),
    { concurrency: 8 },
  )

  return { files: read.length, bytes }
})
