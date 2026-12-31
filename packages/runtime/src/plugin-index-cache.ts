import { ContentHash } from '@notrecode/kernel/hash'
import { Clock, Effect, FileSystem, Option, Path, Schema } from 'effect'
import { buildPluginIndex, enabledPluginIds, PluginIndex, type PluginIndexProfile, type PluginIndexSource } from './plugin-index.ts'

/**
 * The plugin index on disk, one file per profile under `<home>/cache`, keyed by a stat signature of everything that
 * decides it (the pattern of the CLI's exposed manifest, `apps/cli/src/exposed/manifest-file.ts`): a hit is one read and
 * one JSON parse, a miss rebuilds and rewrites the file. Only stats and directory listings compute the key, never a parse.
 */

const CachedIndex = Schema.Struct({
  format: Schema.Literal(2),
  key: Schema.String,
  index: PluginIndex,
})

const CachedIndexJson = Schema.fromJsonString(CachedIndex)

const cacheFilePattern = /^plugin-index\.[0-9a-f]{8}\.json$/u

export const pluginIndexFile = Effect.fn('plugin index file')(function* (options: { readonly home: string; readonly profile: string }) {
  const path = yield* Path.Path

  return path.join(options.home, 'cache', `plugin-index.${ContentHash.short(options.profile)}.json`)
})

interface PluginIndexWhere {
  readonly home: string
  /** The project whose `.notrecode/` is read; `null` for none. */
  readonly project: string | null
  /** The running build (`NOTRE_BUILD_ID`, or the checkout's source key): another build never trusts this one's index. */
  readonly buildId: string
}

/**
 * `path:mtime:size` for each config file, lockfile and profile, and for each source's package manifests, plus the build,
 * the profile and the ids it enables (a flag or an environment variable may pick them, not only a file).
 */
const signature = Effect.fn('plugin index signature')(function* (options: {
  readonly where: PluginIndexWhere
  readonly profile: PluginIndexProfile
  readonly sources: ReadonlyArray<PluginIndexSource>
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const stamp = (file: string) =>
    fs.stat(file).pipe(
      Effect.map(
        info =>
          `${file}:${Option.getOrElse(
            Option.map(info.mtime, date => date.getTime()),
            () => 0,
          )}:${String(info.size)}`,
      ),
      Effect.orElseSucceed(() => `${file}:-`),
    )
  const children = (directory: string) =>
    fs.readDirectory(directory).pipe(
      Effect.map(names => names.filter(name => !name.startsWith('.')).sort()),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    )
  const listing = (directory: string) =>
    Effect.flatMap(children(directory), names => Effect.forEach(names, name => stamp(path.join(directory, name)), { concurrency: 16 }))
  const manifests = (directory: string) => [path.join(directory, 'package.json'), path.join(directory, 'notrecode.plugin.json')]
  const sourceStamps = (source: PluginIndexSource) =>
    Effect.flatMap(children(source.directory), names =>
      Effect.forEach([...manifests(source.directory), ...names.flatMap(name => manifests(path.join(source.directory, name)))], stamp, {
        concurrency: 16,
      }),
    )

  const projectFiles = options.where.project === null ? [] : [path.join(options.where.project, '.notrecode', 'config.json')]
  const files = yield* Effect.forEach(
    [
      path.join(options.where.home, 'config.json'),
      path.join(options.where.home, 'plugins.lock.json'),
      path.join(options.where.home, 'trust.json'),
      ...projectFiles,
    ],
    stamp,
    { concurrency: 'unbounded' },
  )
  const profileDirectories = [
    path.join(options.where.home, 'profiles'),
    ...(options.where.project === null ? [] : [path.join(options.where.project, '.notrecode', 'profiles')]),
  ]
  const profiles = yield* Effect.forEach(profileDirectories, listing, { concurrency: 'unbounded' })
  const sources = yield* Effect.forEach(options.sources, sourceStamps, { concurrency: 4 })

  return [
    ...files,
    ...profiles.flat(),
    ...sources.flat(),
    `build:${options.where.buildId}`,
    `profile:${options.profile.name}`,
    `enabled:${enabledPluginIds(options.profile).join(',')}`,
  ].join('\n')
})

const readCached = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return yield* Schema.decodeUnknownEffect(CachedIndexJson)(yield* fs.readFileString(file))
  }).pipe(Effect.option)

const encodeCached = Schema.encodeEffect(CachedIndexJson)

/** Written beside the target and renamed over it, so a concurrent boot reads the old index or the new one, never half. */
const writeCached = Effect.fn('plugin index write')(function* (options: { readonly file: string; readonly key: string; readonly index: PluginIndex }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* fs.makeDirectory(path.dirname(options.file), { recursive: true })
  const temporary = `${options.file}.${String(yield* Clock.currentTimeMillis)}.tmp`
  yield* fs.writeFileString(temporary, yield* encodeCached({ format: 2, key: options.key, index: options.index }))
  yield* fs.rename(temporary, options.file)
})

/**
 * The index of `profile` over `sources`: the cached one while its key holds (`hit`), else a fresh one, written for the
 * next boot. A write that fails costs the next boot a rebuild, never this one its index.
 */
export const loadPluginIndex = Effect.fn('plugin index load')(function* (options: {
  readonly where: PluginIndexWhere
  readonly profile: PluginIndexProfile
  readonly sources: ReadonlyArray<PluginIndexSource>
}) {
  const file = yield* pluginIndexFile({ home: options.where.home, profile: options.profile.name })
  const key = yield* signature(options)
  const cached = yield* readCached(file)
  if (Option.isSome(cached) && cached.value.key === key) return { hit: true, index: cached.value.index }

  const index = yield* buildPluginIndex({ profile: options.profile, sources: options.sources })
  yield* writeCached({ file, key, index }).pipe(
    Effect.catch(cause => Effect.logWarning(`the plugin index could not be cached in ${file}; the next start rebuilds it`, cause)),
  )

  return { hit: false, index }
})

/**
 * Drops every profile's cached index: an install, an update or a removal changes what a source holds in ways a stat
 * signature of the lockfile alone may miss (a marketplace package replaced in place).
 */
export const invalidatePluginIndex = Effect.fn('plugin index invalidate')(function* (options: { readonly home: string }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = path.join(options.home, 'cache')
  const names = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
  yield* Effect.forEach(
    names.filter(name => cacheFilePattern.test(name)),
    name => fs.remove(path.join(directory, name)).pipe(Effect.ignore),
    { discard: true },
  )
})
