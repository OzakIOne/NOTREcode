import { type FileChangeStamp, FileStamp, sameFileStamp } from '@maocode/host'
import { CurrentInvocation, defineOperation } from '@maocode/kernel'
import { Cause, Clock, Config, Context, Deferred, Effect, FileSystem, Option, Path, type PlatformError, Ref, Schema } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { isInstallationHome, PluginSourceName } from './config.ts'

/**
 * Project trust (plan 08 floor 4, plan 11 G9): a repository's `.maocode/` — its config, its plugin directory and the
 * plugin directories the config declares — may only load after a human trusts that directory. A project whose `.claude/` or
 * `.codex/` declares hooks needs trust too (each hook still needs its own approval). A grant is pinned to a
 * fingerprint of those files, so a trusted project that changes asks again.
 */

const trustLevels = ['trusted', 'untrusted', 'changed'] as const
export const TrustLevel = Schema.Literals(trustLevels)
export type TrustLevel = typeof TrustLevel.Type

/** Why a project is trusted: a stored human grant, `trust.default: "trusted"`, `NOTRECODE_TRUST_ALL=1`, or nothing to load. */
const trustSources = ['store', 'default', 'environment', 'nothing-to-load', 'none'] as const
export const TrustSource = Schema.Literals(trustSources)
export type TrustSource = typeof TrustSource.Type

/** The project config file and the top-level keys it sets, so `trust.status` can say what would load. */
export const TrustConfigFile = Schema.Struct({ path: Schema.String, keys: Schema.Array(Schema.String) })
export type TrustConfigFile = typeof TrustConfigFile.Type

/** A directory that would be a plugin source once the project is trusted. */
export const TrustLoadDirectory = Schema.Struct({ name: Schema.String, directory: Schema.String, exists: Schema.Boolean })
export type TrustLoadDirectory = typeof TrustLoadDirectory.Type

/** What a trusted project would load. Paths are absolute; `.maocode` files are relative to it. */
export const TrustLoads = Schema.Struct({
  config: Schema.NullOr(TrustConfigFile),
  files: Schema.Array(Schema.String),
  /** `.maocode/` files above the per-file cap: fingerprinted by size, mtime and their first and last 64 KiB. */
  large: Schema.Array(Schema.String),
  plugins: Schema.Array(Schema.String),
  directories: Schema.Array(TrustLoadDirectory),
  /** Claude Code / Codex files in the project that declare hooks (`.claude/settings*.json`, `.codex/hooks.json`). */
  hooks: Schema.Array(Schema.String),
})
export type TrustLoads = typeof TrustLoads.Type

export const TrustReport = Schema.Struct({
  /** Canonical (real) path: the trust store is keyed by it. */
  project: Schema.String,
  status: TrustLevel,
  source: TrustSource,
  /** Content hash of the project config, hooks and plugin file list. */
  fingerprint: Schema.String,
  /** The fingerprint a human granted, when there is a grant for this project. */
  trustedFingerprint: Schema.NullOr(Schema.String),
  reaskOnChange: Schema.Boolean,
  loads: TrustLoads,
  /** What to do about an untrusted or changed project; `null` when nothing needs doing. */
  hint: Schema.NullOr(Schema.String),
})
export type TrustReport = typeof TrustReport.Type

/** The trust slice of `runtime.info`. */
export const TrustInfo = Schema.Struct({
  project: Schema.String,
  status: TrustLevel,
  source: TrustSource,
  fingerprint: Schema.String,
  hint: Schema.NullOr(Schema.String),
})
export type TrustInfo = typeof TrustInfo.Type

export class TrustError extends Schema.TaggedError<TrustError>()('TrustError', {
  reason: Schema.String,
  hint: Schema.String,
}) {}

/** What the runtime does when a grant or a revoke lands in the process: load or unload the project sources. */
export interface TrustChange {
  readonly report: TrustReport
  readonly previous: TrustLevel | null
}

type TrustReaction = (change: TrustChange) => Effect.Effect<void>

export interface TrustStoreShape {
  /** `trusted | untrusted | changed` for a project path, with what would load. Read-only. */
  readonly status: (project: string) => Effect.Effect<TrustReport, TrustError>
  /** Records a human grant pinned to the current fingerprint. */
  readonly grant: (input: { readonly project: string; readonly confirm: boolean }) => Effect.Effect<TrustReport, TrustError>
  /** Forgets the grant for a project. */
  readonly revoke: (input: { readonly project: string }) => Effect.Effect<TrustReport, TrustError>
  /** Installed once by the runtime, so a grant applies to the plugin host without a restart. */
  readonly setReaction: (reaction: TrustReaction) => Effect.Effect<void>
  /** Replaces `trust.default` / `trust.reaskOnChange` when the installation config changes; the next `status` uses them. */
  readonly setPolicy: (policy: TrustPolicy) => Effect.Effect<void>
}

export class TrustStore extends Context.Service<TrustStore, TrustStoreShape>()('maocode/runtime/TrustStore') {}

export const TrustStatusInput = Schema.Struct({
  /** The project directory; defaults to the runtime's project. */
  project: Schema.optionalKey(Schema.String),
})

export const TrustGrantInput = Schema.Struct({
  project: Schema.optionalKey(Schema.String),
  /** Must be true: trusting a project makes its plugins and hooks run. */
  confirm: Schema.Boolean,
})

export const TrustRevokeInput = Schema.Struct({
  project: Schema.optionalKey(Schema.String),
  /** Must be true: revoking unloads the project's plugins and hooks from the running runtime. */
  confirm: Schema.Literal(true),
})

export const trustStatus = defineOperation({
  id: 'trust.status',
  kind: 'query',
  description:
    'Reports whether a project directory is trusted, untrusted or changed since it was trusted, and what would load from its .maocode/ (config keys, plugin files, plugin directories). Read-only.',
  input: TrustStatusInput,
  output: TrustReport,
  error: TrustError,
})

export const trustGrant = defineOperation({
  id: 'trust.grant',
  kind: 'mutation',
  description:
    'Trusts a project directory so its .maocode/ config, plugins and hooks load, pinned to a content fingerprint. Runs only when the user asked: needs an explicit `confirm: true` and only a human participant may grant. Takes effect in this runtime without a restart: its plugins, profiles and config keys are re-applied on the new generation.',
  input: TrustGrantInput,
  output: TrustReport,
  error: TrustError,
})

export const trustRevoke = defineOperation({
  id: 'trust.revoke',
  kind: 'mutation',
  description:
    'Forgets a project directory’s trust grant, so its .maocode/ no longer loads; the running runtime drops its project plugins. Runs only when the user asked: needs an explicit `confirm: true`; `trust.grant` reverses it. Trust granted by `trust.default: "trusted"` or NOTRECODE_TRUST_ALL keeps applying.',
  input: TrustRevokeInput,
  output: TrustReport,
  error: TrustError,
})

/** The installation settings that decide whether a project may load before a grant. */
export interface TrustPolicy {
  readonly default: 'ask' | 'trusted'
  readonly reaskOnChange: boolean
}

const StoredGrant = Schema.Struct({ fingerprint: Schema.String, grantedAt: Schema.Number, grantedBy: Schema.String })

/**
 * Trust of one project and where it comes from, in the order the report explains it: the `NOTRECODE_TRUST_ALL` override, the
 * installation's default, a project that loads nothing, no grant at all, then a grant whose fingerprint no longer matches.
 */
const trustOf = (state: {
  readonly trustAll: boolean
  readonly policy: TrustPolicy
  readonly empty: boolean
  readonly stored: Option.Option<typeof StoredGrant.Type>
  readonly fingerprint: string
}): Pick<TrustInfo, 'status' | 'source'> => {
  if (state.trustAll) return { status: 'trusted', source: 'environment' }
  if (state.policy.default === 'trusted') return { status: 'trusted', source: 'default' }
  if (state.empty) return { status: 'trusted', source: 'nothing-to-load' }
  if (Option.isNone(state.stored)) return { status: 'untrusted', source: 'none' }
  if (state.policy.reaskOnChange && state.stored.value.fingerprint !== state.fingerprint) return { status: 'changed', source: 'store' }
  return { status: 'trusted', source: 'store' }
}

const TrustFile = Schema.fromJsonString(Schema.Struct({ version: Schema.Literal(1), projects: Schema.Record(Schema.String, StoredGrant) }))

const JsonObject = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))

/** The part of a project config trust needs before the file may be decoded as the real config. */
const ProjectHints = Schema.Struct({
  plugins: Schema.optionalKey(Schema.Struct({ directories: Schema.optionalKey(Schema.Array(Schema.String)) })),
})

/** A file whose `hooks` key holds at least one event: it can run commands once its hooks are approved. */
const HooksDeclared = Schema.Struct({ hooks: Schema.Record(Schema.String, Schema.Unknown) })

/** The Claude Code and Codex files external hooks read from a project. */
const hookFiles = ['.claude/settings.json', '.claude/settings.local.json', '.codex/hooks.json'] as const

const isPluginDirectoryEntry = (name: string) => name.endsWith('.plugin.ts') && !name.startsWith('.')

/**
 * Callers asking about one key while its answer is being computed wait for that answer instead of computing it again. A
 * caller arriving after it finished computes a new one, so nothing is kept between calls.
 */
const singleFlight = <A, E>(run: (key: string) => Effect.Effect<A, E>) => {
  const running = new Map<string, Deferred.Deferred<A, E>>()
  return (key: string): Effect.Effect<A, E> =>
    Effect.suspend(() => {
      const shared = running.get(key)
      if (shared !== undefined) return Deferred.await(shared)
      const deferred = Deferred.makeUnsafe<A, E>()
      running.set(key, deferred)
      return run(key).pipe(
        Effect.onExit(exit =>
          Effect.sync(() => {
            running.delete(key)
            Deferred.doneUnsafe(deferred, exit)
          }),
        ),
      )
    })
}

/**
 * Fingerprinting bounds. A project's `.maocode/` is a cloned repository's to write, so trust may not read it all: a
 * project in `$HOME` read the installation home and a 300 MB binary exhausted the heap (2026-11-26).
 */
const maxFingerprintFiles = 512
const maxHashedFileBytes = 4 * 1024 * 1024
const fingerprintEdgeBytes = 64 * 1024
const fingerprintConcurrency = 4
const walkConcurrency = 8

interface HashedFile {
  readonly stamp: FileChangeStamp
  readonly hash: string
  readonly racy: boolean
}

/** The hashes one fingerprint may reuse, and the ones it leaves for the next. */
interface Hashed {
  readonly previous: ReadonlyMap<string, HashedFile>
  readonly next: Map<string, HashedFile>
}

/** One thing the fingerprint covers: a regular file, a file over the cap, or a symbolic link's target path. */
type FingerprintEntry =
  | { readonly _tag: 'File'; readonly key: string; readonly absolute: string; readonly stamp: Option.Option<FileChangeStamp> }
  | { readonly _tag: 'Large'; readonly key: string; readonly absolute: string; readonly size: bigint; readonly mtimeMillis: number }
  | { readonly _tag: 'Link'; readonly key: string; readonly target: string }

/** Reads the grant store; an unreadable or corrupt file trusts nobody and says how to fix it. */
const emptyStore: Readonly<Record<string, typeof StoredGrant.Type>> = {}

const readStore = (options: { readonly fs: FileSystem.FileSystem; readonly file: string }) =>
  Effect.gen(function* () {
    if (!(yield* options.fs.exists(options.file))) return emptyStore
    const text = yield* options.fs.readFileString(options.file)
    const decoded = yield* Effect.result(Schema.decodeUnknownEffect(TrustFile)(text))
    if (decoded._tag === 'Failure') {
      yield* Effect.logWarning(
        `${options.file} is unreadable (${decoded.failure.message}), so no project is trusted. Fix or remove it; trusting a project again rewrites it.`,
      )
      return emptyStore
    }
    return decoded.success.projects
  })

const writeStore = (options: {
  readonly fs: FileSystem.FileSystem
  readonly file: string
  readonly home: string
  readonly projects: Readonly<Record<string, typeof StoredGrant.Type>>
}) =>
  Effect.gen(function* () {
    const json = yield* Schema.encodeEffect(TrustFile)({ version: 1, projects: options.projects })
    yield* options.fs.makeDirectory(options.home, { recursive: true })
    yield* options.fs.writeFileString(`${options.file}.tmp`, json)
    yield* options.fs.rename(`${options.file}.tmp`, options.file)
  })

/**
 * The trust store of one installation. Keyed by canonical project path; each grant pins a fingerprint of the project
 * config, the `.maocode/` files (hooks and plugins included) and the plugin files of the directories the config declares.
 */
export const makeProjectTrust = Effect.fn('project trust store')(function* (options: {
  readonly home: string
  readonly policy: TrustPolicy
  /** A file changed this close to the moment it was hashed is hashed again next time (git's racy-index rule). Default 2 s. */
  readonly racyWindowMillis?: number
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const digest = yield* Digest.Digest
  const storeFile = path.join(options.home, 'trust.json')
  const reaction = yield* Ref.make<Option.Option<TrustReaction>>(Option.none())
  const policy = yield* Ref.make(options.policy)
  const trustAll = yield* Config.option(Config.String('NOTRECODE_TRUST_ALL')).pipe(
    Effect.map(Option.exists(value => value === '1' || value.toLowerCase() === 'true')),
  )
  const decoder = new TextDecoder()
  const hash = (text: string) => digest.digestHex(Digest.sha256, new TextEncoder().encode(text))
  const hashBytes = (bytes: Uint8Array) => digest.digestHex(Digest.sha256, bytes)
  const stamps = yield* FileStamp
  const racyWindowNanos = BigInt(options.racyWindowMillis ?? 2_000) * 1_000_000n
  /** Each project's file hashes from its last fingerprint, by path, each with the stamp read before the file was. */
  const hashes = new Map<string, ReadonlyMap<string, HashedFile>>()

  /**
   * A file's hash, reused while its change stamp holds (bench/recompute/trust-status.ts: every `config.get` hashed all of
   * `.maocode/`). A stamp within the racy window of the moment it was hashed is never reused: a second write in the same
   * timestamp tick would leave it unchanged. A host without stamps hashes every time.
   */
  const hashFile = (absolute: string, stamp: Option.Option<FileChangeStamp>, hashed: Hashed) =>
    Effect.gen(function* () {
      const known = hashed.previous.get(absolute)
      if (Option.isSome(stamp) && known !== undefined && !known.racy && sameFileStamp(known.stamp, stamp.value)) {
        hashed.next.set(absolute, known)
        return known.hash
      }
      const digested = yield* hashBytes(yield* fs.readFile(absolute))
      if (Option.isSome(stamp)) {
        const now = yield* Clock.currentTimeNanos
        const changed = stamp.value.mtimeNs > stamp.value.ctimeNs ? stamp.value.mtimeNs : stamp.value.ctimeNs
        hashed.next.set(absolute, { stamp: stamp.value, hash: digested, racy: now - changed < racyWindowNanos })
      }
      return digested
    })

  /**
   * One entry's type, size and mtime, by one lstat that never follows a link: the change stamp's when this host has
   * stamps (its bigint lstat also keys the hash memo), else Effect's.
   */
  const statOf = (absolute: string) =>
    Effect.gen(function* () {
      const stamp = yield* stamps.stamp(absolute)
      if (Option.isSome(stamp)) return { type: stamp.value.kind, size: stamp.value.size, mtimeMillis: Number(stamp.value.mtimeNs / 1_000_000n), stamp }
      const info = yield* fs.lstat(absolute)
      const mtimeMillis = Option.match(info.mtime, { onNone: () => 0, onSome: date => date.getTime() })
      return { type: info.type, size: info.size, mtimeMillis, stamp: Option.none<FileChangeStamp>() }
    })

  /** One entry: a symbolic link is never followed, so its target path is the only thing fingerprinted. */
  const classify = (options: { readonly absolute: string; readonly key: string; readonly stat: Effect.Success<ReturnType<typeof statOf>> }) =>
    Effect.gen(function* () {
      const { absolute, key, stat } = options
      if (stat.type === 'SymbolicLink') return Option.some({ _tag: 'Link', key, target: yield* fs.readLink(absolute) } satisfies FingerprintEntry)
      if (stat.type !== 'File') return Option.none<FingerprintEntry>()
      if (stat.size <= BigInt(maxHashedFileBytes)) return Option.some({ _tag: 'File', key, absolute, stamp: stat.stamp } satisfies FingerprintEntry)
      return Option.some({ _tag: 'Large', key, absolute, size: stat.size, mtimeMillis: stat.mtimeMillis } satisfies FingerprintEntry)
    })

  /**
   * Walks `.maocode/` without following a link, refusing past the file cap instead of growing without bound. With change
   * stamps the entries of a directory are read eight at a time (the walk was two sequential lstats per file, most of a
   * `config.get`); without, one at a time as before. The entries are sorted by key either way, and a count past the cap
   * is checked as it is taken, so the refusal names the same count.
   */
  const walkRoot = (options: { readonly root: string }) =>
    Effect.gen(function* () {
      const entries: Array<FingerprintEntry> = []
      const concurrency = Option.isSome(yield* stamps.stamp(options.root)) ? walkConcurrency : 1
      let seen = 0
      const visit = (directory: string, prefix: string): Effect.Effect<void, PlatformError.PlatformError | TrustError> =>
        Effect.flatMap(fs.readDirectory(directory), names =>
          Effect.forEach(
            names,
            name =>
              Effect.gen(function* () {
                const key = prefix === '' ? name : `${prefix}/${name}`
                const absolute = path.join(directory, name)
                const stat = yield* statOf(absolute)
                if (stat.type === 'Directory') {
                  // Installed dependencies, not the project's own config, hooks or plugin files: the plugin manager hashes
                  // plugin content without them for the same reason. Maocode writes its plugin API shims there too, and
                  // counting them would make a just-granted project read as changed.
                  if (name === 'node_modules') return
                  return yield* visit(absolute, key)
                }
                seen += 1
                if (seen > maxFingerprintFiles)
                  return yield* new TrustError({
                    reason: `${options.root} holds ${seen} files, above the ${maxFingerprintFiles}-file limit the trust fingerprint reads`,
                    hint: `Remove generated files and caches from the project's .maocode/, or move them outside it, then trust the project again.`,
                  })
                const entry = yield* classify({ absolute, key, stat })
                if (Option.isSome(entry)) entries.push(entry.value)
              }),
            { concurrency, discard: true },
          ),
        )
      yield* visit(options.root, '')
      return entries.toSorted((left, right) => left.key.localeCompare(right.key))
    })

  const readRange = (file: FileSystem.File, position: bigint, length: number) =>
    Effect.gen(function* () {
      const buffer = new Uint8Array(length)
      const read = yield* file.read(buffer, { position })
      return buffer.subarray(0, read)
    })

  const fingerprintOf = (entry: FingerprintEntry, hashed: Hashed) =>
    Effect.gen(function* () {
      if (entry._tag === 'Link') return `link:${entry.key}:${entry.target}`
      if (entry._tag === 'File') return `file:${entry.key}:${yield* hashFile(entry.absolute, entry.stamp, hashed)}`
      // Above the cap the file is never read whole: any realistic edit changes the size, the mtime or one of the edges.
      const edges = yield* Effect.scoped(
        Effect.gen(function* () {
          const file = yield* fs.open(entry.absolute, { flag: 'r', noFollow: true })
          const head = yield* readRange(file, 0n, fingerprintEdgeBytes)
          const tail = yield* readRange(file, entry.size - BigInt(fingerprintEdgeBytes), fingerprintEdgeBytes)
          const combined = new Uint8Array(head.length + tail.length)
          combined.set(head)
          combined.set(tail, head.length)
          return combined
        }),
      )
      return `large:${entry.key}:${entry.size}:${entry.mtimeMillis}:${yield* hashBytes(edges)}`
    })

  const canonical = (project: string) =>
    Effect.gen(function* () {
      const resolved = path.resolve(project)
      if (!(yield* fs.exists(resolved)))
        return yield* new TrustError({
          reason: `project directory ${resolved} does not exist`,
          hint: 'Pass an existing directory, for example `mao trust --project /path/to/repo`.',
        })
      return yield* fs.realPath(resolved).pipe(
        Effect.mapError(
          error =>
            new TrustError({
              reason: `cannot resolve ${resolved}: ${error.message}`,
              hint: 'Check that the directory and its parents are readable.',
            }),
        ),
      )
    })

  /**
   * What a project would load, and the content hash that names it. The `.maocode/` walk includes hooks and plugin
   * files; plugin files in directories the config declares outside `.maocode/` are hashed too.
   */
  const inspect = (project: string) =>
    Effect.gen(function* () {
      const maocode = path.join(project, '.maocode')
      const configPath = path.join(maocode, 'config.json')
      const ownMaocode = !(yield* isInstallationHome({ home: options.home, project }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      ))
      const configInfo = ownMaocode ? yield* Effect.option(fs.lstat(configPath)) : Option.none()
      const configText =
        ownMaocode && Option.exists(configInfo, info => info.type === 'File') ? Option.some(yield* fs.readFileString(configPath)) : Option.none<string>()
      const parsed = Option.isSome(configText) ? yield* Effect.option(Schema.decodeUnknownEffect(JsonObject)(configText.value)) : Option.none()
      const hints = Option.isSome(parsed)
        ? yield* Effect.option(Schema.decodeUnknownEffect(ProjectHints)(parsed.value))
        : Option.none<typeof ProjectHints.Type>()
      const config: TrustConfigFile | null = Option.match(configText, {
        onNone: () => null,
        onSome: () => ({ path: configPath, keys: Option.match(parsed, { onNone: () => [], onSome: raw => Object.keys(raw) }) }),
      })

      const declared = Option.match(hints, {
        onNone: (): ReadonlyArray<string> => [],
        onSome: value => value.plugins?.directories ?? [],
      })
      const candidates = ownMaocode
        ? [
            { name: 'project', directory: path.join(maocode, 'plugins') },
            ...declared.map(directory => ({ name: PluginSourceName.of(path.resolve(project, directory)), directory: path.resolve(project, directory) })),
          ]
        : []
      const unique = candidates.filter((entry, index) => candidates.findIndex(other => other.directory === entry.directory) === index)
      const directories = yield* Effect.forEach(unique, entry => Effect.map(fs.exists(entry.directory), exists => ({ ...entry, exists })))

      const walked = ownMaocode && (yield* fs.exists(maocode)) ? yield* walkRoot({ root: maocode }) : []
      const walkedFiles = walked.flatMap(entry => (entry._tag === 'Link' ? [] : [entry]))

      const outside = directories.filter(entry => {
        const relative = path.relative(maocode, entry.directory)
        return entry.exists && !(relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative)))
      })
      const external = yield* Effect.forEach(
        outside,
        entry =>
          Effect.gen(function* () {
            const info = yield* fs.lstat(entry.directory)
            if (info.type === 'SymbolicLink') return { parts: [`linkdir:${entry.directory}:${yield* fs.readLink(entry.directory)}`], entries: [] }
            if (info.type !== 'Directory') return { parts: [], entries: [] }
            const names = (yield* fs.readDirectory(entry.directory)).filter(isPluginDirectoryEntry)
            const entries = yield* Effect.forEach(
              names,
              name =>
                Effect.gen(function* () {
                  const absolute = path.join(entry.directory, name)
                  return yield* classify({ absolute, key: `plugin:${entry.directory}:${name}`, stat: yield* statOf(absolute) })
                }),
              { concurrency: fingerprintConcurrency },
            )
            return { parts: [], entries: entries.flatMap(entry => (Option.isSome(entry) ? [entry.value] : [])) }
          }),
        { concurrency: fingerprintConcurrency },
      )
      const externalEntries = external.flatMap(entry => entry.entries).toSorted((left, right) => left.key.localeCompare(right.key))
      const totalFiles = walked.length + externalEntries.length
      if (totalFiles > maxFingerprintFiles)
        return yield* new TrustError({
          reason: `${maocode} and the plugin directories its config declares hold ${totalFiles} files, above the ${maxFingerprintFiles}-file limit the trust fingerprint reads`,
          hint: `Remove generated files and caches from the project's .maocode/ and from those plugin directories, or move them outside the project, then trust it again.`,
        })
      const hashed: Hashed = { previous: hashes.get(project) ?? new Map(), next: new Map() }
      const externalParts = yield* Effect.forEach(externalEntries, entry => fingerprintOf(entry, hashed), { concurrency: fingerprintConcurrency })
      const walkedParts = yield* Effect.forEach(walked, entry => fingerprintOf(entry, hashed), { concurrency: fingerprintConcurrency })
      hashes.set(project, hashed.next)

      const hookTexts = yield* Effect.forEach(
        hookFiles,
        relative =>
          Effect.gen(function* () {
            const absolute = path.join(project, relative)
            const info = yield* Effect.option(fs.lstat(absolute))
            if (!Option.exists(info, value => value.type === 'File')) return []
            const bytes = yield* fs.readFile(absolute)
            const declared = yield* Effect.option(Schema.decodeUnknownEffect(Schema.fromJsonString(HooksDeclared))(decoder.decode(bytes)))
            return Option.exists(declared, value => Object.keys(value.hooks).length > 0) ? [{ relative, absolute, bytes }] : []
          }),
        { concurrency: fingerprintConcurrency },
      )
      const hookSources = hookTexts.flat()
      const hookParts = yield* Effect.forEach(hookSources, entry => Effect.map(hashBytes(entry.bytes), value => `hooks:${entry.relative}:${value}`))

      const parts = ['maocode-trust-v2', ...walkedParts, ...external.flatMap(entry => entry.parts), ...externalParts, ...hookParts]
      const loads: TrustLoads = {
        config,
        files: walked.map(entry => entry.key),
        large: walked.flatMap(entry => (entry._tag === 'Large' ? [entry.key] : [])),
        plugins: [
          ...new Set([
            ...walkedFiles.filter(entry => isPluginDirectoryEntry(path.basename(entry.key))).map(entry => entry.absolute),
            ...externalEntries.flatMap(entry => (entry._tag === 'Link' ? [] : [entry.absolute])),
          ]),
        ].sort(),
        directories,
        hooks: hookSources.map(entry => entry.absolute),
      }
      return { fingerprint: yield* hash(parts.join('\n')), loads }
    })

  /** Maps filesystem and decode failures to the operation's own error, so every caller sees one type with a recovery hint. */
  const guarded = <A>(effect: Effect.Effect<A, PlatformError.PlatformError | Schema.SchemaError | TrustError>): Effect.Effect<A, TrustError> =>
    effect.pipe(
      Effect.catchTags({
        PlatformError: error =>
          Effect.fail(
            new TrustError({
              reason: `cannot read the project or the trust store: ${error.message}`,
              hint: 'Check that the project directory and NOTRECODE_HOME are readable, and that NOTRECODE_HOME is writable to grant trust.',
            }),
          ),
        SchemaError: error =>
          Effect.fail(
            new TrustError({
              reason: `the trust store is unreadable: ${error.message}`,
              hint: `Fix or remove ${storeFile}, then try again; trusting a project rewrites it.`,
            }),
          ),
      }),
    )

  const reactionOf = (change: TrustChange) =>
    Effect.gen(function* () {
      const installed = yield* Ref.get(reaction)
      if (Option.isNone(installed)) return
      yield* installed
        .value(change)
        .pipe(
          Effect.catchCause(cause =>
            Effect.logWarning(
              `project trust changed but the runtime could not apply it (${Cause.pretty(cause)}). Restart the runtime to load or drop .maocode/ sources.`,
            ),
          ),
        )
    })

  // Opening the web page asks `config.get` and `profiles.list` about two dozen times at once, each walking and hashing
  // `.maocode/` again (bench/recompute/trust-status.ts).
  const inspectShared = singleFlight(inspect)

  const statusOf = (project: string) =>
    Effect.gen(function* () {
      const current = yield* Ref.get(policy)
      const inspected = yield* inspectShared(project)
      const projects = yield* readStore({ fs, file: storeFile })
      const stored = Option.fromNullishOr(projects[project])
      const trustedFingerprint = Option.match(stored, { onNone: () => null, onSome: grant => grant.fingerprint })
      const empty = inspected.loads.files.length === 0 && inspected.loads.plugins.length === 0 && inspected.loads.hooks.length === 0
      const { status, source } = trustOf({ trustAll, policy: current, empty, stored, fingerprint: inspected.fingerprint })
      const hint =
        status === 'untrusted'
          ? 'Run `mao trust` to load .maocode/ from this project.'
          : status === 'changed'
            ? 'This project’s .maocode/ changed since you trusted it. Run `mao trust` to review it and trust it again.'
            : null
      return {
        project,
        status,
        source,
        fingerprint: inspected.fingerprint,
        trustedFingerprint,
        reaskOnChange: current.reaskOnChange,
        loads: inspected.loads,
        hint,
      } satisfies TrustReport
    })

  const status = (project: string) =>
    guarded(
      Effect.gen(function* () {
        const canonicalProject = yield* canonical(project)
        return yield* statusOf(canonicalProject)
      }),
    )

  const grant = (input: { readonly project: string; readonly confirm: boolean }) =>
    guarded(
      Effect.gen(function* () {
        const invocation = yield* CurrentInvocation
        if (invocation.participant.kind !== 'human')
          return yield* new TrustError({
            reason: `only a human can grant project trust; ${invocation.participant.kind} "${invocation.participant.id}" cannot`,
            hint: 'Ask the user to run `mao trust` in the project directory, or to call trust.grant as a human participant.',
          })
        if (input.confirm !== true)
          return yield* new TrustError({
            reason: 'trust.grant needs an explicit confirm: true',
            hint: 'Read what would load with `mao trust status`, then run `mao trust` (or pass confirm: true) to load .maocode/ from this project.',
          })
        const project = yield* canonical(input.project)
        const before = yield* statusOf(project)
        const projects = yield* readStore({ fs, file: storeFile })
        yield* writeStore({
          fs,
          file: storeFile,
          home: options.home,
          projects: {
            ...projects,
            [project]: { fingerprint: before.fingerprint, grantedAt: yield* Clock.currentTimeMillis, grantedBy: invocation.participant.id },
          },
        })
        const report = yield* statusOf(project)
        yield* reactionOf({ report, previous: before.status })
        return report
      }),
    )

  const revoke = (input: { readonly project: string }) =>
    guarded(
      Effect.gen(function* () {
        const project = yield* canonical(input.project)
        const before = yield* statusOf(project)
        const projects = yield* readStore({ fs, file: storeFile })
        yield* writeStore({
          fs,
          file: storeFile,
          home: options.home,
          projects: Object.fromEntries(Object.entries(projects).filter(([key]) => key !== project)),
        })
        const report = yield* statusOf(project)
        yield* reactionOf({ report, previous: before.status })
        return report
      }),
    )

  return {
    status,
    grant,
    revoke,
    setReaction: (next: TrustReaction) => Ref.set(reaction, Option.some(next)),
    setPolicy: (next: TrustPolicy) => Ref.set(policy, next),
  } satisfies TrustStoreShape
})
