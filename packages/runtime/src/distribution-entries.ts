import { Effect, Option, Path, Schema, type Types } from 'effect'
import distributionFile from '../distribution.json' with { type: 'json' }
import { builtin } from './builtin.ts'
import { distributionProfile } from './config.ts'
import type { BuiltinPlugin } from './builtins.ts'
import { distributionDirectories } from './distribution-directories.ts'
import { bundledDistribution, type BundledEntryModule, type DistributionMount, type EntryModule } from './distribution-bundle.ts'
import { buildPluginIndex, type PluginIndex, type PluginIndexProfile, type PluginIndexSource } from './plugin-index.ts'
import { loadPluginIndex } from './plugin-index-cache.ts'
import { loadPluginEffect } from './plugin-load.ts'
import type { PeerClientModule } from '@notrecode/runtime-contracts/services'
import type { HttpMountModule } from '@notrecode/transport/http-mount'
import type { DeclaredPeerClient } from './peer-client.ts'

/**
 * The built-in entries the distribution's plugin packages carry (`./builtin`), found through the plugin index
 * (tooling/composition/README.md, how a surface composes) instead of a table the runtime imports: a release build embeds the
 * entry chunks (`distribution-bundle.ts`), a source run indexes the checkout's `plugins/`, or the plugin packages
 * installed beside this one, and imports each entry module by file URL. The runtime names no plugin package, so it depends on none.
 */

const Distribution = Schema.Struct({ packages: Schema.Array(Schema.String) })
const distributionPackages = Schema.decodeUnknownSync(Distribution)(distributionFile).packages

/**
 * The built-in ids the distribution's default profile names, in order. A distribution is data: the plugin packages a
 * build ships, plus a default profile in the format `notre --profile` reads. The runtime and the plugin packages declare
 * the entries; that profile selects them.
 */
export const distributedBuiltinIds = Object.keys(distributionProfile.document.config?.plugins?.builtin ?? {})

/**
 * The sources a source run indexes: the folders that hold the plugin packages the distribution ships. A directory, not a
 * URL: a DOM test environment (happy-dom) hands out a URL that Node's file URL reader refuses.
 */
const distributionSources = Effect.fn('distribution sources')(function* () {
  const directories = yield* distributionDirectories(import.meta.dirname)

  return directories.map((directory): PluginIndexSource => ({ kind: 'distribution', directory, packages: distributionPackages }))
})

/** Every id the distribution names counts as enabled here: the catalogue declares every entry, on or off. */
const catalogueProfile = (ids: ReadonlyArray<string>): PluginIndexProfile => ({
  name: 'distribution',
  layers: [Object.fromEntries(ids.map(id => [id, {}]))],
})

/* oxlint-disable antislop/no-unknown-parameters, antislop/no-known-value-widening, antislop/no-unsafe-dictionary-type --
   the boundary of a module imported by path: its exports have no static type, so each is narrowed here before use. */

export type EntryDeclaration = Parameters<typeof builtin>[0]

/** A built-in entry as a package declares it (`builtin.ts`): an id, a description, a config Schema and a load. */
const isEntryDeclaration = (value: unknown): value is EntryDeclaration =>
  typeof value === 'object' &&
  value !== null &&
  'id' in value &&
  typeof value.id === 'string' &&
  'description' in value &&
  typeof value.description === 'string' &&
  'config' in value &&
  Schema.isSchema(value.config) &&
  (('load' in value && typeof value.load === 'function') || ('plugins' in value && typeof value.plugins === 'function'))

/** The declaration an entry module exports for `id`, when it exports one: what an edited copy of a built-in loads with. */
export const entryDeclarationOf = (module: EntryModule, id: string): EntryDeclaration | undefined =>
  Object.values(module).find((value): value is EntryDeclaration => isEntryDeclaration(value) && value.id === id)

const entriesOf = (module: EntryModule, named: ReadonlySet<string>): ReadonlyArray<BuiltinPlugin> =>
  Object.values(module).flatMap(value => (isEntryDeclaration(value) && named.has(value.id) ? [builtin(value)] : []))

/* oxlint-enable antislop/no-unknown-parameters, antislop/no-known-value-widening, antislop/no-unsafe-dictionary-type */

/**
 * The entry files of a source run: each indexed package with a `./builtin`, its routes and its peer client, as its index row resolves them. `--hot` watches
 * the same files (`hot-plugins.ts`).
 */
export const distributionEntryFiles = Effect.fn('distribution entry files')(function* (options: {
  readonly home: string | undefined
  readonly ids: ReadonlyArray<string>
}) {
  const profile = catalogueProfile(options.ids)
  const sources = yield* distributionSources()
  const index: PluginIndex =
    options.home === undefined
      ? yield* buildPluginIndex({ profile, sources })
      : (yield* loadPluginIndex({ where: { home: options.home, project: null, buildId: 'source' }, profile, sources })).index

  return index.plugins.flatMap(row =>
    row.entryPath === undefined
      ? []
      : [{ id: row.id, package: row.package ?? row.id, entryPath: row.entryPath, mounts: row.mounts, peerClientPath: row.peerClientPath }],
  )
})

/** The entry modules of a source run, each imported by file URL. */
const indexedModules = Effect.fn('distribution entries index')(function* (options: { readonly home: string | undefined; readonly ids: ReadonlyArray<string> }) {
  const path = yield* Path.Path
  const files = yield* distributionEntryFiles(options)

  return yield* Effect.forEach(files, file =>
    Effect.gen(function* () {
      const url = yield* path.toFileUrl(file.entryPath)
      const mounts = yield* Effect.forEach(file.mounts, mount =>
        Effect.map(path.toFileUrl(mount.path), (module): DistributionMount => ({
          plugin: file.id,
          // The manifest Schema refuses a prefix without its leading slash; the type only says so here.
          prefix: `/${mount.prefix.slice(1)}`,
          load: (): Promise<HttpMountModule> => import(module.href),
        })),
      )
      const found: Types.Mutable<BundledEntryModule> = { id: file.id, package: file.package, load: () => import(url.href), mounts }
      if (file.peerClientPath !== undefined) {
        const module = yield* path.toFileUrl(file.peerClientPath)
        found.peerClient = (): Promise<PeerClientModule> => import(module.href)
      }

      return found satisfies BundledEntryModule
    }),
  )
})

/** One index per process: the entries and the routes of a boot read the same one. */
const indexedOnce = new Map<string, ReadonlyArray<BundledEntryModule>>()

/** What the build embeds, else what the index of this checkout or installation finds. */
const distributionModules = Effect.fn('distribution modules')(function* (options: { readonly home: string | undefined; readonly ids: ReadonlyArray<string> }) {
  if (bundledDistribution !== null) return bundledDistribution
  const key = options.ids.join(',')
  const known = indexedOnce.get(key)
  if (known !== undefined) return known
  const modules = yield* indexedModules(options)
  indexedOnce.set(key, modules)

  return modules
})

/** One catalogue per process: the distribution a process runs from does not change under it (`--hot` swaps loads, not entries). */
const loaded = new Map<string, ReadonlyArray<BuiltinPlugin>>()

/**
 * The entries the distribution's packages carry whose ids `ids` names. A package whose entry cannot be imported is left
 * out with a warning: a build that lost a package still boots the rest (golden rule 1), and `plugins.list` reports what
 * the profile names but nothing serves. `home` keeps the index between boots (`plugin-index-cache.ts`).
 */
export const carriedBuiltins = Effect.fn('distribution entries load')(function* (options: { readonly home?: string; readonly ids: ReadonlyArray<string> }) {
  const key = options.ids.join(',')
  const cached = loaded.get(key)
  if (cached !== undefined) return cached
  const modules = yield* distributionModules({ home: options.home, ids: options.ids }).pipe(
    Effect.catch(cause => Effect.as(Effect.logWarning('the distribution plugin packages could not be indexed; booting the runtime entries only', cause), [])),
  )
  const named = new Set(options.ids)
  const imported = yield* Effect.forEach(
    modules,
    module =>
      loadPluginEffect(module.package, module.load).pipe(
        Effect.map(exports => entriesOf(exports, named)),
        Effect.catch(missing => Effect.as(Effect.logWarning(`${missing.message}; its built-in entries are left out (${missing.hint})`), [])),
      ),
    { concurrency: 16 },
  )
  const entries = imported.flat()
  loaded.set(key, entries)

  return entries
})

/**
 * The HTTP routes the distribution's plugins declare, whether or not a profile turns the plugin on: each module decides
 * from its plugin's own settings whether it serves. A server that cannot read them starts without them and says so.
 */
export const distributionMounts = Effect.fn('distribution mounts')(function* (options: { readonly home: string }) {
  const modules = yield* distributionModules({ home: options.home, ids: distributedBuiltinIds }).pipe(
    Effect.catch(cause => Effect.as(Effect.logWarning('the routes of the plugins could not be read; serving without them', cause), [])),
  )

  return modules.flatMap(module => module.mounts)
})

/**
 * The peer client a plugin of the distribution declares (`notrecode.peerClient`), whether or not a profile turns that
 * plugin on; none when no plugin declares one or the distribution cannot be read. Its module is not loaded here.
 */
export const distributionPeerClient = Effect.fn('distribution peer client')(function* (options: { readonly home: string }) {
  const modules = yield* distributionModules({ home: options.home, ids: distributedBuiltinIds }).pipe(
    Effect.catch(cause => Effect.as(Effect.logWarning('the plugins could not be read; peers behind a relay cannot be reached', cause), [])),
  )

  return Option.fromNullishOr(
    modules.flatMap(({ id, peerClient }): ReadonlyArray<DeclaredPeerClient> => (peerClient === undefined ? [] : [{ plugin: id, load: peerClient }]))[0],
  )
})

/** What a draft of a built-in starts from: the folder of its package, and the version that package's manifest names. */
export interface BuiltinPackage {
  readonly directory: string
  readonly version: string | undefined
}

/**
 * The folder of the plugin package a built-in's entry comes from, as the plugin index reads it: what a source checkout
 * holds for that built-in. A release build embeds its entries (`distribution-bundle.ts`) and so carries no source, and a
 * build whose plugin folders do not hold the id answers nothing either.
 */
export const builtinPackage = Effect.fn('distribution builtin package')(function* (id: string) {
  if (bundledDistribution !== null) return Option.none<BuiltinPackage>()
  const index = yield* buildPluginIndex({ profile: catalogueProfile([id]), sources: yield* distributionSources() })
  const row = index.plugins.find(each => each.id === id && each.entryPath !== undefined)

  return Option.map(Option.fromNullishOr(row), found => ({ directory: found.directory, version: found.version }))
})
