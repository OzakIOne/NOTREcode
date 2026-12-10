import { Digest } from 'effect/crypto'
import { Effect, type FileSystem, Option, type Path } from 'effect'
import { CheckpointIoFailure } from './contracts.ts'

/** Directory names the file walk never enters. `.jj`/`.git` hold the VCS state; the rest is generated and large. */
export const defaultIgnores = ['.jj', '.git', 'node_modules']

export interface BlobLimits {
  /** Files recorded before the capture gives up and marks itself truncated. */
  readonly maxFiles: number
  /** A single file above this is skipped (and the capture is truncated). */
  readonly maxFileBytes: number
  /** Total bytes recorded before the capture is truncated. */
  readonly maxTotalBytes: number
  /** Directory names to skip, by exact name, at every depth. */
  readonly ignore: ReadonlyArray<string>
}

export const defaultLimits: BlobLimits = {
  maxFiles: 5_000,
  maxFileBytes: 2 * 1024 * 1024,
  maxTotalBytes: 64 * 1024 * 1024,
  ignore: defaultIgnores,
}

interface CapturedFile {
  /** `/`-separated, relative to the captured root. */
  readonly path: string
  readonly hash: string
  readonly size: number
  readonly bytes: Uint8Array
}

export interface CapturedTree {
  readonly files: ReadonlyArray<CapturedFile>
  readonly byteCount: number
  /** A limit was hit: some files are absent, so a restore must refuse rather than delete them. */
  readonly truncated: boolean
}

/** The one digest operation a snapshot needs; typed structurally so it accepts `effect/crypto`'s `Digest` service. */
interface DigestService {
  readonly digestHex: (algorithm: typeof Digest.sha256, data: Uint8Array) => Effect.Effect<string>
}

export interface BlobDeps {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly digest: DigestService
  readonly limits: BlobLimits
}

const ioFailure = (input: { readonly path: string; readonly message: string }) =>
  new CheckpointIoFailure({
    path: input.path,
    message: input.message,
    hint: 'Check that the path is readable and writable, then retry; a checkpoint never leaves the tree half-restored.',
  })

const overLimit = (path: string, message: string) =>
  new CheckpointIoFailure({
    path,
    message: `Automatic checkpoint skipped: ${message}`,
    hint: 'Use a version-controlled thread workspace, or raise the checkpoint snapshot limits.',
  })

const ioError = (path: string) => (cause: { readonly message: string }) => ioFailure({ path, message: cause.message })

/** Relative paths of the files under `root`, sorted, skipping the ignored directories and symbolic links. */
const walk = (deps: BlobDeps, root: string, relative: string): Effect.Effect<ReadonlyArray<string>, CheckpointIoFailure> =>
  Effect.gen(function* () {
    const absolute = relative === '' ? root : deps.path.join(root, relative)
    const entries = yield* deps.fs.readDirectoryEntries(absolute).pipe(Effect.mapError(ioError(absolute)))
    const children = yield* Effect.forEach(
      entries,
      entry => {
        const child = relative === '' ? entry.name : `${relative}/${entry.name}`
        if (entry.type === 'Directory') return deps.limits.ignore.includes(entry.name) ? Effect.succeed([]) : walk(deps, root, child)
        // Only regular files are snapshot; following a symlink could leave the tree or loop.
        return Effect.succeed(entry.type === 'File' ? [child] : [])
      },
      { concurrency: 1 },
    )
    return children.flat()
  })

const digestFile = (deps: BlobDeps, bytes: Uint8Array) => deps.digest.digestHex(Digest.sha256, bytes)

/** Reads and hashes one file. A read failure is a `CheckpointIoFailure`, never a silently missing entry. */
const readFile = (deps: BlobDeps, root: string, relative: string): Effect.Effect<CapturedFile, CheckpointIoFailure> =>
  Effect.gen(function* () {
    const absolute = deps.path.join(root, relative)
    const bytes = yield* deps.fs.readFile(absolute).pipe(Effect.mapError(ioError(absolute)))
    const hash = yield* digestFile(deps, bytes)
    return { path: relative, hash, size: bytes.length, bytes }
  })

/**
 * Content-addressed snapshot of every file under `root` (the fallback for a project without JJ). Files are read and
 * hashed; the caller stores the bytes by hash. An automatic checkpoint must fit before any file body is read: a partial
 * checkpoint cannot rewind files and is not worth making every turn wait. A manual capture can still keep a partial diff.
 */
export const captureTree = (deps: BlobDeps, root: string, options?: { readonly requireComplete: boolean }): Effect.Effect<CapturedTree, CheckpointIoFailure> =>
  Effect.gen(function* () {
    const paths = [...(yield* walk(deps, root, ''))].sort()
    const planned: Array<string> = []
    let bytesPlanned = 0
    let truncated = paths.length > deps.limits.maxFiles
    if (truncated && options?.requireComplete) return yield* overLimit(root, `the folder exceeds ${deps.limits.maxFiles} files`)
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- the budget is cumulative
    for (const relative of paths.slice(0, deps.limits.maxFiles)) {
      const absolute = deps.path.join(root, relative)
      const info = yield* deps.fs.stat(absolute).pipe(Effect.mapError(ioError(relative)))
      if (info.type !== 'File') continue
      const size = Number(info.size ?? 0)
      if (size > deps.limits.maxFileBytes) {
        if (options?.requireComplete) return yield* overLimit(absolute, `a file exceeds ${deps.limits.maxFileBytes} bytes`)
        truncated = true
        continue
      }
      if (bytesPlanned + size > deps.limits.maxTotalBytes) {
        if (options?.requireComplete) return yield* overLimit(root, `the folder exceeds ${deps.limits.maxTotalBytes} bytes`)
        truncated = true
        break
      }
      planned.push(relative)
      bytesPlanned += size
    }
    const files = yield* Effect.forEach(planned, relative => readFile(deps, root, relative))
    return { files, byteCount: files.reduce((total, file) => total + file.size, 0), truncated }
  })

/** Hash of a file, `null` when it does not exist. */
const hashOf = (deps: BlobDeps, absolute: string): Effect.Effect<string | null, CheckpointIoFailure> =>
  Effect.gen(function* () {
    const exists = yield* deps.fs.exists(absolute).pipe(Effect.mapError(ioError(absolute)))
    if (!exists) return null
    const bytes = yield* deps.fs.readFile(absolute).pipe(Effect.mapError(ioError(absolute)))
    return yield* digestFile(deps, bytes)
  })

export interface RestoreInput<E> {
  readonly root: string
  /** What the checkpoint recorded, by relative path. */
  readonly recorded: ReadonlyArray<{ readonly path: string; readonly hash: string }>
  /** Blob bytes by content hash; a missing blob is a corrupt store, which the caller reports. */
  readonly readBlob: (hash: string) => Effect.Effect<Option.Option<Uint8Array>, E>
}

export interface RestoredTree {
  readonly restored: number
  readonly removed: number
}

/**
 * Puts the recorded content back and removes every file that appeared after the checkpoint, so the tree equals the
 * checkpoint. Directories are left in place (an empty one is not a change), and only files are touched.
 */
export const restoreTree = <E>(deps: BlobDeps, input: RestoreInput<E>): Effect.Effect<RestoredTree, CheckpointIoFailure | E> =>
  Effect.gen(function* () {
    const recorded = new Map(input.recorded.map(file => [file.path, file.hash]))
    let restored = 0
    let removed = 0

    // Sequential on purpose: the tree is shared mutable state, and a failure leaves a retryable message behind.
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- one file at a time, same tree
    for (const [relative, hash] of recorded) {
      const absolute = deps.path.join(input.root, relative)
      const current = yield* hashOf(deps, absolute)
      if (current === hash) continue
      const blob = yield* input.readBlob(hash)
      if (Option.isNone(blob)) return yield* ioFailure({ path: relative, message: `the checkpoint blob ${hash} is missing from storage` })
      const parent = deps.path.dirname(absolute)
      yield* deps.fs.makeDirectory(parent, { recursive: true }).pipe(Effect.mapError(ioError(parent)))
      yield* deps.fs.writeFile(absolute, blob.value).pipe(Effect.mapError(ioError(absolute)))
      restored += 1
    }

    const present = yield* walk(deps, input.root, '')
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- one file at a time, same tree
    for (const relative of present) {
      if (recorded.has(relative)) continue
      const absolute = deps.path.join(input.root, relative)
      yield* deps.fs.remove(absolute).pipe(Effect.mapError(ioError(absolute)))
      removed += 1
    }
    return { restored, removed }
  })
