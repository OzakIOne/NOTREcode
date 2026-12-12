/* oxlint-disable antislop/no-export-bag -- one artifact module: the key, the manifest, the blob stores and the two halves of a transfer are what the CLI, the system test and the build flow itself share, and splitting them would thread the BlobStore type and the limits through every caller. */
import { Host } from '@maocode/host'
import { Clock, Effect, FileSystem, Option, Path, PlatformError, Schema, Stream } from 'effect'
import { Digest } from 'effect/crypto'
import { HttpClient, HttpClientRequest } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type CacheContext, taskKey } from './cache.ts'
import { digest, readTree, type Tree } from './inputs.ts'
import { type Entry, type Signer, type Store, Stores, type TrustedKeys } from './store.ts'

/**
 * The bundle lane: a built web UI or CLI is a directory of files, so it travels the REAPI way — every output is a blob in
 * a content-addressed store, keyed by the sha256 of its bytes, and one signed manifest names the files, their sizes and
 * their digests. The manifest is an ordinary `Entry` (`store.ts`), so a writer enrols the same Ed25519 key the task cache
 * already uses and a reader trusts the same `trusted-keys.json`; its `log` carries the manifest document, which the
 * signature covers. Manifests and blobs ride the existing `/v8/artifacts/:hash` wire, keyed `bundle-v1-<lane>-<key>` and
 * by digest respectively, so no deployment changes and no second cache service exists.
 *
 * A miss builds in a staging sibling of the destination and publishes only when it passed, its inputs did not move while
 * it ran and no unhashed input (a user Vite env file) could have changed it; a hit verifies the signature, the manifest
 * and every blob into a staging sibling and renames the complete directory into an absent destination, so a reader never
 * sees half a build. The epoch below is what invalidates every stored bundle when the builder itself changes.
 */

export type BundleLane = 'web' | 'cli'

/** What a lane builds: the fixed argv, the generated inputs a clean checkout may lack, and the stamp beside its output. */
export interface LaneSpec {
  readonly command: ReadonlyArray<string>
  readonly generated: ReadonlyArray<string>
  /** The file the builder writes beside its output naming the commit it built, if it writes one. */
  readonly stamp: string | undefined
}

export const lanes = {
  web: { command: ['node', 'apps/web/src/build.ts'], generated: [], stamp: undefined },
  cli: {
    command: ['node', 'apps/cli/build.ts', '--no-binaries'],
    generated: ['docs/site/src/generated/catalog-projection.json'],
    stamp: '.source-commit',
  },
} satisfies Record<BundleLane, LaneSpec>

/**
 * The artifact epoch. The tree, the toolchain and the argv decide a key, so a builder that changes what it writes with
 * none of those moving would otherwise serve the old bytes forever: bump this string in the same change.
 */
export const artifactEpoch = 'bundle-v1'

/** The bounds a manifest and a blob must stay inside: checked before parsing, before downloading, and while collecting. */
export const bundleLimits = {
  files: 4096,
  fileBytes: 128 * 1024 * 1024,
  totalBytes: 1024 * 1024 * 1024,
  manifestBytes: 8 * 1024 * 1024,
} as const

/** Environment that changes what a build writes: hashed into the key, and the only values a build subprocess inherits. */
const bundleEnv = ['NODE_ENV', 'TZ']

/** Vite reads these from its root when they exist; none is tracked, so a checkout carrying one cannot be published. */
const envFiles = ['.env', '.env.local', '.env.production', '.env.production.local', '.env.development', '.env.development.local']

/** The directories that may hold one: the checkout and the web app Vite roots at. */
const envRoots = ['', 'apps/web']

/** A bundle operation refused: the build could not run, or a manifest, a blob or a path did not describe the artifact. */
export class BundleFailed extends Schema.TaggedError<BundleFailed>()('BundleFailed', { message: Schema.String, hint: Schema.String }) {}

const refuse = (message: string, hint: string) => new BundleFailed({ message, hint })

const platform = (what: string, hint: string) => (error: PlatformError.PlatformError) => new BundleFailed({ message: `${what}: ${error.message}`, hint })

const sha256 = Effect.fn('cache bundle sha256')(function* (bytes: Uint8Array) {
  const service = yield* Digest.Digest
  return yield* service.digestHex(Digest.sha256, bytes)
})

/** The digest shape every blob key and every manifest line must have: a sha256 in lower-case hex, nothing else. */
const isDigest = (digest: string) => /^[0-9a-f]{64}$/u.test(digest)

/**
 * Read a response body up to `maxBytes`. The bound is applied while the bytes arrive: a server that streams an unbounded
 * body cannot fill this machine's memory before the reader decides it is not an artifact.
 */
const readBounded = Effect.fn('cache bundle read bounded')(function* (input: {
  readonly stream: Stream.Stream<Uint8Array, unknown>
  readonly maxBytes: number
  readonly what: string
}) {
  const chunks: Array<Uint8Array> = []
  let total = 0
  yield* Stream.runForEach(input.stream, chunk => {
    total += chunk.byteLength
    if (total > input.maxBytes)
      return Effect.fail(
        refuse(
          `${input.what} is larger than the ${input.maxBytes} B it may be`,
          'A bundle blob is a build output: raise the cap in tooling/cache/bundle-artifacts.ts only with a measured build that needs it.',
        ),
      )
    chunks.push(chunk)
    return Effect.void
  })
  const bytes = new Uint8Array(total)
  let at = 0
  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.byteLength
  }
  return bytes
})

/**
 * One content-addressed blob store. `get` answers `none` for a blob the store does not hold, fails only when the blob
 * breaks a bound, and swallows a transport failure (a cache outage is a miss, never a broken build); `put` says whether
 * the store took the bytes, so a publish can report a refused upload instead of storing a manifest that points at nothing.
 */
export interface BlobStore {
  readonly name: string
  readonly get: (
    digest: string,
    maxBytes: number,
  ) => Effect.Effect<Option.Option<Uint8Array>, BundleFailed, HttpClient.HttpClient | FileSystem.FileSystem | Path.Path>
  readonly put: (digest: string, bytes: Uint8Array) => Effect.Effect<boolean, never, HttpClient.HttpClient | FileSystem.FileSystem | Path.Path>
}

/** Blobs under `<dir>/blobs/<first two hex>/<digest>.bin`, written through a temporary name so a reader never sees half. */
export const localBlobs = (directory: string): BlobStore => {
  const fileOf = (path: Path.Path, key: string) => path.join(directory, 'blobs', key.slice(0, 2), `${key}.bin`)
  return {
    name: `local:${directory}`,
    get: (key, maxBytes) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const file = fileOf(path, key)
        if (!(yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false)))) return Option.none<Uint8Array>()
        const info = yield* fs.stat(file).pipe(Effect.orElseSucceed(() => undefined))
        if (info === undefined) return Option.none<Uint8Array>()
        if (Number(info.size) > maxBytes)
          return yield* refuse(
            `${file} is ${Number(info.size)} B, larger than the ${maxBytes} B the manifest allows`,
            'Delete the artifact store and run the build once: a blob that big is not this build output.',
          )
        return Option.some(yield* fs.readFile(file))
      }).pipe(Effect.mapError(platform(`cannot read ${key}`, 'Check the artifact store directory and its permissions.'))),
    put: (key, bytes) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const file = fileOf(path, key)
        yield* fs.makeDirectory(path.dirname(file), { recursive: true })
        const temporary = `${file}.${Math.random().toString(36).slice(2)}.tmp`
        yield* fs.writeFile(temporary, bytes)
        yield* fs.rename(temporary, file)
        return true
      }).pipe(Effect.orElseSucceed(() => false)),
  }
}

/** Turborepo's remote cache API, the same `/v8/artifacts/:hash` route the task cache and the R2 Worker speak. */
export const httpBlobs = (input: { readonly url: string; readonly token: string; readonly team: string }): BlobStore => {
  const urlOf = (key: string) => `${input.url.replace(/\/+$/u, '')}/v8/artifacts/${key}?slug=${encodeURIComponent(input.team)}`
  return {
    name: `http:${input.url}`,
    get: (key, maxBytes) =>
      Effect.gen(function* () {
        const client = yield* HttpClient.HttpClient
        const response = yield* client.execute(HttpClientRequest.get(urlOf(key)).pipe(HttpClientRequest.bearerToken(input.token)))
        if (response.status !== 200) return Option.none<Uint8Array>()
        return Option.some(yield* readBounded({ stream: response.stream, maxBytes, what: `the blob ${key}` }))
      }).pipe(
        Effect.timeout('120 seconds'),
        // A transport failure, a timeout or an empty answer is a miss; a bound the body broke is a refusal.
        Effect.catchIf(
          error => !(error instanceof BundleFailed),
          () => Effect.succeed(Option.none<Uint8Array>()),
        ),
      ),
    put: (key, bytes) =>
      Effect.gen(function* () {
        const client = yield* HttpClient.HttpClient
        const response = yield* client.execute(
          HttpClientRequest.put(urlOf(key)).pipe(
            HttpClientRequest.bearerToken(input.token),
            HttpClientRequest.bodyUint8Array(bytes, 'application/octet-stream'),
          ),
        )
        return response.status === 200 || response.status === 201 || response.status === 204
      }).pipe(
        Effect.timeout('120 seconds'),
        Effect.orElseSucceed(() => false),
      ),
  }
}

const BundleFile = Schema.Struct({
  /** The path inside the bundle, `/`-separated and relative: the manifest can never name a place outside it. */
  path: Schema.String,
  size: Schema.Number,
  /** sha256 of the file's bytes, which is also the blob's key. */
  digest: Schema.String,
})
type BundleFile = typeof BundleFile.Type

export const BundleManifest = Schema.Struct({
  version: Schema.Literal(1),
  epoch: Schema.String,
  lane: Schema.Literals(['web', 'cli']),
  key: Schema.String,
  /** The full commit the build read, so a manifest never describes another tree. */
  source: Schema.String,
  /** The stamp the builder wrote beside its output (the CLI's `.source-commit`), for a bug report. */
  stamp: Schema.optional(Schema.String),
  files: Schema.Array(BundleFile),
})
export type BundleManifest = typeof BundleManifest.Type

const decodeManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(BundleManifest))

/**
 * The manifest as the stored document: the `Entry` the task cache already signs, its `log` carrying the manifest. The
 * signed bytes are the entry without its signature, so the signature covers every path, size and digest.
 */
export const manifestEntry = (input: { readonly manifest: BundleManifest; readonly millis: number; readonly at: string }): Entry => ({
  version: 1,
  key: input.manifest.key,
  task: `bundle ${input.manifest.lane}`,
  ok: true,
  millis: input.millis,
  at: input.at,
  log: JSON.stringify(input.manifest),
})

interface BundleInputs {
  /** The artifact's key on the wire: `<epoch>-<lane>-<hex>`, so a key names its lane and its epoch. */
  readonly key: string
  /** The full commit the build reads, `git rev-parse HEAD`. */
  readonly source: string
  /** How many repository files the key covers. */
  readonly inputs: number
}

const sourceCommit = Effect.fn('cache bundle source')(function* (cwd: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const text = yield* spawner
    .string(ChildProcess.make('git', ['rev-parse', 'HEAD'], { cwd, stdin: 'ignore' }))
    .pipe(Effect.mapError(platform(`cannot read the commit of ${cwd}`, 'Run this in a git checkout: a bundle is keyed by the commit it was built from.')))
  const commit = text.trim()
  if (!/^[0-9a-f]{40,64}$/u.test(commit))
    return yield* refuse(
      `git rev-parse HEAD in ${cwd} answered "${commit}"`,
      'A bundle is keyed by its full commit; build from a clean reviewed checkout, not an export without Git metadata.',
    )
  return commit
})

/** A generated input a clean checkout may lack entirely: its bytes when it is there, its absence otherwise. */
const generatedInput = Effect.fn('cache bundle generated input')(function* (input: { readonly cwd: string; readonly file: string }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const bytes = yield* fs.readFile(path.join(input.cwd, input.file)).pipe(Effect.option)
  return Option.isNone(bytes) ? `${input.file} absent` : `${input.file} ${yield* sha256(bytes.value)}`
})

/**
 * The key of one lane's artifact for one tree: the task cache's own framing (`taskKey`: argv, toolchain, installed
 * dependency tree, environment and every tracked file) plus a distinct artifact epoch, the full source commit and the
 * bytes-or-absence of each generated input. Every top-level directory of a tracked file is a root, so the whole tracked
 * tree is an input and an edit anywhere in it moves the key.
 */
export const bundleKey = Effect.fn('cache bundle key')(function* (input: { readonly lane: BundleLane; readonly cwd: string; readonly tree: Tree }) {
  const host = yield* Host
  const lane = lanes[input.lane]
  const roots = [...new Set([...input.tree.keys()].flatMap(file => (file.includes('/') ? [file.split('/')[0] ?? ''] : [])))].filter(root => root !== '').sort()
  const context: CacheContext = {
    cwd: input.cwd,
    stores: [],
    trust: 'signed',
    trusted: { keys: [] },
    signer: undefined,
    environment: yield* host.env,
    read: false,
  }
  const base = yield* taskKey({ task: { name: `bundle ${input.lane}`, command: lane.command, roots, env: bundleEnv }, tree: input.tree, context })
  const source = yield* sourceCommit(input.cwd)
  const generated = yield* Effect.forEach(lane.generated, file => generatedInput({ cwd: input.cwd, file }), { concurrency: 'unbounded' })
  const hex = yield* digest([artifactEpoch, input.lane, base.key, source, ...generated])
  return { key: `${artifactEpoch}-${input.lane}-${hex}`, source, inputs: base.inputs } satisfies BundleInputs
})

/** Whether a path a manifest names stays inside the bundle: relative, `/`-separated, no empty, `.` or `..` segment. */
const isBundlePath = (file: string) =>
  file !== '' &&
  file.length <= 1024 &&
  !file.includes('\\') &&
  !file.includes('\u0000') &&
  !file.startsWith('/') &&
  !/^[A-Za-z]:/u.test(file) &&
  file.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..')

/**
 * Every ordinary file under a built directory, sorted: the manifest's file list. A link, socket or device is refused
 * here — an artifact holds regular files — and the count, per-file and total bytes are bounded while walking, so a build
 * that ran away is refused before its bytes are read.
 */
export const collectBundleFiles = Effect.fn('cache bundle collect')(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const files: Array<BundleFile> = []
  let total = 0
  const walk = (relative: string): Effect.Effect<void, BundleFailed> =>
    Effect.gen(function* () {
      const names = yield* fs
        .readDirectory(path.join(directory, relative))
        .pipe(Effect.mapError(platform(`cannot read ${relative === '' ? directory : relative}`, 'Check the directory the build wrote and its permissions.')))
      for (const name of names.sort()) {
        const next = relative === '' ? name : `${relative}/${name}`
        const full = path.join(directory, next)
        const info = yield* fs.lstat(full).pipe(Effect.mapError(platform(`cannot stat ${next}`, 'Check the directory the build wrote and its permissions.')))
        if (info.type === 'Directory') {
          yield* walk(next)
          continue
        }
        if (info.type !== 'File')
          return yield* refuse(
            `the build wrote ${next}, and a ${info.type} is not an ordinary file`,
            'A bundle artifact holds regular files only: a link, socket or device has no bytes a manifest can name, so name the real file or drop it from the build.',
          )
        if (files.length >= bundleLimits.files)
          return yield* refuse(
            `the build wrote more than the ${bundleLimits.files} files an artifact may hold`,
            'A tested checkout writes a few hundred bundles files; a build that writes thousands is not one an artifact should carry.',
          )
        const size = Number(info.size)
        if (size > bundleLimits.fileBytes)
          return yield* refuse(
            `${next} is ${size} B, larger than the ${bundleLimits.fileBytes} B one artifact file may be`,
            'A single build output that large is not a bundle file; publish it as its own artifact rather than raise this cap.',
          )
        total += size
        if (total > bundleLimits.totalBytes)
          return yield* refuse(
            `the build wrote more than the ${bundleLimits.totalBytes} B an artifact may total`,
            'Trim what the build emits, or publish the parts as separate artifacts rather than raise this cap.',
          )
        const bytes = yield* fs
          .readFile(full)
          .pipe(Effect.mapError(platform(`cannot read ${next}`, 'Check the directory the build wrote and its permissions.')))
        files.push({ path: next, size: bytes.byteLength, digest: yield* sha256(bytes) })
      }
    })
  yield* walk('')
  return files satisfies ReadonlyArray<BundleFile>
})

/**
 * Verify one manifest before anything is downloaded or written: who signed it, that it names this key, lane, epoch and
 * commit, and that its file list is a shape a directory can hold. Every bound is checked here, on the parsed document,
 * before a blob is fetched.
 */
const verifyManifest = Effect.fn('cache bundle manifest verify')(function* (input: {
  readonly key: string
  readonly lane: BundleLane
  readonly source: string
  readonly entry: Entry
  readonly trusted: TrustedKeys
}) {
  const signed = yield* Stores.verify({ entry: input.entry, trusted: input.trusted }).pipe(Effect.orElseSucceed(() => false))
  if (!signed)
    return yield* refuse(
      'no trusted key signed this artifact manifest',
      'A bundle is restored only from a manifest signed by a key in tooling/cache/trusted-keys.json; a key that was revoked stops counting at once.',
    )
  if (input.entry.key !== input.key)
    return yield* refuse(
      `the manifest is stored under ${input.key} and names ${input.entry.key}`,
      'The store holds a document for another key: delete it and rebuild.',
    )
  if (input.entry.log.length > bundleLimits.manifestBytes)
    return yield* refuse(
      `the manifest is ${input.entry.log.length} B, more than the ${bundleLimits.manifestBytes} B it may be`,
      'A manifest names paths, sizes and digests; one this large is not a bundle.',
    )
  const manifest = yield* decodeManifest(input.entry.log).pipe(
    Effect.mapError(() => refuse('the entry does not hold a bundle manifest', 'Delete the entry and rebuild the artifact.')),
  )
  if (manifest.key !== input.key)
    return yield* refuse(
      `the manifest names key ${manifest.key}, not ${input.key}`,
      'The signature covers the key: a manifest for another build cannot describe this one.',
    )
  if (manifest.lane !== input.lane)
    return yield* refuse(`the manifest names lane ${manifest.lane}, not ${input.lane}`, 'A web bundle and a CLI bundle are never interchangeable.')
  if (input.entry.task !== `bundle ${input.lane}`)
    return yield* refuse(
      `the entry's task is "${input.entry.task}", not "bundle ${input.lane}"`,
      'A manifest is the signed record of one lane: rebuild the artifact rather than edit the store.',
    )
  if (manifest.epoch !== artifactEpoch)
    return yield* refuse(
      `the manifest is from epoch ${manifest.epoch}, and this checkout writes ${artifactEpoch}`,
      'The builder changed what it writes: rebuild, or bump artifactEpoch in tooling/cache/bundle-artifacts.ts.',
    )
  if (manifest.source !== input.source)
    return yield* refuse(
      `the manifest was built from source ${manifest.source}, and this tree is ${input.source}`,
      'A bundle is restored only for the commit it was built from; rebuild on this tree.',
    )
  if (manifest.files.length === 0) return yield* refuse('the manifest names no files', 'An empty artifact restores nothing: delete it and rebuild.')
  if (manifest.files.length > bundleLimits.files)
    return yield* refuse(
      `the manifest names ${manifest.files.length} files, more than the ${bundleLimits.files} an artifact may hold`,
      'Delete the entry and rebuild: a manifest this long is not a bundle.',
    )
  const seen = new Set<string>()
  let total = 0
  for (const file of manifest.files) {
    if (!isBundlePath(file.path))
      return yield* refuse(
        `the manifest cannot name ${file.path}`,
        'A bundle artifact is a directory of regular files with relative paths; a path that is absolute or steps up with .. would write outside the restored directory.',
      )
    if (!isDigest(file.digest))
      return yield* refuse(`${file.path}'s digest is not a sha256 hex string`, 'A blob is keyed by the sha256 of its bytes; delete the entry and rebuild.')
    if (!Number.isSafeInteger(file.size) || file.size < 0)
      return yield* refuse(`${file.path} names ${file.size} bytes`, 'A manifest names whole byte counts; delete the entry and rebuild.')
    if (file.size > bundleLimits.fileBytes)
      return yield* refuse(
        `${file.path} is ${file.size} B, larger than the ${bundleLimits.fileBytes} B one artifact file may be`,
        'A single build output that large is not a bundle file; publish it as its own artifact rather than raise this cap.',
      )
    total += file.size
    if (total > bundleLimits.totalBytes)
      return yield* refuse(
        `the manifest totals more than the ${bundleLimits.totalBytes} B an artifact may hold`,
        'A bundle this large is not a build output of this checkout; delete the entry.',
      )
    if (seen.has(file.path))
      return yield* refuse(`${file.path} appears twice in the manifest`, 'A manifest names each file once: delete the entry and rebuild.')
    seen.add(file.path)
    const segments = file.path.split('/')
    for (let depth = 1; depth < segments.length; depth++) {
      const ancestor = segments.slice(0, depth).join('/')
      if (seen.has(ancestor))
        return yield* refuse(
          `${ancestor} is a file and a directory in the manifest`,
          'A path cannot be both a file and the parent of one; delete the entry and rebuild.',
        )
    }
  }
  return manifest
})

/** The first store holding this blob. A blob no store holds is a refusal: a manifest pointing at nothing is not a hit. */
const readBlob = Effect.fn('cache bundle blob read')(function* (input: {
  readonly blobs: ReadonlyArray<BlobStore>
  readonly digest: string
  readonly maxBytes: number
}) {
  for (const store of input.blobs) {
    const found = yield* store.get(input.digest, input.maxBytes)
    if (Option.isSome(found)) return found.value
  }
  return yield* refuse(
    `the blob ${input.digest} is missing from every store`,
    'The manifest names a blob no store holds; run the build once to publish it again.',
  )
})

/**
 * Restore one verified manifest into an absent destination: every blob is downloaded, checked against its size and
 * digest and written into a staging sibling, and only then the complete directory is renamed into place. A refusal
 * leaves the destination untouched and removes the sibling, so a reader never sees a partial restore.
 */
export const restoreBundle = Effect.fn('cache bundle restore')(function* (input: {
  readonly key: string
  readonly lane: BundleLane
  readonly source: string
  readonly entry: Entry
  readonly blobs: ReadonlyArray<BlobStore>
  readonly trusted: TrustedKeys
  readonly destination: string
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const manifest = yield* verifyManifest({ key: input.key, lane: input.lane, source: input.source, entry: input.entry, trusted: input.trusted })
  const parent = path.dirname(input.destination)
  yield* fs
    .makeDirectory(parent, { recursive: true })
    .pipe(Effect.mapError(platform(`cannot create ${parent}`, 'Check that the destination directory is writable.')))
  if (yield* fs.exists(input.destination).pipe(Effect.orElseSucceed(() => true)))
    return yield* refuse(
      `the destination ${input.destination} already exists`,
      'A bundle restores into a new directory; remove the old one or pass --out-dir with a fresh path.',
    )
  const staging = yield* fs
    .makeTempDirectory({ directory: parent, prefix: '.restore-' })
    .pipe(Effect.mapError(platform(`cannot create a staging directory inside ${parent}`, 'Check that the destination directory is writable.')))
  return yield* Effect.gen(function* () {
    let bytes = 0
    yield* Effect.forEach(
      manifest.files,
      file =>
        Effect.gen(function* () {
          const blob = yield* readBlob({ blobs: input.blobs, digest: file.digest, maxBytes: Math.min(file.size, bundleLimits.fileBytes) })
          if (blob.byteLength !== file.size)
            return yield* refuse(
              `the blob for ${file.path} restored ${blob.byteLength} bytes, and the manifest says ${file.size}`,
              'The stored blob is not the build output the manifest describes; run the build once to publish it again.',
            )
          if ((yield* sha256(blob)) !== file.digest)
            return yield* refuse(
              `the blob for ${file.path} does not hash to its digest`,
              'A blob whose bytes are not the digest it is stored under is not that build output; delete it and run the build again.',
            )
          const target = path.join(staging, file.path)
          yield* fs
            .makeDirectory(path.dirname(target), { recursive: true })
            .pipe(Effect.mapError(platform(`cannot create ${path.dirname(file.path)}`, 'Check that the destination directory is writable.')))
          yield* fs.writeFile(target, blob).pipe(Effect.mapError(platform(`cannot write ${file.path}`, 'Check that the destination directory is writable.')))
          bytes += blob.byteLength
        }),
      { concurrency: 8, discard: true },
    )
    yield* fs
      .rename(staging, input.destination)
      .pipe(
        Effect.mapError(
          platform(`cannot move the restored bundle to ${input.destination}`, 'Check that the destination directory is writable and on one filesystem.'),
        ),
      )
    return { files: manifest.files.length, bytes, stamp: manifest.stamp }
  }).pipe(Effect.ensuring(fs.remove(staging, { recursive: true, force: true }).pipe(Effect.ignore)))
})

/**
 * Publish a built directory: every blob by digest first, so a manifest never points at a blob that is not there yet, then
 * the signed manifest. The bytes are re-read and re-hashed, so the manifest describes what was uploaded rather than what
 * was collected earlier.
 */
export const publishBundle = Effect.fn('cache bundle publish')(function* (input: {
  readonly manifest: BundleManifest
  readonly directory: string
  readonly manifests: ReadonlyArray<Store>
  readonly blobs: ReadonlyArray<BlobStore>
  readonly signer: Signer
  readonly millis: number
  readonly at: string
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  let uploadBytes = 0
  for (const file of input.manifest.files) {
    const bytes = yield* fs
      .readFile(path.join(input.directory, file.path))
      .pipe(Effect.mapError(platform(`cannot read ${file.path}`, 'The build wrote it, then released it: rerun the build.')))
    if (bytes.byteLength !== file.size || (yield* sha256(bytes)) !== file.digest)
      return yield* refuse(
        `${file.path} changed after the build was collected`,
        'A build that rewrites its own output while it is uploaded cannot be cached; rerun the build.',
      )
    for (const store of input.blobs) {
      const taken = yield* store.put(file.digest, bytes)
      if (!taken)
        return yield* refuse(
          `${store.name} refused the blob for ${file.path}`,
          'Check the artifact store credential and its write access; the manifest was not stored, so nothing points at a missing blob.',
        )
    }
    uploadBytes += bytes.byteLength
  }
  const entry = manifestEntry({ manifest: input.manifest, millis: input.millis, at: input.at })
  const signed = yield* Stores.sign({ entry, signer: input.signer })
  yield* Effect.forEach(input.manifests, target => target.put(signed), { discard: true })
  return { uploadBytes, blobs: input.manifest.files.length }
})

/**
 * The build subprocess's environment: this machine's, minus what would make the build depend on a value no key hashes or
 * carry a credential into a child. Vite's `VITE_*` values and the cache's own token, signing key and options are never
 * inherited, and `NODE_OPTIONS` cannot inject a loader.
 */
const controlledEnvironment = (environment: Readonly<Record<string, string | undefined>>) => {
  const denied = (name: string) => name.startsWith('VITE_') || name.startsWith('NOTRECODE_CACHE_') || name === 'NODE_OPTIONS' || name === 'NODE_ENV'
  const kept: Record<string, string> = {}
  for (const [name, value] of Object.entries(environment)) {
    if (value !== undefined && !denied(name)) kept[name] = value
  }
  return kept
}

/** One lane's builder: the fixed argv plus `--out-dir`, run in the checkout with the controlled environment. */
export type RunBuild = (input: { readonly lane: BundleLane; readonly cwd: string; readonly outDir: string }) => Effect.Effect<void, BundleFailed>

const runProductionBuild: RunBuild = input =>
  Effect.scoped(
    Effect.gen(function* () {
      const host = yield* Host
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const lane = lanes[input.lane]
      const script = lane.command[1] ?? ''
      const args = [script.startsWith('/') ? script : `${input.cwd}/${script}`, ...lane.command.slice(2), '--out-dir', input.outDir]
      const command = `node ${lane.command.slice(1).join(' ')} --out-dir ${input.outDir}`
      const handle = yield* spawner
        .spawn(
          ChildProcess.make(host.execPath, args, {
            cwd: input.cwd,
            stdin: 'ignore',
            env: controlledEnvironment(yield* host.env),
            extendEnv: false,
          }),
        )
        .pipe(Effect.mapError(platform(`cannot start the ${input.lane} build`, `Run \`${command}\` in the checkout to see the failure.`)))
      const [code, stderr] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.stderr))], { concurrency: 2 })
      if (Number(code) !== 0) {
        const tail = stderr.trim().split('\n').slice(-12).join('\n')
        return yield* refuse(
          `the ${input.lane} build exited ${Number(code)}${tail === '' ? '' : `:\n${tail}`}`,
          `Run \`${command}\` in the checkout to see the build's own error.`,
        )
      }
    }),
  )

/** The paths Vite would read as user configuration: an untracked `.env*` in any of them is an input no key covers. */
const unhashedInputs = Effect.fn('cache bundle unhashed')(function* (cwd: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const found: Array<string> = []
  for (const root of envRoots) {
    for (const name of envFiles) {
      const relative = root === '' ? name : `${root}/${name}`
      const exists = yield* fs.exists(path.join(cwd, relative)).pipe(Effect.orElseSucceed(() => true))
      if (exists) found.push(relative)
    }
  }
  return found
})

/** The stamp a builder wrote beside its output, trimmed: the CLI's `.source-commit`, so a restored bundle names its source. */
const stampOf = Effect.fn('cache bundle stamp')(function* (input: { readonly directory: string; readonly lane: BundleLane }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = lanes[input.lane].stamp
  if (file === undefined) return undefined
  const text = yield* fs.readFileString(path.join(input.directory, file)).pipe(Effect.option)
  return Option.isNone(text) ? undefined : text.value.trim()
})

export interface BundleRequest {
  readonly lane: BundleLane
  /** The repository root: the tree it hashes and the directory the builder runs in. */
  readonly cwd: string
  /** The destination, which must not exist yet. */
  readonly outDir: string
  readonly manifests: ReadonlyArray<Store>
  readonly blobs: ReadonlyArray<BlobStore>
  readonly trusted: TrustedKeys
  /** This machine's key: without one nothing is signed and nothing is uploaded. */
  readonly signer: Signer | undefined
  readonly read: boolean
  /** The builder; a caller may inject one, which is how a test proves a warm hit never built. */
  readonly run?: RunBuild | undefined
}

interface BundleOutcome {
  readonly lane: BundleLane
  readonly key: string
  readonly hit: string | undefined
  readonly built: boolean
  readonly published: boolean
  readonly files: number
  readonly bytes: number
  readonly outDir: string
  readonly source: string
  readonly stamp: string | undefined
  readonly uploadBytes: number
  readonly downloadBytes: number
  readonly notes: ReadonlyArray<string>
}

/**
 * Restore this lane's artifact for this tree into `outDir`, or build it there: a hit verifies and renames, a miss builds
 * in a staging sibling and publishes only what it can prove — it passed, its inputs held still, and no unhashed input
 * could have changed it. A manifest that does not verify is not a hit: the build runs, and the note says why.
 */
export const buildBundle = Effect.fn('cache bundle build')(function* (input: BundleRequest) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const started = yield* Clock.currentTimeMillis
  if (yield* fs.exists(input.outDir).pipe(Effect.orElseSucceed(() => true)))
    return yield* refuse(
      `the destination ${input.outDir} already exists`,
      'A bundle restores into a new directory: pass --out-dir naming a path that does not exist yet.',
    )
  const before = yield* bundleKey({ lane: input.lane, cwd: input.cwd, tree: yield* readTree(input.cwd) })
  const notes: Array<string> = []
  if (input.read) {
    const found = yield* Stores.lookup({ stores: input.manifests, key: before.key, trust: 'signed', trusted: input.trusted })
    if (Option.isSome(found)) {
      const restored = yield* restoreBundle({
        key: before.key,
        lane: input.lane,
        source: before.source,
        entry: found.value.entry,
        blobs: input.blobs,
        trusted: input.trusted,
        destination: input.outDir,
      }).pipe(
        Effect.map(restored => ({ ok: true as const, restored })),
        Effect.catchTag('BundleFailed', error => Effect.succeed({ ok: false as const, error })),
      )
      if (restored.ok)
        return {
          lane: input.lane,
          key: before.key,
          hit: found.value.from,
          built: false,
          published: false,
          files: restored.restored.files,
          bytes: restored.restored.bytes,
          outDir: input.outDir,
          source: before.source,
          stamp: restored.restored.stamp,
          uploadBytes: 0,
          downloadBytes: restored.restored.bytes,
          notes,
        } satisfies BundleOutcome
      notes.push(`the manifest for this key was rejected (${restored.error.message}); built it instead`)
    }
  }
  const parent = path.dirname(input.outDir)
  yield* fs
    .makeDirectory(parent, { recursive: true })
    .pipe(Effect.mapError(platform(`cannot create ${parent}`, 'Check that the destination directory is writable.')))
  const staging = yield* fs
    .makeTempDirectory({ directory: parent, prefix: '.bundle-' })
    .pipe(Effect.mapError(platform(`cannot create a staging directory inside ${parent}`, 'Check that the destination directory is writable.')))
  return yield* Effect.gen(function* () {
    yield* (input.run ?? runProductionBuild)({ lane: input.lane, cwd: input.cwd, outDir: staging })
    const stamp = yield* stampOf({ directory: staging, lane: input.lane })
    const collected = yield* collectBundleFiles(staging).pipe(
      Effect.map(files => ({ ok: true as const, files })),
      Effect.catchTag('BundleFailed', error => Effect.succeed({ ok: false as const, error })),
    )
    if (!collected.ok) notes.push(`not published: ${collected.error.message}`)
    const after = yield* bundleKey({ lane: input.lane, cwd: input.cwd, tree: yield* readTree(input.cwd) })
    const stable = after.key === before.key
    if (!stable) notes.push('not published: its inputs changed while it ran')
    const unhashed = yield* unhashedInputs(input.cwd)
    if (unhashed.length > 0)
      notes.push(`not published: ${unhashed.join(', ')} would change the build and no key hashes ${unhashed.length === 1 ? 'it' : 'them'}`)
    if (input.signer === undefined) notes.push('not published: no signing key on this machine (run node tooling/cache/main.ts keygen)')
    const manifest: BundleManifest | undefined = collected.ok
      ? { version: 1, epoch: artifactEpoch, lane: input.lane, key: before.key, source: before.source, stamp, files: collected.files }
      : undefined
    const published =
      manifest !== undefined && stable && unhashed.length === 0 && input.signer !== undefined
        ? yield* publishBundle({
            manifest,
            directory: staging,
            manifests: input.manifests,
            blobs: input.blobs,
            signer: input.signer,
            millis: (yield* Clock.currentTimeMillis) - started,
            at: new Date().toISOString(),
          })
        : undefined
    yield* fs
      .rename(staging, input.outDir)
      .pipe(Effect.mapError(platform(`cannot move the build to ${input.outDir}`, 'Check that the destination directory is writable and on one filesystem.')))
    const bytes = manifest === undefined ? 0 : manifest.files.reduce((total, file) => total + file.size, 0)
    return {
      lane: input.lane,
      key: before.key,
      hit: undefined,
      built: true,
      published: published !== undefined,
      files: manifest?.files.length ?? 0,
      bytes,
      outDir: input.outDir,
      source: before.source,
      stamp,
      uploadBytes: published?.uploadBytes ?? 0,
      downloadBytes: 0,
      notes,
    } satisfies BundleOutcome
  }).pipe(Effect.ensuring(fs.remove(staging, { recursive: true, force: true }).pipe(Effect.ignore)))
})
