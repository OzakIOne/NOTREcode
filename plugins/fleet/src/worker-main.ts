/* oxlint-disable antislop/no-export-bag -- this module is the standalone worker daemon's one seam: the `worker join` entry point, its platform layer and the flag mapping a test reads without joining a coordinator; a namespace class would only put a level between the command and the input it builds. */
import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { Host } from '@maocode/host'
import { Config, Console, Deferred, Effect, FileSystem, Layer, Option, Path, Ref, Schedule } from 'effect'
import { Command, Flag } from 'effect/cli'
import type { CleanupReport } from './move-cleanup.ts'
import type { CoordinatorMessage } from './protocol.ts'
import { CoordinatorUnreachable, EnrollmentDenied, runWorker, WorkerError, type WorkerSessionEnd } from './worker.ts'

export interface JoinWorkerInput {
  /** Coordinator URL, as `fleet.enroll` returned it. */
  readonly url: string
  /** Short-lived enrollment token from `fleet.enroll`; reusable until it expires. */
  readonly token: string
  /** Unique per coordinator: a second live connection with the same id is denied. */
  readonly workerId: string
  /** Blob cache and materialized snapshots. Default: `<maocode home>/workers/<workerId>` (`homeFor`). */
  readonly home?: string | undefined
  /** Test processes and concurrent shards this worker runs. Default 1. */
  readonly slots?: number | undefined
  /** Advertised tools; the planner only assigns work requiring one of them. Default `['node']`. */
  readonly tools?: ReadonlyArray<string> | undefined
  /** Advertised labels (`gpu`, `region=eu`); `fleet.run { labels }` places only on a worker carrying all of them. */
  readonly labels?: ReadonlyArray<string> | undefined
  /**
   * Logical keys of the warm checkouts this machine already holds (`maocode`, `infra`): an owner-supplied name the worker
   * advertises, never a path, a URL or a remote it would discover, and never a credential.
   */
  readonly repositories?: ReadonlyArray<string> | undefined
  /** Accelerator kinds its operator asserts here (`nvidia-h100`, `mps`): an assertion, not a device passed through. */
  readonly accelerators?: ReadonlyArray<string> | undefined
  /** Node executable used for test files. Default: this process's. */
  readonly execPath?: string | undefined
  /** Blob bytes the cache keeps across restarts. Default 2 GiB. */
  readonly cacheMaxBytes?: number | undefined
  /** Materialized snapshots kept across restarts. Default 20. */
  readonly cacheMaxRuns?: number | undefined
  /** Keep each run's materialized snapshot after it ends, for debugging. Default false. */
  readonly keepRunDirectories?: boolean | undefined
  /** Keep this machine awake while a shard, a command or a turn runs here. Default true. */
  readonly keepAwake?: boolean | undefined
}

/**
 * The directory a worker keeps its blob cache, its materialized snapshots and its pid file in:
 * `<maocode home>/workers/<workerId>`, where the maocode home is `MAOCODE_HOME`, else `$HOME/.maocode` — the same
 * resolution a snapshot refuses to carry (`snapshot.ts` `maocodeHomeOf`). A cache under the installation home sits
 * beside the runs that filled it, so an operator finds it where they look for what this machine costs and
 * `mao worker cache clear` empties it in place; the 2026-11-30 dogfood found 126 MB left in `$TMPDIR` long after the
 * worker that made it drained (G26). `$TMPDIR/maocode-worker-<workerId>` is the fallback for a machine with neither
 * variable set, which has no installation to belong to.
 */
export const homeFor = (workerId: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const workers = (root: string) => path.join(root, 'workers', workerId)
    const explicit = yield* Config.option(Config.String('MAOCODE_HOME'))
    if (Option.isSome(explicit)) return workers(path.resolve(explicit.value))
    const userHome = yield* Config.option(Config.String('HOME'))
    if (Option.isSome(userHome)) return workers(path.join(path.resolve(userHome.value), '.maocode'))
    const temporaryRoot = yield* Config.String('TMPDIR').pipe(Config.withDefault('/tmp'))
    return path.join(temporaryRoot, `maocode-worker-${workerId}`)
  })

/** The pid a joined daemon records in the home it serves, which is what `mao worker cache clear` reads. */
export const workerPidFile = (path: Path.Path, home: string) => path.join(home, 'worker.pid')

/**
 * The one line a person gets when a restart could not clean up after the daemon before it: what is left, and the step
 * that clears it. A drained pass says nothing, because a worker starting normally must print no logs.
 */
const reportLine = (report: CleanupReport) =>
  report.state === 'drained'
    ? Effect.void
    : Console.error(
        [
          `fleet worker ${report.worker}: epoch ${report.epoch} left cleanup ${report.state}.`,
          ...report.receipts.filter(receipt => receipt.state === 'pending' || receipt.state === 'refused').map(receipt => `${receipt.id}: ${receipt.message}`),
          'The worker serves work anyway: stop what is named here (kill <pid>), then restart it to reap it on the next epoch.',
        ].join(' '),
      )

/**
 * The worker daemon behind `mao worker join`: dial out, enroll, serve until the connection ends, then come back with the
 * rejoin token the `Welcome` handed out — a worker whose coordinator restarted, whose lease expired or whose generation
 * was swapped must not need a person to issue another enrollment token. The first attempt is the exception: a wrong URL
 * or a stale token is one fast error, not a loop.
 *
 * A drained session is the other exception, and the reason `runWorker` says how it ended: the coordinator took this
 * machine out of the fleet on purpose and revoked the token the session held, so rejoining would undo the drain and
 * fight the operator doing it. The daemon ends with the one line that says how to bring the machine back.
 */
const serve = (input: JoinWorkerInput, options: JoinWorkerOptions, home: string) =>
  Effect.gen(function* () {
    const report = options.onStatus ?? ((line: string) => Console.error(line))
    /** The rejoin token the last `Welcome` handed out; a coordinator from before reconnection hands out none. */
    const rejoinToken = yield* Ref.make(Option.none<string>())
    const attempt = (presented: string, rejoining: boolean) =>
      Effect.gen(function* () {
        return yield* Effect.scoped(
          runWorker({
            url: input.url,
            token: presented,
            workerId: input.workerId,
            homeDirectory: home,
            slots: input.slots,
            tools: input.tools,
            labels: input.labels,
            repositories: input.repositories,
            accelerators: input.accelerators,
            execPath: input.execPath,
            cache: { maxBytes: input.cacheMaxBytes, maxRuns: input.cacheMaxRuns },
            keepRunDirectories: input.keepRunDirectories ?? false,
            keepAwake: input.keepAwake ?? true,
            onWelcome: welcome =>
              Effect.andThen(
                welcome.rejoinToken === undefined ? Effect.void : Ref.set(rejoinToken, Option.some(welcome.rejoinToken)),
                options.onWelcome === undefined ? Effect.void : options.onWelcome(welcome),
              ),
            onJoined: Effect.gen(function* () {
              if (rejoining) yield* report(`fleet worker ${input.workerId}: rejoined ${input.url}`)
              if (options.onJoined !== undefined) yield* options.onJoined
            }),
            ...(options.onMessage === undefined ? {} : { onMessage: options.onMessage }),
            onReconcile: options.onReconcile ?? reportLine,
          }),
        )
      })
    const lost = `fleet worker ${input.workerId}: lost the coordinator at ${input.url}; reconnecting`
    const drained = `fleet worker ${input.workerId}: drained at ${input.url}, so it stays down; to use this machine again, ask for a fresh enrollment token (mao fleet enroll --worker-id ${input.workerId}), then run mao worker join ${input.url} --token <token> --id ${input.workerId}`
    /** Completes when a session ended drained: the rejoin loop races on it, so one drained session ends the daemon. */
    const stopped = yield* Deferred.make<void>()
    const first = yield* attempt(input.token, false)
    if (first === 'drained') return yield* report(drained)
    // A coordinator that handed out no rejoin token cannot take this worker back: it ends with its session, as before.
    if (Option.isNone(yield* Ref.get(rejoinToken))) return
    /*
     * A session that ended is a connection that ended: the worker serves again on a new one, one step of the schedule
     * later. An attempt that found nothing listening costs one step and no line; a refused enrollment stops here,
     * because retrying a token this coordinator never issued would loop forever with nothing to show for it.
     */
    yield* report(lost)
    yield* Effect.repeat(
      Effect.gen(function* () {
        const ended = yield* attempt(
          Option.getOrElse(yield* Ref.get(rejoinToken), () => input.token),
          true,
        ).pipe(
          Effect.match({
            onSuccess: (end: WorkerSessionEnd) => ({ _tag: 'Ended' as const, end }),
            onFailure: (error: WorkerError | EnrollmentDenied | CoordinatorUnreachable) => ({ _tag: 'Failed' as const, error }),
          }),
        )
        if (ended._tag === 'Failed') {
          if (ended.error._tag === 'CoordinatorUnreachable') return
          return yield* ended.error
        }
        if (ended.end !== 'drained') return yield* report(lost)
        yield* report(drained)
        yield* Deferred.succeed(stopped, undefined)
        return yield* Effect.never
      }),
      options.reconnect ?? defaultReconnect,
    ).pipe(Effect.raceFirst(Deferred.await(stopped)))
  })

/**
 * Run the daemon and record the pid serving `home` while it runs, so `mao worker cache clear` refuses a home a live
 * worker is reading blobs from instead of deleting them under a running shard. The file leaves with the daemon, however
 * the daemon ends: a drain, a lost coordinator or Ctrl-C.
 */
export const joinWorker = (input: JoinWorkerInput, options: JoinWorkerOptions = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = input.home ?? (yield* homeFor(input.workerId))
    const pidFile = workerPidFile(path, home)
    yield* fs.makeDirectory(home, { recursive: true })
    yield* fs.writeFileString(pidFile, `${(yield* Host).pid}\n`)
    return yield* serve(input, options, home).pipe(Effect.ensuring(fs.remove(pidFile, { force: true }).pipe(Effect.ignore)))
  })

/**
 * The default pace of a rejoin: half a second doubling, no longer than one attempt per 30 s, jittered so a fleet whose
 * coordinator restarted does not come back in lockstep.
 */
const defaultReconnect = Schedule.min([Schedule.exponential('500 millis'), Schedule.spaced('30 seconds')]).pipe(Schedule.jittered)

export interface JoinWorkerOptions {
  /** Runs once the coordinator accepted this worker: a ready signal for a parent process, once per join. */
  readonly onJoined?: Effect.Effect<void> | undefined
  /**
   * Receives each `Welcome` before any frame is served: a test reads the rejoin token a session was handed here. The
   * daemon keeps that token itself, so this observes it and never replaces it.
   */
  readonly onWelcome?: ((welcome: Extract<CoordinatorMessage, { _tag: 'Welcome' }>) => Effect.Effect<void>) | undefined
  /** Observes each coordinator frame, for status lines and readiness signals. */
  readonly onMessage?: ((message: CoordinatorMessage) => Effect.Effect<void>) | undefined
  /** Replaces the line a person gets when an earlier epoch's resources could not be reaped; a test observes it here. */
  readonly onReconcile?: ((report: CleanupReport) => Effect.Effect<void>) | undefined
  /** Receives the line that says the connection ended and the one that says it came back; default: stderr. */
  readonly onStatus?: ((line: string) => Effect.Effect<void>) | undefined
  /** How long to wait before each rejoin attempt. Default: 500 ms doubling, jittered, at most one attempt per 30 s. */
  readonly reconnect?: Schedule.Schedule<unknown> | undefined
}

const splitList = (value: string) =>
  value
    .split(',')
    .map(item => item.trim())
    .filter(item => item.length > 0)

/**
 * The `worker-join` command's config, as `effect/cli` decoded it, mapped onto the daemon's input. Exported beside the
 * command so a test can read what a flag becomes without joining a coordinator: `--no-keep-awake` is the one flag whose
 * mapping is not the identity, and a worker told it may sleep must not hold the machine awake.
 */
export const joinInputOf = (config: {
  readonly url: string
  readonly token: string
  readonly id: string
  readonly home: Option.Option<string>
  readonly slots: number
  readonly cacheMaxBytes: Option.Option<number>
  readonly cacheMaxRuns: Option.Option<number>
  readonly keepRunDirectories: boolean
  readonly noKeepAwake: boolean
  readonly tools: Option.Option<string>
  readonly labels: Option.Option<string>
  /**
   * The two declarations a join can carry. Optional in this shape because the mapping is read by a test that predates them:
   * a config naming neither advertises neither, which is what a worker told nothing must do anyway.
   */
  readonly repositories?: Option.Option<string> | undefined
  readonly accelerators?: Option.Option<string> | undefined
}): JoinWorkerInput => ({
  url: config.url,
  token: config.token,
  workerId: config.id,
  home: Option.getOrUndefined(config.home),
  slots: config.slots,
  cacheMaxBytes: Option.getOrUndefined(config.cacheMaxBytes),
  cacheMaxRuns: Option.getOrUndefined(config.cacheMaxRuns),
  keepRunDirectories: config.keepRunDirectories,
  keepAwake: !config.noKeepAwake,
  tools: Option.getOrUndefined(Option.map(config.tools, splitList)),
  labels: Option.getOrUndefined(Option.map(config.labels, splitList)),
  repositories: Option.getOrUndefined(Option.map(config.repositories ?? Option.none<string>(), splitList)),
  accelerators: Option.getOrUndefined(Option.map(config.accelerators ?? Option.none<string>(), splitList)),
})

/** Usage: node plugins/fleet/src/worker-main.ts --url ws://host:port --id worker-1 [--home dir] [--slots 1] [--token …] */
const join = Command.make(
  'worker-join',
  {
    url: Flag.String('url').pipe(Flag.withDescription('Coordinator WebSocket URL, as fleet.enroll returned it.')),
    id: Flag.String('id').pipe(Flag.withDescription('Worker id, unique per coordinator.')),
    home: Flag.optional(Flag.String('home')).pipe(
      Flag.withDescription('Directory for the blob cache and materialized snapshots (default: <maocode home>/workers/<id>).'),
    ),
    slots: Flag.Int('slots').pipe(Flag.withDefault(1), Flag.withDescription('Concurrent test processes this worker runs (default 1).')),
    tools: Flag.optional(Flag.String('tools')).pipe(Flag.withDescription('Comma-separated advertised tools (default node).')),
    labels: Flag.optional(Flag.String('labels')).pipe(
      Flag.withDescription('Comma-separated advertised labels (`gpu,region=eu`); fleet.run --labels matches them.'),
    ),
    repositories: Flag.optional(Flag.String('repositories')).pipe(
      Flag.withDescription('Comma-separated keys of warm checkouts this machine already holds (`maocode,infra`): a name, never a path or URL.'),
    ),
    accelerators: Flag.optional(Flag.String('accelerators')).pipe(
      Flag.withDescription('Comma-separated accelerator kinds an operator asserts here (`nvidia-h100,mps`): an assertion, not a device passed through.'),
    ),
    cacheMaxBytes: Flag.optional(Flag.Int('cache-max-bytes')).pipe(Flag.withDescription('Blob cache bytes kept across restarts (default 2 GiB).')),
    cacheMaxRuns: Flag.optional(Flag.Int('cache-max-runs')).pipe(Flag.withDescription('Materialized snapshots kept across restarts (default 20).')),
    keepRunDirectories: Flag.Boolean('keep-run-directories').pipe(
      Flag.withDefault(false),
      Flag.withDescription("Keep each run's materialized snapshot after it ends (debugging; it holds files the run could see)."),
    ),
    noKeepAwake: Flag.Boolean('no-keep-awake').pipe(
      Flag.withDefault(false),
      Flag.withDescription('Let this machine sleep while it works. Default: it stays awake while a shard, a command or a turn runs here.'),
    ),
    token: Flag.String('token').pipe(
      Flag.withDescription('Enrollment token from fleet.enroll; falls back to MAOCODE_ENROLLMENT_TOKEN.'),
      Flag.withFallbackConfig(Config.String('MAOCODE_ENROLLMENT_TOKEN')),
    ),
  },
  config => joinWorker(joinInputOf(config)),
)

/** Parse `mao worker join` flags and serve: the single entry point a CLI command calls. */
export const workerMain = (argv: ReadonlyArray<string>) => Command.runWith(join, { version: '0.0.0' })(argv)

/** Node's layers, provided once. A CLI that embeds `workerMain` provides its own instead. */
export const workerPlatformLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest, NodeSocket.layerWebSocketConstructor)

// `Command.run` reads the arguments from `Stdio`, which `NodeServices.layer` provides.
if (import.meta.main) Command.run(join, { version: '0.0.0' }).pipe(Effect.provide(workerPlatformLayer), NodeRuntime.runMain)
