import { defineCliCommand, failure, Output } from '@maocode/cli-plugin'
import { Host, titleProcess } from '@maocode/host'
import { Config, Effect, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { homeFor, joinWorker, workerPidFile, workerPlatformLayer } from '../worker-main.ts'

/** A boolean flag that is off unless passed, as `--no-keep-awake` is: the daemon holds unless it is told not to. */
const toggle = (description: string) => Schema.optionalKey(Schema.Boolean.annotate({ description }))

/** Comma lists are what the flags have always taken: `--tools node,pnpm` is two entries. */
const commaList = (text: string) =>
  text
    .split(',')
    .map(each => each.trim())
    .filter(each => each !== '')

/** Resolves on SIGINT or SIGTERM, so the daemon closes its connection and the process exits cleanly. */
const whenStopped = Effect.gen(function* () {
  const host = yield* Host
  yield* Stream.merge(host.onSignal('SIGINT'), host.onSignal('SIGTERM')).pipe(Stream.runHead)
})

const defaultId = () => `worker-${crypto.randomUUID().slice(0, 8)}`

export interface JoinOptions {
  readonly url: string
  readonly token: string
  readonly id: string | undefined
  readonly slots: number
  readonly home: string | undefined
  readonly tools: ReadonlyArray<string> | undefined
  readonly labels: ReadonlyArray<string> | undefined
  readonly repositories: ReadonlyArray<string> | undefined
  readonly accelerators: ReadonlyArray<string> | undefined
  readonly keepAwake: boolean
}

/** `mao worker join`'s flags, named so the mapping onto the daemon's options can be read on its own. */
const JoinFlags = Schema.Struct({
  token: Schema.optionalKey(Schema.String.annotate({ description: 'Enrollment token from `mao fleet enroll`; falls back to MAOCODE_ENROLLMENT_TOKEN.' })),
  id: Schema.optionalKey(Schema.String.annotate({ description: 'Worker id, unique per coordinator (default: a random one).' })),
  slots: Schema.optionalKey(Schema.Int.annotate({ description: 'Concurrent test processes this worker runs (default 1).' })),
  home: Schema.optionalKey(Schema.String.annotate({ description: 'Blob cache and materialized snapshots (default: <maocode home>/workers/<id>).' })),
  tools: Schema.optionalKey(Schema.String.annotate({ description: 'Comma-separated advertised tools (default: node).' })),
  labels: Schema.optionalKey(
    Schema.String.annotate({ description: 'Comma-separated advertised labels (`gpu,region=eu`); `fleet.run --labels` matches them.' }),
  ),
  repositories: Schema.optionalKey(
    Schema.String.annotate({
      description:
        'Comma-separated keys of the warm checkouts this machine already holds (`maocode,infra`): a name its owner chose, never a path, a URL or a credential.',
    }),
  ),
  accelerators: Schema.optionalKey(
    Schema.String.annotate({
      description: 'Comma-separated accelerator kinds an operator asserts here (`nvidia-h100,mps`): an assertion, not a device passed through to a run.',
    }),
  ),
  noKeepAwake: toggle('Let this machine sleep while it works. Default: it stays awake while a shard, a command or a turn runs here.'),
})

/**
 * The flags a person typed, mapped onto the daemon's options. Exported beside the command so a test reads what
 * `--no-keep-awake` becomes without starting a worker: absent means the daemon holds, exactly as `true` means it may sleep.
 */
export const joinOptionsOf = (input: { readonly url: string; readonly token: string; readonly flags: typeof JoinFlags.Type }): JoinOptions => ({
  url: input.url,
  token: input.token,
  id: input.flags.id,
  slots: input.flags.slots ?? 1,
  home: input.flags.home,
  tools: input.flags.tools === undefined ? undefined : commaList(input.flags.tools),
  labels: input.flags.labels === undefined ? undefined : commaList(input.flags.labels),
  repositories: input.flags.repositories === undefined ? undefined : commaList(input.flags.repositories),
  accelerators: input.flags.accelerators === undefined ? undefined : commaList(input.flags.accelerators),
  keepAwake: input.flags.noKeepAwake !== true,
})

/**
 * The worker daemon: dials out to the coordinator, enrolls, then serves snapshots, shards and commands until the
 * connection closes. It opens no port and needs no kernel, storage or server of its own — which is why the module
 * declares `boot: 'none'`: the CLI loads no profile around it, on this machine or on the one it dials out to.
 */
const join = (options: JoinOptions) =>
  Effect.gen(function* () {
    const out = yield* Output
    const workerId = options.id ?? defaultId()
    // The coordinator's name for this worker is what an operator matches against `fleet workers`.
    titleProcess(`mao worker ${workerId}`)
    const worker = joinWorker(
      {
        url: options.url,
        token: options.token,
        workerId,
        slots: options.slots,
        home: options.home,
        tools: options.tools,
        labels: options.labels,
        repositories: options.repositories,
        accelerators: options.accelerators,
        keepAwake: options.keepAwake,
      },
      {
        onJoined: out.status(`joined ${options.url} as ${workerId}`),
        onMessage: message =>
          message._tag === 'RunShard'
            ? out.status(`lease ${message.leaseId} running ${message.files.join(' ')}`)
            : message._tag === 'RunCommand'
              ? out.status(`command running ${message.command}`)
              : Effect.void,
      },
    ).pipe(Effect.provide(workerPlatformLayer))
    return yield* Effect.raceFirst(worker, Effect.scoped(whenStopped))
  })

/**
 * `--token` is the flag, `MAOCODE_ENROLLMENT_TOKEN` is how a shell hands the same token over without putting it in
 * `ps`. Neither is a parse error, because the flag is only missing once the environment has been read: this reports
 * the failure a required flag would, with the same code and hint.
 */
const tokenOf = (flag: string | undefined) =>
  Effect.gen(function* () {
    if (flag !== undefined) return flag
    const fromEnvironment = yield* Config.option(Config.String('MAOCODE_ENROLLMENT_TOKEN'))
    if (Option.isSome(fromEnvironment)) return fromEnvironment.value
    return yield* failure('Missing required flag: --token', '`mao worker join --help` lists its flags, or set MAOCODE_ENROLLMENT_TOKEN.', 'missing_required')
  })

export const workerJoinCommand = defineCliCommand({
  args: Schema.Struct({
    url: Schema.String.annotate({ description: 'Coordinator WebSocket URL from `mao fleet enroll`.' }),
  }),
  flags: JoinFlags,
  prepare: () => Effect.succeed({ boot: 'none' as const, value: undefined }),
  run: ({ args, flags }) =>
    Effect.gen(function* () {
      const token = yield* tokenOf(flags.token)
      return yield* join(joinOptionsOf({ url: args.url, token, flags }))
    }),
})

/** A byte count as one line reads it: whole bytes, whole KB, or one decimal of MB. */
const sizeLabel = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`

/** Every byte of the regular files under `directory`, or 0 when it is not there: what `clear` removes, summed first. */
const bytesUnder = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const entries = yield* fs.readDirectory(directory, { recursive: true }).pipe(Effect.orElseSucceed((): Array<string> => []))
    const sizes = yield* Effect.forEach(
      entries,
      entry =>
        fs.stat(path.join(directory, entry)).pipe(
          Effect.map(info => (info.type === 'File' ? Number(info.size) : 0)),
          Effect.orElseSucceed(() => 0),
        ),
      { concurrency: 16 },
    )
    return sizes.reduce((total, size) => total + size, 0)
  })

/**
 * Whether `pid` still runs, by asking `kill -0` through the platform's process service: no signal is sent, so the
 * answer is the operating system's own. `None` when the question cannot be asked at all (no `kill` on this machine).
 */
const pidRuns = (pid: number) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const answer = yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make('kill', ['-0', String(pid)], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore', forceKillAfter: '2 seconds' }),
        )
        return Number(yield* handle.exitCode)
      }),
    ).pipe(Effect.option)
    return Option.map(answer, code => code === 0)
  })

/** What `mao worker cache clear` was asked for: the worker id or the home itself, and the confirmation. */
interface CacheClearOptions {
  readonly id: string | undefined
  readonly home: string | undefined
  readonly confirm: boolean
}

/**
 * Empty one worker's cache: the content-addressed blobs it downloaded and the snapshots it materialized, which is where
 * a machine that served work keeps 100 MB or more after it drains. A cache lives under `<maocode home>/workers/<id>`, so
 * a worker home outliving the worker that filled it (the 2026-11-30 dogfood found one at 126 MB) is one command away from
 * being gone.
 *
 * It refuses a live worker, because a shard is reading those blobs: the pid a joined daemon records in its home is what
 * says so. The home itself stays — the next join writes there — and nothing outside `blobs/` and `runs/` is removed.
 */
const clearWorkerCache = Effect.fn('fleet worker cache clear')(function* (options: CacheClearOptions) {
  const out = yield* Output
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const subject = options.home ?? (options.id === undefined ? 'a worker home' : `the home of worker ${options.id}`)
  if (!options.confirm)
    return yield* failure(
      `clearing the cache of ${subject} deletes its blobs and materialized snapshots`,
      'Run it again with --confirm; a worker home is `<maocode home>/workers/<id>` and `mao fleet workers` lists the ids that joined.',
    )
  const missingHome = failure(
    'mao worker cache clear needs --id <id> or --home <dir>',
    '`mao fleet workers` lists the worker ids that joined; a worker started with --home names a directory of its own.',
  )
  if (options.id === undefined && options.home === undefined) return yield* missingHome
  // A home this machine served by hand (`--home`) wins: a worker home is not always under the installation home.
  const resolved = options.id === undefined ? missingHome : homeFor(options.id)
  const home = options.home ?? (yield* resolved)
  const recorded = yield* fs.readFileString(workerPidFile(path, home)).pipe(Effect.option)
  const pid = Option.isSome(recorded) ? Number.parseInt(recorded.value.trim(), 10) : Number.NaN
  if (Number.isInteger(pid) && pid > 0) {
    const running = yield* pidRuns(pid)
    if (Option.isSome(running) && running.value)
      return yield* failure(
        `worker ${options.id ?? home} is running (pid ${pid})`,
        `Stop it first (\`mao fleet drain ${options.id ?? '<id>'}\`, or kill ${pid}), then run this again: a blob a shard is reading cannot be removed.`,
      )
    // No `kill` to ask, so nothing says the worker is gone: clear the cache and say so, rather than refuse to ever.
    if (Option.isNone(running)) yield* out.status(`could not probe pid ${pid}; clearing ${home} anyway`)
  }
  const directories = [path.join(home, 'blobs'), path.join(home, 'runs')]
  let bytes = 0
  for (const directory of directories) bytes += yield* bytesUnder(directory)
  yield* Effect.forEach(directories, directory => fs.remove(directory, { recursive: true, force: true }), { discard: true })
  yield* out.line(`cleared ${sizeLabel(bytes)} from ${home}`)
})

/**
 * `mao worker cache clear`: the hygiene command a drained machine was missing, local to the machine that served the
 * worker. It boots no profile — it reads a directory, and the worker it belongs to may not be running at all.
 */
export const workerCacheClearCommand = defineCliCommand({
  args: Schema.Struct({}),
  flags: Schema.Struct({
    id: Schema.optionalKey(Schema.String.annotate({ description: 'Worker id whose home to clear (default home: <maocode home>/workers/<id>).' })),
    home: Schema.optionalKey(Schema.String.annotate({ description: 'The worker home to clear instead of --id, as `mao worker join --home` named it.' })),
    confirm: Schema.optionalKey(Schema.Boolean.annotate({ description: 'Required: the blobs and materialized snapshots it deletes cannot be restored.' })),
  }),
  prepare: () => Effect.succeed({ boot: 'none' as const, value: undefined }),
  run: ({ flags }) => clearWorkerCache({ id: flags.id, home: flags.home, confirm: flags.confirm === true }),
})
