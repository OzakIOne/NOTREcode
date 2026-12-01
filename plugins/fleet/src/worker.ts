import { Host } from '@maocode/host'
import type { SleepInhibitorShape } from '@maocode/keep-awake'
import { WorkerHold } from '@maocode/keep-awake/worker-hold'
import { Duration, Effect, Exit, FileSystem, Fiber, Option, Path, Queue, Ref, Schedule, Schema, Scope, Stream } from 'effect'
import { Digest } from 'effect/crypto'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Socket } from 'effect/socket'
import type { CommandResult } from './contracts.ts'
import {
  type ChangedFile,
  type CoordinatorMessage,
  CoordinatorMessageJson,
  declaredWorkerKeyPattern,
  type FileEntry,
  fleetWireVersions,
  legacyFleetWireVersion,
  maxDeclaredWorkerKeys,
  noCommonWireVersionPrefix,
  speaksFleetWireVersion,
  type WorkerCapabilities,
  type WorkerMessage,
  WorkerMessageJson,
  workerDrainedCloseCode,
} from './protocol.ts'
import { HostReadings, type HostReading } from './host-reading.ts'
import { type CleanupReport, makeMoveCleanup } from './move-cleanup.ts'
import { commandOutputLimit, runProcess, runTestFile } from './run-process.ts'
import { deniedDirectory, deniedFile } from './snapshot.ts'
import { defaultWorkerCacheGcIntervalMs, defaultWorkerCacheLimits, pruneWorkerCache } from './worker-cache.ts'
import { WorkspaceRefusal } from './workspace-transport.ts'
import { makeWorkspaceWorker } from './workspace-worker.ts'

export class WorkerError extends Schema.TaggedError<WorkerError>()('WorkerError', {
  message: Schema.String,
  hint: Schema.String.pipe(
    Schema.withConstructorDefault(
      Effect.succeed('Read the worker log for the failing step, fix its environment (checkout, toolchain, coordinator URL), then restart the worker.'),
    ),
  ),
}) {}

/**
 * The coordinator is not answering: the connection ended before it greeted this worker, or the URL it was told carries
 * nothing. The session is gone, not this machine's environment, so `mao worker join` reconnects on it.
 */
export class CoordinatorUnreachable extends Schema.TaggedError<CoordinatorUnreachable>()('CoordinatorUnreachable', {
  message: Schema.String,
  hint: Schema.String.pipe(
    Schema.withConstructorDefault(Effect.succeed('Start the coordinator again (mao serve), then run mao worker join with the URL it prints.')),
  ),
}) {}

/**
 * The coordinator refused the token this worker presented: an enrollment token is spent by its first join, so coming
 * back takes the fresh one `mao fleet enroll --worker-id <id>` issues.
 */
export class EnrollmentDenied extends Schema.TaggedError<EnrollmentDenied>()('EnrollmentDenied', {
  reason: Schema.String,
  hint: Schema.String,
}) {
  /** The coordinator's reason, read as the sentence a log line or a caller prints. */
  override get message(): string {
    return `enrollment denied: ${this.reason}`
  }
}

/**
 * How a session ended: `drained` when the coordinator closed it on `workerDrainedCloseCode` — it took this machine out of
 * the fleet on purpose — and `disconnected` for every other end (a lost socket, a restarted coordinator, a lease that
 * expired, a drain that gave up on work in flight), which the daemon rejoins from.
 */
export type WorkerSessionEnd = 'drained' | 'disconnected'

export interface WorkerOptions {
  readonly url: string
  readonly token: string
  readonly workerId: string
  /** Blob cache and per-snapshot run directories live here; never shared with the coordinator. */
  readonly homeDirectory: string
  readonly slots?: number | undefined
  /** Tools this worker advertises; the planner only assigns shards to a worker advertising the required tool. */
  readonly tools?: ReadonlyArray<string> | undefined
  /** Tags `fleet.run { labels }` matches (`gpu`, `region=eu`); a provisioned machine carries its spec's labels. */
  readonly labels?: ReadonlyArray<string> | undefined
  /**
   * Logical keys of the warm checkouts this machine already holds (`maocode`, `infra`): an owner-supplied name, not a path,
   * a URL or a remote this worker would discover or read. Advertised in the `Hello`, distinct and sorted.
   */
  readonly repositories?: ReadonlyArray<string> | undefined
  /** Accelerator kinds its operator asserts here (`nvidia-h100`, `mps`); an assertion, not a device passed through. */
  readonly accelerators?: ReadonlyArray<string> | undefined
  /** Node executable for test files; defaults to this process's. */
  readonly execPath?: string | undefined
  /** Runs once the coordinator accepted the worker: a caller's ready signal (`mao worker join` prints it). */
  readonly onJoined?: Effect.Effect<void> | undefined
  /**
   * Receives the `Welcome` that opened this session, before any frame is served: `mao worker join` keeps the rejoin
   * token in it, so a connection that ends can be opened again without a person issuing a new enrollment token.
   */
  readonly onWelcome?: ((welcome: Extract<CoordinatorMessage, { _tag: 'Welcome' }>) => Effect.Effect<void>) | undefined
  /** Observes each frame the coordinator sends, for progress lines and tests; never changes the work. */
  readonly onMessage?: ((message: CoordinatorMessage) => Effect.Effect<void>) | undefined
  /** Sees the cleanup pass that greets this epoch: what an earlier daemon left, and what could not be reaped. */
  readonly onReconcile?: ((report: CleanupReport) => Effect.Effect<void>) | undefined
  /**
   * Bounds the blob cache and snapshot directories, applied at start and again on every gc tick (defaults: 2 GiB, 20
   * snapshots). `gcIntervalMs` is how often that tick runs while this session is up; `0` prunes at start only.
   */
  readonly cache?: { readonly maxBytes?: number | undefined; readonly maxRuns?: number | undefined; readonly gcIntervalMs?: number | undefined } | undefined
  /** Keep each run's materialized snapshot after it ends, for debugging. Default false: the run directory is deleted. */
  readonly keepRunDirectories?: boolean | undefined
  /**
   * Keep this machine awake while a shard, a command or a remote turn runs here. Default true: work does not die with a
   * laptop's lid. `false` is `mao worker join --no-keep-awake`.
   */
  readonly keepAwake?: boolean | undefined
  /** The sleep inhibitor this daemon holds through. Default: this machine's own tool. */
  readonly inhibitor?: SleepInhibitorShape | undefined
  /**
   * What this worker reports about its machine (free disk and memory). Default: `HostReadings.live(homeDirectory)`, read
   * at the join and every `probeEveryMs`. A test hands in a fixed reading, so placement is decided, never measured.
   */
  readonly probe?: Effect.Effect<Option.Option<HostReading>> | undefined
  /** How often the reading is sampled again. Default 30 s: a `df` per second would cost more than the floor is worth. */
  readonly probeEveryMs?: number | undefined
}

const encodeOutbound = Schema.encodeSync(WorkerMessageJson)
const decodeInbound = Schema.decodeUnknownExit(CoordinatorMessageJson)

const toWorkerError = (error: { readonly message: string }) => new WorkerError({ message: error.message })

/** The close code a socket error carries; a read, write, open or upgrade failure carries none. */
const closeCodeOf = (error: Socket.SocketError) => (error.reason._tag === 'SocketCloseError' ? error.reason.code : undefined)

/** `WorkerCapabilities` with its optional keys writable, so a declaration is added only when the operator made one. */
type DeclaredCapabilities = { -readonly [Key in keyof WorkerCapabilities]: WorkerCapabilities[Key] }

/**
 * One array this worker declares about itself, as its `Hello` carries it: duplicates dropped and sorted, so two machines
 * declaring one set read alike, and absent when nobody declared anything. A key the wire pattern refuses, or one past the
 * bound, fails the join by name before this worker dials: a flag that quietly sent less than the operator asked for would
 * place work on the wrong machine with nothing to show why.
 */
const declaredKeys = (
  flag: '--repositories' | '--accelerators',
  keys: ReadonlyArray<string> | undefined,
): Effect.Effect<ReadonlyArray<string> | undefined, WorkerError> =>
  Effect.gen(function* () {
    if (keys === undefined || keys.length === 0) return undefined
    const distinct = [...new Set(keys)].sort((left, right) => left.localeCompare(right))
    const malformed = distinct.filter(key => !declaredWorkerKeyPattern.test(key))
    if (malformed.length > 0)
      return yield* new WorkerError({
        message: `${flag} names keys this worker cannot declare: ${malformed.join(', ')}`,
        hint: `Fix ${flag}: a declared key is a lower-case name its owner chose (letters, digits, ".", "_" or "-", at most 64 characters) — a warm checkout this machine already holds, or an accelerator kind an operator asserts. It is never a path, a URL, a git remote or a credential.`,
      })
    if (distinct.length > maxDeclaredWorkerKeys)
      return yield* new WorkerError({
        message: `${flag} declares ${distinct.length} keys; at most ${maxDeclaredWorkerKeys} are advertised`,
        hint: `Pass only the ${maxDeclaredWorkerKeys} keys that matter for placement, comma-separated, and run mao worker join again.`,
      })
    return distinct
  })

/**
 * One worker session: dials out to the coordinator, enrolls, then serves snapshot syncs, shard runs and commands until the
 * socket closes, and answers how it ended — `drained`, which a caller must not rejoin from, or `disconnected`.
 */
export const runWorker = Effect.fn('fleet worker serve')(function* (options: WorkerOptions) {
  // Declared before anything is dialed: a key this worker cannot advertise is a flag error, not a silent omission.
  const repositories = yield* declaredKeys('--repositories', options.repositories)
  const accelerators = yield* declaredKeys('--accelerators', options.accelerators)
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const digest = yield* Digest.Digest
  const host = yield* Host
  const blobDirectory = path.join(options.homeDirectory, 'blobs')
  const runDirectory = path.join(options.homeDirectory, 'runs')
  /** Manifest entries and `cwd` are caller-controlled: resolve them and refuse anything that lands outside the root. */
  const resolveInside = (root: string, relative: string) => {
    const joined = path.join(root, relative)
    const back = path.relative(root, joined)
    return back === '' || (!back.startsWith('..') && !path.isAbsolute(back)) ? joined : undefined
  }
  yield* fs.makeDirectory(blobDirectory, { recursive: true }).pipe(Effect.mapError(toWorkerError))
  /**
   * This daemon's epoch and the ledger the last one left: a worker that died mid-turn left snapshot roots, a move spool
   * and the processes it started behind, and the new epoch reaps them before it serves a frame.
   */
  const cleanup = yield* makeMoveCleanup({ fs, path, homeDirectory: options.homeDirectory, worker: options.workerId }).pipe(Effect.mapError(toWorkerError))
  /** One keep-awake reference for this daemon: the machine stays awake while a shard, a command or a turn runs here. */
  const keepAwake = yield* WorkerHold.make({
    enabled: options.keepAwake ?? true,
    ...(options.inhibitor === undefined ? {} : { inhibitor: options.inhibitor }),
  })
  const cacheLimits = {
    maxBytes: options.cache?.maxBytes ?? defaultWorkerCacheLimits.maxBytes,
    maxRuns: options.cache?.maxRuns ?? defaultWorkerCacheLimits.maxRuns,
  }
  yield* pruneWorkerCache({ blobDirectory, runDirectory, limits: cacheLimits }).pipe(Effect.mapError(toWorkerError))
  const cached = new Set(yield* fs.readDirectory(blobDirectory).pipe(Effect.mapError(toWorkerError)))
  const manifests = new Map<string, ReadonlyArray<FileEntry>>()
  /** Snapshots between `Prepare` and the final `Blobs`: a cache pass must not delete a blob one of them is about to need. */
  const syncing = new Set<string>()
  /** Snapshots whose run directory is materialized but no run has started in it yet: only this record keeps it on disk. */
  const materialized = new Set<string>()

  const socket = yield* Socket.makeWebSocket(options.url)
  const pull = yield* Socket.readerString(socket).pipe(
    Effect.mapError(error => new CoordinatorUnreachable({ message: `cannot reach coordinator at ${options.url}: ${error.message}` })),
  )
  const writer = yield* socket.writer
  // audit-justified unbounded-queue: the coordinator waits for each reply (Ready, ShardDone, CommandDone), so few frames are in flight; the socket reader must not drop one
  const inbox = yield* Queue.unbounded<CoordinatorMessage>()
  /** Reads coordinator frames into `inbox` until the socket ends; a close fails this with the `SocketError` that carries it. */
  const pump = pull.pipe(
    Effect.flatMap(frames =>
      Effect.sync(() => {
        for (const frame of frames) {
          const decoded = decodeInbound(frame)
          if (Exit.isSuccess(decoded)) Queue.offerUnsafe(inbox, decoded.value)
        }
      }),
    ),
    Effect.forever,
  )
  /** Before `Welcome` every end is the same thing: nothing greeted this worker, so `joinWorker` may dial again. */
  const receive = pump.pipe(Effect.ignore)
  const send = (message: WorkerMessage) => writer.write(encodeOutbound(message)).pipe(Effect.mapError(toWorkerError))

  /**
   * The latest reading of this machine: sampled before the join, so the coordinator can refuse work from the first
   * frame, then every `probeEveryMs` and carried on each heartbeat. A probe that answers nothing leaves `None`, which
   * the coordinator admits: refusing a machine it cannot measure would take the fleet down with the measurement.
   */
  const reading = yield* Ref.make(Option.none<HostReading>())
  const sample = (options.probe ?? HostReadings.live(options.homeDirectory)).pipe(
    Effect.flatMap(next => Ref.set(reading, next)),
    Effect.withSpan('fleet worker host reading'),
  )
  yield* sample
  const reported = Effect.map(Ref.get(reading), Option.getOrUndefined)
  const joined = yield* reported
  /** What this worker advertises: its machine, and only the declarations it was told (`declaredKeys` refused the rest). */
  const capabilities: DeclaredCapabilities = {
    cpus: navigator.hardwareConcurrency,
    slots: options.slots ?? 1,
    tools: [...(options.tools ?? ['node'])],
    platform: host.platform,
    arch: host.arch,
    streams: true,
  }
  // A declaration nobody made stays absent: an empty list would read as one made and found empty.
  if (options.labels !== undefined && options.labels.length > 0) capabilities.labels = [...options.labels]
  if (repositories !== undefined) capabilities.repositories = [...repositories]
  if (accelerators !== undefined) capabilities.accelerators = [...accelerators]
  yield* send({
    _tag: 'Hello',
    token: options.token,
    workerId: options.workerId,
    capabilities,
    cachedBlobs: [...cached],
    wireVersions: [...fleetWireVersions],
    ...(joined === undefined ? undefined : { reading: joined }),
  })
  const welcome = yield* Effect.raceFirst(
    Queue.take(inbox),
    Effect.andThen(receive, Effect.fail(new CoordinatorUnreachable({ message: `coordinator at ${options.url} closed the connection before Welcome` }))),
  )
  if (welcome._tag === 'Denied')
    return yield* new EnrollmentDenied({
      reason: welcome.reason,
      /*
       * Two refusals, two next steps. No common wire version is fixed by upgrading one side, and the coordinator settles the
       * version before it spends the token, so the same enrollment still works: sending the operator after a fresh token
       * would have them re-enroll a machine whose only problem is an older build. Every other denial — an unknown, expired
       * or already spent token, an id a live worker holds — needs the fresh one `fleet.enroll` issues.
       */
      hint: welcome.reason.startsWith(noCommonWireVersionPrefix)
        ? `Upgrade maocode on this machine (mao upgrade), or on the coordinator, so both speak a common fleet protocol version, then run mao worker join ${options.url} again with the same token: a version refusal does not spend an enrollment.`
        : `Ask the coordinator for a fresh token (mao fleet enroll --worker-id ${options.workerId}), then run mao worker join ${options.url} --token <token> --id ${options.workerId}.`,
    })
  if (welcome._tag !== 'Welcome') return yield* new WorkerError({ message: `expected Welcome, got ${welcome._tag}` })
  /*
   * The coordinator names the wire version this session speaks; a coordinator from before the handshake names none, and
   * speaks version 1. A version this worker cannot read is a refusal before `onJoined`: a caller waiting for the ready
   * signal never hears of a session that would then misread every frame.
   */
  const wireVersion = welcome.wireVersion ?? legacyFleetWireVersion
  if (!speaksFleetWireVersion(wireVersion))
    return yield* new WorkerError({
      message: `the coordinator chose fleet protocol version ${wireVersion}, which this worker does not speak (it speaks ${fleetWireVersions.join(', ')})`,
      hint: 'Upgrade maocode on this machine (mao upgrade), or on the coordinator, so both speak a common version, then run mao worker join again.',
    })
  if (options.onWelcome !== undefined) yield* options.onWelcome(welcome)
  if (options.onJoined !== undefined) yield* options.onJoined
  /**
   * The reap runs once enrollment answered and before the first frame is served: what the last epoch left on this
   * machine is gone before this one executes anything. The pass is bounded (50 records) and holds the machine awake for
   * its length, because stopping processes and deleting roots is real work. A pass that could not finish says so and
   * leaves the record; it never reports a machine clean that a person still has to look at.
   */
  const report = yield* WorkerHold.hold(keepAwake, WorkerHold.reapWork(options.workerId))(cleanup.reconcile()).pipe(Effect.mapError(toWorkerError))
  if (options.onReconcile !== undefined) yield* options.onReconcile(report)
  yield* Effect.forkScoped(
    Effect.flatMap(reported, current => send({ _tag: 'Heartbeat', ...(current === undefined ? undefined : { reading: current }) })).pipe(
      Effect.ignore,
      Effect.repeat(Schedule.spaced(welcome.heartbeatMs)),
    ),
  )
  // The reading is re-sampled on its own slower clock: a `df` on every heartbeat is a probe per second for one number.
  yield* Effect.forkScoped(sample.pipe(Effect.ignore, Effect.repeat(Schedule.spaced(options.probeEveryMs ?? 30_000))))

  const materialize = Effect.fn('worker materialize')(function* (snapshotId: string, manifest: ReadonlyArray<FileEntry>) {
    const root = path.join(runDirectory, snapshotId)
    // An empty workspace is a valid snapshot: its run directory still has to exist, or a command in it fails to start.
    yield* fs.makeDirectory(root, { recursive: true }).pipe(Effect.mapError(toWorkerError))
    // Recorded under this epoch so a daemon that dies with the run still in flight is reaped by the next one; a run
    // directory the caller asked to keep is not recorded, because keeping it is the point.
    if (options.keepRunDirectories !== true)
      yield* cleanup
        .acquire({ kind: 'root', key: `runs/${snapshotId}`, title: `the run directory of snapshot ${snapshotId}`, path: root })
        .pipe(Effect.mapError(toWorkerError))
    // No run started in it yet, so a cache pass would see an unheld directory and delete it under the coming run.
    materialized.add(snapshotId)
    yield* Effect.forEach(
      manifest,
      entry => {
        const target = resolveInside(root, entry.path)
        if (target === undefined) return Effect.fail(new WorkerError({ message: `manifest path ${entry.path} escapes the run directory` }))
        return fs.makeDirectory(path.dirname(target), { recursive: true }).pipe(
          // Copied, not linked: a program that writes a file in place would otherwise rewrite the content-addressed blob
          // it was materialized from, and every later run of that hash would start from a workspace that was edited here.
          Effect.andThen(fs.copyFile(path.join(blobDirectory, entry.hash), target)),
          Effect.catchIf(
            error => error.reason._tag === 'AlreadyExists',
            () => Effect.void,
          ),
          Effect.mapError(toWorkerError),
        )
      },
      { concurrency: 16, discard: true },
    )
  })

  const commandDirectory = (snapshotId: string, cwd: string) => resolveInside(path.join(runDirectory, snapshotId), cwd)

  /** Caps on the patch a run sends back: past them the list is cut and says so, so an apply is never silently partial. */
  const changedLimits = { files: 200, bytes: 2 * 1024 * 1024 }

  /** Every file in a materialized snapshot, `/`-separated, skipping the names a snapshot never carries either. */
  const listRunFiles = Effect.fn('worker list-run-files')(function* (directory: string) {
    const walk = (relative: string): Effect.Effect<ReadonlyArray<string>, WorkerError> =>
      fs.readDirectoryEntries(relative === '' ? directory : path.join(directory, relative)).pipe(
        Effect.mapError(toWorkerError),
        Effect.flatMap(entries =>
          Effect.forEach(
            entries,
            entry => {
              const child = relative === '' ? entry.name : `${relative}/${entry.name}`
              if (entry.type === 'Directory') return deniedDirectory(entry.name) ? Effect.succeed<ReadonlyArray<string>>([]) : walk(child)
              return Effect.succeed(entry.type === 'File' && !deniedFile(entry.name) ? [child] : [])
            },
            { concurrency: 16 },
          ),
        ),
        Effect.map(nested => nested.flat()),
      )
    return yield* walk('')
  })

  /**
   * What the program changed in its snapshot, compared with the manifest it was materialized from: new content for a
   * path that is new or whose hash moved, `null` for a path it deleted. Unchanged files are not read into the frame.
   */
  const reportChanges = Effect.fn('worker report-changes')(function* (snapshotId: string, requestId: string, directory: string) {
    const manifest = manifests.get(snapshotId)
    if (manifest === undefined) return
    const known = new Map(manifest.map(entry => [entry.path, entry.hash]))
    const paths = yield* listRunFiles(directory)
    const present = new Set(paths)
    const current = yield* Effect.forEach(
      paths,
      relative =>
        Effect.flatMap(fs.readFile(path.join(directory, relative)).pipe(Effect.mapError(toWorkerError)), content =>
          Effect.map(digest.digestHex(Digest.sha256, content), hash => ({ path: relative, hash, content })),
        ),
      { concurrency: 16 },
    )
    const files: Array<ChangedFile> = current.filter(file => known.get(file.path) !== file.hash).map(file => ({ path: file.path, content: file.content }))
    // A path the run no longer has was deleted by the program: the caller's copy goes too, unless this side changed it.
    for (const [relative] of known) if (!present.has(relative)) files.push({ path: relative, content: null })
    if (files.length === 0) return
    files.sort((left, right) => left.path.localeCompare(right.path))
    let bytes = 0
    let counted = 0
    for (const file of files) {
      if (counted >= changedLimits.files) break
      bytes += file.content?.byteLength ?? 0
      if (bytes > changedLimits.bytes && counted > 0) break
      counted += 1
    }
    const sent = files.slice(0, counted)
    yield* send({ _tag: 'Changed', requestId, files: sent, truncated: sent.length < files.length })
    yield* Effect.annotateCurrentSpan({ files: sent.length, bytes })
  })

  /**
   * A run's materialized snapshot is a copy of the coordinator's workspace: it must not stay once the run ends. Commands
   * and streams that share a snapshot directory are counted, so the last one deletes it; a `tests.run` releases the
   * snapshot through a `Release` frame, deleted once its last shard ends.
   */
  const activeRuns = new Map<string, number>()
  const cleanupPending = new Set<string>()
  const removeRunDirectory = (snapshotId: string): Effect.Effect<void, WorkerError> =>
    Effect.gen(function* () {
      const directory = resolveInside(runDirectory, snapshotId)
      if (directory === undefined)
        return yield* new WorkerError({
          message: `snapshot id ${snapshotId} escapes the worker's run directory`,
          hint: 'Re-sync the snapshot and retry; a snapshot id is the content hash of its manifest.',
        })
      yield* fs.remove(directory, { recursive: true, force: true }).pipe(
        Effect.mapError(
          error =>
            new WorkerError({
              message: `the run directory for ${snapshotId} could not be deleted: ${error.message}`,
              hint: 'Check that the worker home is writable, or start the worker with --keep-run-directories to keep it on purpose.',
            }),
        ),
      )
      // The record goes with the directory it proved: a reap has nothing left to look for, and the ledger stays bounded.
      yield* cleanup.release(`root:runs/${snapshotId}`).pipe(Effect.mapError(toWorkerError))
      materialized.delete(snapshotId)
    })
  /** Deletes an idle snapshot now, or after the last running shard ends (the coordinator released it mid-shard). */
  const requestCleanup = (snapshotId: string): Effect.Effect<void, WorkerError> =>
    Effect.gen(function* () {
      if (options.keepRunDirectories === true) return
      if ((activeRuns.get(snapshotId) ?? 0) > 0) {
        cleanupPending.add(snapshotId)
        return
      }
      yield* removeRunDirectory(snapshotId)
    })
  const beginRun = (snapshotId: string) =>
    Effect.sync(() => {
      activeRuns.set(snapshotId, (activeRuns.get(snapshotId) ?? 0) + 1)
      // A run holds the directory from here on: `activeRuns` is what a cache pass reads, not the materialized record.
      materialized.delete(snapshotId)
    })
  const endRun = (snapshotId: string, remove: boolean): Effect.Effect<void, WorkerError> =>
    Effect.gen(function* () {
      const remaining = (activeRuns.get(snapshotId) ?? 1) - 1
      const pending = cleanupPending.has(snapshotId)
      if (remaining > 0) {
        activeRuns.set(snapshotId, remaining)
        if (remove && options.keepRunDirectories !== true) cleanupPending.add(snapshotId)
        return
      }
      activeRuns.delete(snapshotId)
      cleanupPending.delete(snapshotId)
      if (options.keepRunDirectories === true || (!remove && !pending)) return
      yield* removeRunDirectory(snapshotId)
    })

  /** How many run directories one cache report lists: enough to see what a worker holds, never a whole disk. */
  const cacheReportRuns = 200

  /**
   * One cache pass during the session. The start-time prune ran once, so a daemon that lives for days would grow past its
   * bounds until it restarted. A pass is skipped while a sync is in flight — a blob must not vanish between the `Need`
   * that named it and the `Blobs` that carries it — never removes a run directory a run holds or is about to use, and
   * tells the coordinator what it dropped, so that side's estimate follows this worker's own cache.
   */
  const cachePass = Effect.fn('fleet worker cache gc')(function* () {
    if (syncing.size > 0) return
    const pass = yield* pruneWorkerCache({
      blobDirectory,
      runDirectory,
      limits: cacheLimits,
      keep: new Set([...activeRuns.keys(), ...materialized]),
    }).pipe(Effect.mapError(toWorkerError))
    // The worker's cache is the truth: a hash it removed is not cached here, so a later `Need` asks for it again.
    for (const hash of pass.removedBlobs) cached.delete(hash)
    yield* send({
      _tag: 'CacheReport',
      removedBlobs: [...pass.removedBlobs],
      runs: pass.runs.slice(0, cacheReportRuns).map(run => ({ ...run, active: activeRuns.has(run.snapshotId) })),
    })
    yield* Effect.annotateCurrentSpan({ removedBlobs: pass.removedBlobs.length, runs: pass.runs.length })
  })

  const gcIntervalMs = options.cache?.gcIntervalMs ?? defaultWorkerCacheGcIntervalMs
  // A pass that fails leaves the cache as it was and the session serving frames: the next tick tries again.
  if (gcIntervalMs > 0) yield* Effect.forkScoped(cachePass().pipe(Effect.ignore, Effect.repeat(Schedule.spaced(gcIntervalMs))))
  /**
   * One `RunStream` program: streams its output, then answers its exit, or sends `Failed` and answers nothing. An opt-in
   * `setup` program runs once in the same snapshot first, with the same environment and timeout: a snapshot carries no
   * `node_modules`, so a turn that needs its dependencies installs them here.
   */
  const streamProgram = (
    message: Extract<CoordinatorMessage, { _tag: 'RunStream' }>,
  ): Effect.Effect<
    { readonly exitCode: number | null; readonly timedOut: boolean } | undefined,
    WorkerError,
    ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
  > =>
    Effect.gen(function* () {
      const requestId = message.requestId
      const directory = commandDirectory(message.snapshotId, message.cwd)
      if (directory === undefined) {
        yield* send({ _tag: 'Failed', requestId, message: `cwd ${message.cwd} is outside the workspace snapshot; use a relative path inside it` })
        return undefined
      }
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const forward = (stream: Stream.Stream<Uint8Array, unknown>, name: 'stdout' | 'stderr') =>
        stream.pipe(
          Stream.decodeText(),
          Stream.runForEach(text => send({ _tag: 'Output', requestId, stream: name, text })),
          Effect.ignore,
        )
      /**
       * One program in this snapshot: its output forwarded under `stdoutAs`, then its exit. Writing stdin and draining
       * both pipes concurrently keeps a program that writes before it reads from filling a pipe.
       */
      const runOne = (binary: string, args: ReadonlyArray<string>, stdin: string | null, stdoutAs: 'stdout' | 'stderr') =>
        Effect.gen(function* () {
          const spawned = yield* Effect.result(
            spawner.spawn(
              ChildProcess.make(binary, args, {
                cwd: directory,
                // PWD too: a program that reads it instead of its own cwd (opencode does) would otherwise start in the
                // worker's own directory, not in the snapshot this run was materialized into.
                env: { ...Object.fromEntries(Object.entries(message.env).map(([name, value]) => [name, value ?? undefined])), PWD: directory },
                extendEnv: true,
                stdin: stdin === null ? 'ignore' : 'pipe',
                stdout: 'pipe',
                stderr: 'pipe',
                forceKillAfter: '1 second',
              }),
            ),
          )
          if (spawned._tag === 'Failure') return { started: false as const, why: spawned.failure.message }
          const handle = spawned.success
          const finished = Effect.all(
            [
              Effect.result(handle.exitCode),
              forward(handle.stdout, stdoutAs),
              forward(handle.stderr, 'stderr'),
              stdin === null ? Effect.void : Stream.run(Stream.make(new TextEncoder().encode(stdin)), handle.stdin).pipe(Effect.ignore),
            ],
            { concurrency: 'unbounded' },
          )
          const completed =
            message.timeoutMs === undefined ? Option.some(yield* finished) : yield* Effect.timeoutOption(finished, Duration.millis(message.timeoutMs))
          return {
            started: true as const,
            ...Option.match(completed, {
              onNone: () => ({ exitCode: null, timedOut: true }),
              onSome: ([exited]) => ({ exitCode: exited._tag === 'Success' ? Number(exited.success) : null, timedOut: false }),
            }),
          }
        })
      const setup = message.setup
      if (setup !== undefined && setup.length > 0) {
        const [head, ...rest] = setup
        if (head !== undefined) {
          const argv = setup.join(' ')
          // Its stdout is stderr too: it installs dependencies, it does not answer the turn.
          const ran = yield* runOne(head, rest, null, 'stderr')
          if (!ran.started) {
            yield* send({ _tag: 'Failed', requestId, message: `could not start setup ${argv}: ${ran.why}` })
            return undefined
          }
          if (ran.timedOut) {
            yield* send({ _tag: 'Failed', requestId, message: `setup ${argv} was killed after ${message.timeoutMs ?? 0}ms` })
            return undefined
          }
          if (ran.exitCode !== 0) {
            yield* send({ _tag: 'Failed', requestId, message: `setup ${argv} exited ${ran.exitCode ?? 'a signal'}` })
            return undefined
          }
        }
      }
      const program = yield* runOne(message.binary, message.args, message.stdin, 'stdout')
      if (!program.started) {
        yield* send({ _tag: 'Failed', requestId, message: `could not start ${message.binary}: ${program.why}` })
        return undefined
      }
      const outcome = { exitCode: program.exitCode, timedOut: program.timedOut }
      // The program's edits go back before its exit, while the run directory still exists here. A program the timeout
      // killed may still be writing, so only a run that ended on its own reports what it changed.
      if (!outcome.timedOut) yield* reportChanges(message.snapshotId, requestId, path.join(runDirectory, message.snapshotId))
      return outcome
    })

  const workspaces = yield* makeWorkspaceWorker({ homeDirectory: options.homeDirectory })

  const handleFrame = (message: CoordinatorMessage): Effect.Effect<void, WorkerError | WorkspaceRefusal, ChildProcessSpawner.ChildProcessSpawner> => {
    switch (message._tag) {
      case 'Prepare':
        return Effect.suspend(() => {
          manifests.set(message.snapshotId, message.manifest)
          // From here until the final batch materializes, this snapshot's blobs must stay on disk: the `Need` below names
          // what is missing, and a pass that ran in between would delete what the next `Blobs` frame is about to need.
          syncing.add(message.snapshotId)
          const missing = [...new Set(message.manifest.map(entry => entry.hash))].filter(hash => !cached.has(hash))
          return send({ _tag: 'Need', requestId: message.requestId, missing })
        })
      case 'Blobs':
        return Effect.gen(function* () {
          const manifest = manifests.get(message.snapshotId)
          if (manifest === undefined) return yield* new WorkerError({ message: `Blobs for unknown snapshot ${message.snapshotId}; send Prepare first` })
          const hashed = yield* Effect.forEach(message.blobs, blob => Effect.map(digest.digestHex(Digest.sha256, blob.content), hash => ({ blob, hash })), {
            concurrency: 16,
          })
          const first = hashed.find(entry => entry.hash !== entry.blob.hash)
          if (first !== undefined) return yield* new WorkerError({ message: `blob ${first.blob.hash} does not match its hash` })
          yield* Effect.forEach(message.blobs, blob => fs.writeFile(path.join(blobDirectory, blob.hash), blob.content).pipe(Effect.mapError(toWorkerError)), {
            concurrency: 16,
            discard: true,
          })
          for (const blob of message.blobs) cached.add(blob.hash)
          // A batch that is not the last one stores its blobs and answers at once: materializing there would keep this
          // daemon busy — and silent — for the whole sync, while the coordinator waits on the same reply.
          if (message.final === false) {
            yield* send({ _tag: 'Ready', requestId: message.requestId })
            return
          }
          yield* materialize(message.snapshotId, manifest)
          yield* send({ _tag: 'Ready', requestId: message.requestId })
        }).pipe(
          // Only the final batch ends a sync, and a failed one ends it too: the coordinator reads `Failed`, no `Ready`.
          Effect.ensuring(
            Effect.sync(() => {
              if (message.final !== false) syncing.delete(message.snapshotId)
            }),
          ),
        )
      case 'RunShard':
        return Effect.acquireUseRelease(
          beginRun(message.snapshotId),
          () =>
            Effect.gen(function* () {
              const directory = path.join(runDirectory, message.snapshotId)
              const results = yield* Effect.forEach(
                message.files,
                file => runTestFile({ directory, path: file, ranOn: options.workerId, execPath: options.execPath, command: message.command }),
                { concurrency: options.slots ?? 1 },
              )
              yield* send({ _tag: 'ShardDone', requestId: message.requestId, results })
            }),
          () => endRun(message.snapshotId, false),
        )
      case 'RunCommand':
        return Effect.acquireUseRelease(
          beginRun(message.snapshotId),
          () =>
            Effect.gen(function* () {
              const directory = commandDirectory(message.snapshotId, message.cwd)
              if (directory === undefined) {
                yield* send({
                  _tag: 'Failed',
                  requestId: message.requestId,
                  message: `cwd ${message.cwd} is outside the workspace snapshot; use a relative path inside it`,
                })
                return Option.none<CommandResult>()
              }
              const outcome = yield* runProcess({
                command: message.command,
                directory,
                shell: true,
                timeoutMs: message.timeoutMs,
                outputLimit: commandOutputLimit,
              })
              const result: CommandResult = {
                command: message.command,
                cwd: message.cwd,
                status: outcome.status,
                exitCode: outcome.exitCode,
                stdout: outcome.stdout,
                stderr: outcome.stderr,
                durationMs: outcome.durationMs,
                ranOn: options.workerId,
              }
              return Option.some(result)
            }),
          () => endRun(message.snapshotId, true),
        ).pipe(
          Effect.flatMap(result =>
            Option.match(result, {
              onNone: () => Effect.void,
              onSome: value => send({ _tag: 'CommandDone', requestId: message.requestId, result: value }),
            }),
          ),
        )
      case 'RunStream':
        return Effect.scoped(
          Effect.gen(function* () {
            const requestId = message.requestId
            const exit = yield* Effect.acquireUseRelease(
              beginRun(message.snapshotId),
              () => streamProgram(message),
              () => endRun(message.snapshotId, true),
            )
            if (exit === undefined) return
            // `signal` stays null: Effect's process handle reports a killed child as a failed exit code, not a signal name.
            yield* send({ _tag: 'StreamDone', requestId, exitCode: exit.exitCode, signal: null, timedOut: exit.timedOut })
          }),
        )
      case 'StageWorkspace':
        return workspaces
          .stageState({ workspaceId: message.workspaceId, epoch: message.epoch, manifest: message.manifest })
          .pipe(Effect.flatMap(state => send({ _tag: 'StageState', requestId: message.requestId, nextChunk: state.nextChunk, files: state.files })))
      case 'StageChunk':
        return workspaces
          .stageChunk({ workspaceId: message.workspaceId, epoch: message.epoch, index: message.index, files: message.files })
          .pipe(Effect.flatMap(accepted => send({ _tag: 'ChunkAccepted', requestId: message.requestId, index: accepted.index })))
      case 'StageCommit':
        return workspaces
          .commit({ workspaceId: message.workspaceId, epoch: message.epoch })
          .pipe(Effect.flatMap(staged => send({ _tag: 'Staged', requestId: message.requestId, files: staged.files, bytes: staged.bytes })))
      case 'ActivateWorkspace':
        return workspaces
          .activate({ workspaceId: message.workspaceId, epoch: message.epoch })
          .pipe(
            Effect.flatMap(activated =>
              send({ _tag: 'Activated', requestId: message.requestId, root: activated.root, previousEpoch: activated.previousEpoch }),
            ),
          )
      case 'WorkspaceOp':
        return workspaces
          .run({
            workspaceId: message.workspaceId,
            epoch: message.epoch,
            operation: message.operation,
            input: message.input,
          })
          .pipe(
            Effect.flatMap(result =>
              result._tag === 'Output'
                ? send({ _tag: 'WorkspaceOutput', requestId: message.requestId, output: result.output })
                : send({ _tag: 'WorkspaceFailed', requestId: message.requestId, error: result.error }),
            ),
          )
      case 'Welcome':
      case 'Denied':
      case 'Cancel':
        return Effect.void
      case 'Release':
        return requestCleanup(message.snapshotId)
      case 'WorkspaceRelease':
        return workspaces.release(message.workspaceId)
    }
  }

  /** Every frame first reaches the observer (a progress line, a test's signal), then the worker's own handling. */
  const handle = (message: CoordinatorMessage): Effect.Effect<void, WorkerError | WorkspaceRefusal, ChildProcessSpawner.ChildProcessSpawner> =>
    WorkerHold.hold(
      keepAwake,
      WorkerHold.workOf(options.workerId, message._tag),
    )(
      Effect.andThen(
        options.onMessage === undefined ? Effect.void : options.onMessage(message),
        Effect.suspend(() => handleFrame(message)),
      ),
    )

  const replyFailure = (message: CoordinatorMessage) => (error: WorkerError) =>
    'requestId' in message ? send({ _tag: 'Failed', requestId: message.requestId, message: error.message }) : Effect.void

  /**
   * A refusal is an answer, not a broken worker: it names what was not run and how to recover, and leaves the session,
   * the staged files and the active root exactly as they were.
   */
  const replyRefusal = (message: CoordinatorMessage) => (error: WorkspaceRefusal) =>
    'requestId' in message ? send({ _tag: 'WorkspaceRefused', requestId: message.requestId, reason: error.reason, hint: error.hint }) : Effect.void

  /** Programs a `RunStream` request started, so a `Cancel` can interrupt one: closing its scope kills the process group. */
  const running = new Map<string, Fiber.Fiber<void, unknown>>()

  const serve = Queue.take(inbox).pipe(
    Effect.flatMap(message =>
      message._tag === 'Cancel'
        ? Effect.gen(function* () {
            // The observer sees every frame the coordinator sends, a cancel included (a test's signal, a progress line).
            if (options.onMessage !== undefined) yield* options.onMessage(message)
            const fiber = running.get(message.requestId)
            if (fiber === undefined) return
            running.delete(message.requestId)
            yield* Fiber.interrupt(fiber)
          })
        : Effect.gen(function* () {
            const requestId = 'requestId' in message ? message.requestId : undefined
            const fiber = yield* Effect.forkScoped(
              handle(message).pipe(
                Effect.catchTag('WorkspaceRefusal', replyRefusal(message)),
                Effect.catch(replyFailure(message)),
                Effect.ensuring(requestId === undefined ? Effect.void : Effect.sync(() => running.delete(requestId))),
              ),
            )
            if (message._tag !== 'RunStream') return
            running.set(message.requestId, fiber)
            // A request that already failed (an escaping cwd) needs no cancel: do not keep its finished fiber around.
            if (fiber.pollUnsafe() !== undefined) running.delete(message.requestId)
          }),
    ),
    Effect.forever,
  )
  /**
   * Reads frames until the socket ends, and says which end it was. Only a `SocketCloseError` carries a close code, so a
   * read that broke without one is an ordinary loss; the reserved code is this coordinator saying it drained this
   * machine, which a worker that read as a loss would undo by rejoining.
   */
  const untilClosed: Effect.Effect<WorkerSessionEnd> = pump.pipe(
    Effect.catch(error => Effect.succeed<WorkerSessionEnd>(closeCodeOf(error) === workerDrainedCloseCode ? 'drained' : 'disconnected')),
  )
  return yield* Effect.raceFirst(serve, untilClosed)
})
