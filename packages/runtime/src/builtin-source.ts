import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { listFiles } from './content-hash.ts'

/**
 * `builtin-sources.json`: where a release's built-in plugins came from, and what each of their files hashed to then.
 *
 * A bundle carries the built-in plugins' code, not their files: someone who wants to read or change one has nothing to
 * open. This index says, at the commit the release was built from, which folder of the source repository each built-in
 * package was built from, its version, and the sha256 of every file that folder held, so a later line can fetch a
 * package's folder at `sourceCommit` and refuse a file whose hash differs. The files listed are the ones the draft copy
 * reads (`listFiles` in `content-hash.ts`), so a plugin's source is the same set of files wherever it is read.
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

/** What the index says of one built-in package: its folder and files, and the commit they were hashed at. */
export type BuiltinSourceEntry = { readonly sourceCommit: string } & BuiltinSourcePackage

export class BuiltinSourceInvalid extends Schema.TaggedError<BuiltinSourceInvalid>()('BuiltinSourceInvalid', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** A package's `package.json`, as this index reads it: the version it answers with. */
const PackageVersion = Schema.fromJsonString(Schema.Struct({ version: Schema.String }))

/** One built-in package the build ships: its package name, and its folder in the source repository. */
interface BuiltinSourcePackageSource {
  readonly package: string
  readonly directory: string
}

/**
 * The `builtin-sources.json` a build writes: every built-in package it ships, with the version of its `package.json` and
 * the sha256 of each file of its folder (`listFiles`, the rule the draft copy uses). A package that cannot be read is a
 * typed refusal rather than an entry with no files: an index that lists a package it does not know is worse than none.
 */
export const builtinSourcesText = Effect.fn('builtin sources text')(function* (options: {
  readonly root: string
  /** The commit the release is built from (`git rev-parse HEAD`); the fetch of a package's source reads it. */
  readonly sourceCommit: string
  readonly packages: ReadonlyArray<BuiltinSourcePackageSource>
}): Effect.fn.Return<string, BuiltinSourceInvalid, FileSystem.FileSystem | Path.Path | Digest.Digest> {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const digest = yield* Digest.Digest
  const listed = yield* Effect.forEach(
    options.packages,
    packageSource =>
      Effect.gen(function* () {
        const folder = path.join(options.root, packageSource.directory)
        const { version } = yield* fs.readFileString(path.join(folder, 'package.json')).pipe(Effect.flatMap(Schema.decodeUnknownEffect(PackageVersion)))
        const files = yield* Effect.forEach(
          yield* listFiles(folder),
          file =>
            Effect.flatMap(fs.readFile(path.join(folder, file)), bytes => digest.digestHex(Digest.sha256, bytes)).pipe(
              Effect.map(sha256 => ({ path: file, sha256 })),
            ),
          { concurrency: 16 },
        )

        return [packageSource.package, { directory: packageSource.directory, version, files }] as const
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

  return `${JSON.stringify(index, null, 2)}\n`
})

const decodeIndex = Schema.decodeUnknownEffect(Schema.fromJsonString(BuiltinSourceIndex))

/** The entry `package` has in the index, or none when the index does not ship it. A malformed index is a typed refusal. */
export const readBuiltinSource = Effect.fn('builtin source read')(function* (options: {
  readonly text: string
  readonly package: string
}): Effect.fn.Return<Option.Option<BuiltinSourceEntry>, BuiltinSourceInvalid> {
  const index = yield* decodeIndex(options.text).pipe(
    Effect.mapError(
      () =>
        new BuiltinSourceInvalid({
          message: 'builtin-sources.json is not the index a release writes',
          hint: 'Rebuild the bundle (`node apps/cli/build.ts --no-binaries`): the build writes this file beside it.',
        }),
    ),
  )

  return Option.map(Option.fromUndefinedOr(index.packages[options.package]), entry => ({ ...entry, sourceCommit: index.sourceCommit }))
})
