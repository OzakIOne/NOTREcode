import { Host } from '@maocode/host'
import * as Digest from 'effect/crypto/Digest'
import { Console, Effect, FileSystem, Option, Path, Schema } from 'effect'

/**
 * Work avoidance for the repository's gates: a gate declares the globs its answer depends on, and a run whose inputs
 * hash to the key of the last successful run is skipped. Every gate that uses this is a `--check`: it reads its inputs
 * and writes nothing, so a cache hit reports the same verdict the run would have.
 *
 * The key is a content hash, never a timestamp: a changed input always reruns the gate. The cache lives under
 * `node_modules/.cache/maocode-gates` (never committed, `NOTRECODE_GATE_CACHE_DIR` points it elsewhere and the tests use a
 * temporary directory), and `--no-cache` forces the run.
 */

/** One gate's cache identity: the name it is stored under, and the inputs whose content decides whether it must run. */
export interface GateScope {
  readonly gate: string
  readonly root: string
  /** Repository-relative globs: `*` stays within one path segment, `**` crosses segments. */
  readonly globs: ReadonlyArray<string>
  /** The `--no-cache` flag: run the gate even when its inputs are unchanged. */
  readonly noCache: boolean
}

/** A failure of the cache itself. The inputs could not be read, so "unchanged" cannot be claimed. */
export class GateCacheFailure extends Schema.TaggedError<GateCacheFailure>()('GateCacheFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** What a hash covered: the key, and how many input files it read. */
export interface GateFingerprint {
  readonly key: string
  readonly files: number
}

/** What a walk needs from one glob: its literal file, or the directory before its first magic character and its pattern. */
interface Walk {
  readonly literal: boolean
  readonly directory: string
  readonly pattern: RegExp
}

// The folders `.gitignore` keeps out of the tree: build output and scratch space are nobody's input, and a gate running
// beside this one creates and deletes them mid-walk (2026-12-07: the bundle-pty system gate removed
// `apps/cli/.tmp/bundle-pty-*/dist.next/chunks/*.mjs` between this walk's listing and its stat, and typecheck was refused).
const skipped = new Set(['node_modules', '.git', '.jj', 'dist', 'dist.next', 'dist.prev', '.turbo', '.tmp', '.runtime', '.alchemy', '.cache'])

const unreadable = (what: string, error: { readonly message: string }) =>
  new GateCacheFailure({
    message: `could not read the input ${what}: ${error.message}`,
    hint: 'A gate whose inputs cannot be read is never skipped: fix the file, then run the gate again.',
  })

/** A compiled glob: `**` crosses directories, `*` and `?` stay within one. */
const globPattern = (glob: string): RegExp => {
  let source = '^'
  for (let index = 0; index < glob.length; index++) {
    const char = glob.charAt(index)
    if (char === '*') {
      if (glob.charAt(index + 1) !== '*') {
        source += '[^/]*'
        continue
      }
      if (glob.charAt(index + 2) === '/') {
        source += '(?:[^/]+/)*'
        index += 2
        continue
      }
      source += '.*'
      index += 1
      continue
    }
    source += char === '?' ? '[^/]' : char.replace(/[.+^${}()|[\]\\]/gu, '\\$&')
  }
  return new RegExp(`${source}$`, 'u')
}

const walkOf = (glob: string): Walk => {
  const magic = glob.search(/[*?]/u)
  if (magic === -1) return { literal: true, directory: glob, pattern: globPattern(glob) }
  const prefix = glob.slice(0, magic)
  const slash = prefix.lastIndexOf('/')
  return { literal: false, directory: slash === -1 ? '' : prefix.slice(0, slash), pattern: globPattern(glob) }
}

/** Every file under one directory, as paths relative to the gate's root. A directory that is not there holds nothing. */
const walk = (options: {
  readonly root: string
  readonly directory: string
}): Effect.Effect<ReadonlyArray<string>, GateCacheFailure, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const list = (relative: string) =>
      fs.readDirectory(relative === '' ? options.root : path.join(options.root, relative)).pipe(
        Effect.catchTag('PlatformError', error => (error.reason._tag === 'NotFound' ? Effect.succeed<ReadonlyArray<string>>([]) : Effect.fail(error))),
        Effect.mapError(error => unreadable(relative === '' ? '.' : relative, error)),
      )
    const files = yield* Effect.forEach(
      yield* list(options.directory),
      name =>
        Effect.gen(function* () {
          if (skipped.has(name)) return []
          const relative = options.directory === '' ? name : `${options.directory}/${name}`
          const info = yield* fs.stat(path.join(options.root, relative)).pipe(Effect.mapError(error => unreadable(relative, error)))
          if (info.type === 'Directory') return yield* walk({ root: options.root, directory: relative })
          return [relative]
        }),
      { concurrency: 8 },
    )
    return files.flat()
  })

const slug = (gate: string) =>
  gate
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')

const Keyed = Schema.Struct({ version: Schema.Literal(1), gate: Schema.String, key: Schema.String })

const storedOption = <A>(schema: Schema.Codec<A, unknown>) =>
  Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ version: Schema.Literal(1), key: Schema.String, value: schema })))

/** Where a gate's cache entry lives: under the root's ignored `node_modules`, or `NOTRECODE_GATE_CACHE_DIR`. */
const directoryOf = Effect.gen(function* () {
  const path = yield* Path.Path
  const env = yield* (yield* Host).env
  const given = env['NOTRECODE_GATE_CACHE_DIR']
  return given === undefined || given === '' ? path.join('node_modules', '.cache', 'maocode-gates') : given
})

const entryPath = (scope: GateScope) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    return path.join(scope.root, yield* directoryOf, `${slug(scope.gate)}.json`)
  })

/** A cache entry's text, or `undefined` when there is no readable file at that path. */
const readText = (file: string): Effect.Effect<string | undefined, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    if (!(yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false)))) return undefined
    return yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => undefined))
  })

/** Write one entry, making its directory. A cache that cannot be written only costs a rerun, so it never fails the gate. */
const writeEntry = (file: string, body: string): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.dirname(file), { recursive: true }).pipe(Effect.ignore)
    yield* fs.writeFileString(file, body).pipe(Effect.ignore)
  })

/** The key of the last successful run, or `undefined` when there is no readable entry for this gate. */
const readKey = (file: string): Effect.Effect<string | undefined, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const text = yield* readText(file)
    if (text === undefined) return undefined
    const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(Keyed))(text)
    return Option.isSome(decoded) ? decoded.value.key : undefined
  })

/**
 * The fingerprint, or `undefined` when an input cannot be read: a cache that cannot take its key is a miss, so the gate
 * runs and answers, and nothing is stored. It never fails the gate it was only meant to skip.
 */
const keyOrMiss = (scope: GateScope): Effect.Effect<GateFingerprint | undefined, never, FileSystem.FileSystem | Path.Path> =>
  GateCache.fingerprint(scope).pipe(
    Effect.catchTag('GateCacheFailure', error => Effect.as(Console.error(`gate cache: ${scope.gate} runs uncached, ${error.message}`), undefined)),
  )

/** Reading and writing the gates' cache entries, and the hash that decides whether one may be reused. */
export class GateCache {
  /** The repository-relative files one gate's globs select, sorted: the input set its hash covers. */
  static readonly inputsOf = (options: {
    readonly root: string
    readonly globs: ReadonlyArray<string>
  }): Effect.Effect<ReadonlyArray<string>, GateCacheFailure, FileSystem.FileSystem | Path.Path> =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const selected = new Set<string>()
      for (const glob of options.globs) {
        const entry = walkOf(glob)
        if (entry.literal) {
          if (yield* fs.exists(path.join(options.root, glob)).pipe(Effect.orElseSucceed(() => false))) selected.add(glob)
          continue
        }
        for (const file of yield* walk({ root: options.root, directory: entry.directory })) {
          if (entry.pattern.test(file)) selected.add(file)
        }
      }
      return [...selected].sort()
    })

  /** The content hash of a gate's inputs: each selected file's path, then its bytes, in name order. */
  static readonly fingerprint = (options: {
    readonly root: string
    readonly globs: ReadonlyArray<string>
  }): Effect.Effect<GateFingerprint, GateCacheFailure, FileSystem.FileSystem | Path.Path> =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const digest = yield* Digest.Digest
      const encoder = new TextEncoder()
      const files = yield* GateCache.inputsOf(options)
      const chunks: Array<Uint8Array> = []
      let size = 0
      for (const file of files) {
        const bytes = yield* fs.readFile(path.join(options.root, file)).pipe(Effect.mapError(error => unreadable(file, error)))
        const header = encoder.encode(`${file}\u0000${bytes.byteLength}\u0000`)
        chunks.push(header, bytes)
        size += header.byteLength + bytes.byteLength
      }
      const joined = new Uint8Array(size)
      let offset = 0
      for (const chunk of chunks) {
        joined.set(chunk, offset)
        offset += chunk.byteLength
      }
      const key = yield* digest.digestHex(Digest.sha256, joined)
      return { key, files: files.length }
    }).pipe(Effect.provide(Digest.layerWebCrypto))

  /**
   * Run a gate unless its inputs are unchanged since its last successful run. The run happens only on a miss, so a hit
   * costs one walk and one hash. The entry records the key of the run that passed, and is never written after a failure:
   * a red gate reruns every time until it is green. A gate here is a `--check`, so it does not write its own inputs and
   * the key taken before it ran is the key of its result.
   */
  static readonly runCached = <E, R>(options: {
    readonly scope: GateScope
    readonly run: Effect.Effect<boolean, E, R>
  }): Effect.Effect<{ readonly cached: boolean }, E | GateCacheFailure, R | FileSystem.FileSystem | Path.Path> =>
    Effect.gen(function* () {
      const file = yield* entryPath(options.scope)
      const current = options.scope.noCache ? undefined : yield* keyOrMiss(options.scope)
      if (current !== undefined && (yield* readKey(file)) === current.key) return { cached: true }
      const passed = yield* options.run
      if (!passed) return { cached: false }
      const key = current === undefined ? (yield* keyOrMiss(options.scope))?.key : current.key
      if (key !== undefined) yield* writeEntry(file, `${JSON.stringify({ version: 1, gate: options.scope.gate, key })}\n`)
      return { cached: false }
    })

  /**
   * Read a value a gate computes from its inputs, without recomputing it when those inputs are unchanged: the shape for a
   * gate whose expensive step is one subprocess and whose cheap steps must still run (`map --check` reads the operation
   * registry through three CLI boots, then resolves its own evidence paths on every run). A miss computes, stores and
   * returns; a hit returns the stored value decoded by `schema`, and a stored value that no longer decodes is a miss.
   */
  static readonly value = <A, E, R>(options: {
    readonly scope: GateScope
    readonly schema: Schema.Codec<A, unknown>
    readonly compute: Effect.Effect<A, E, R>
  }): Effect.Effect<A, E | GateCacheFailure, R | FileSystem.FileSystem | Path.Path> =>
    Effect.gen(function* () {
      const file = yield* entryPath(options.scope)
      const current = yield* keyOrMiss(options.scope)
      if (current === undefined) return yield* options.compute
      if (!options.scope.noCache) {
        const text = yield* readText(file)
        const stored = text === undefined ? Option.none() : storedOption(options.schema)(text)
        if (Option.isSome(stored) && stored.value.key === current.key) return stored.value.value
      }
      const value = yield* options.compute
      // A value its own schema cannot encode can never be read back, so it is not cached: one line says why, and the
      // gate still answers. Caching is an optimisation here, the same way a cache that cannot be written is.
      const encoded = yield* Schema.encodeUnknownEffect(options.schema)(value).pipe(
        Effect.map(Option.some),
        Effect.catch(error =>
          Effect.as(
            Console.error(`gate cache: ${options.scope.gate} answered a value its schema cannot encode, so this run is not cached: ${error.message}`),
            Option.none<unknown>(),
          ),
        ),
      )
      if (Option.isNone(encoded)) return value
      yield* writeEntry(file, `${JSON.stringify({ version: 1, gate: options.scope.gate, key: current.key, value: encoded.value })}\n`)
      return value
    })
}
