import { Host, titleProcess } from '@maocode/host'
import { contribute, CurrentInvocation, definePlugin, type KernelShape, Verdict, whenLoaded, withInvocation } from '@maocode/kernel'
import { bootRecovery, type MaocodeConfig, recoveryConcurrency, type RuntimeShape } from '@maocode/runtime'
import { RecoveryReport, runsStart } from '@maocode/runs/contracts'
import { hotSinceVariable, ServeRestartFailed } from '@maocode/runtime-contracts/serve-restart'
import { Clock, Config, Deferred, Duration, Effect, FileSystem, Option, Path, PubSub, Queue, Ref, Result, Schedule, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner, CommandLine } from 'effect/process'
import type { OutputShape } from './output.ts'
import { served } from './served.ts'

/**
 * A `mao serve` restart that interrupts nothing (plans/03-harness.md "Zero-downtime `mao serve` restart", VISION 7.20).
 *
 * The successor (`mao serve --takeover`) boots its whole kernel, renames the home's `serve.lock` over with its pid, then
 * binds: the port is still the old server's, so it sends that pid SIGUSR2 and retries the bind until the old listener is
 * gone (`ServerHandoff` in `@maocode/runtime`). The old server closes its listener (open WebSockets get 1001, and a page
 * reconnects to the same address with its stream cursors), hands its external CLI turns to their keepers
 * (`agent.external.handover`), lets every other run finish the step it is in (`runs.handover`) and exits; past its drain
 * cap it interrupts the rest, which releases their leases, and the successor resumes them all from the journal once the
 * old pid is gone. nginx's binary upgrade, pm2 `reload` and
 * Caddy's config swap keep the same shape (new first, old drains); SO_REUSEPORT is not used: Node answers ENOTSUP on
 * macOS, and on Linux it lets two homes share one port without a word.
 */

/** How long a handed-off server keeps finishing its runs before it interrupts them: `MAOCODE_SERVE_DRAIN_MS`, else 15 min. */
const drainCap = Config.option(Config.Int('MAOCODE_SERVE_DRAIN_MS')).pipe(
  Effect.orElseSucceed(() => Option.none<number>()),
  Effect.map(Option.match({ onNone: () => Duration.minutes(15), onSome: Duration.millis })),
)

/**
 * How long a handed-off server watches its successor before it trusts it: `server.probationMs` (default 30 s), with
 * `MAOCODE_SERVE_PROBATION_MS` overriding it. A successor that dies before it binds or within it gets the port back.
 */
const probationOf = (config: MaocodeConfig) =>
  Config.option(Config.Int('MAOCODE_SERVE_PROBATION_MS')).pipe(
    Effect.orElseSucceed(() => Option.none<number>()),
    Effect.map(Option.match({ onNone: () => Duration.millis(config.server.probationMs ?? 30_000), onSome: Duration.millis })),
  )

/** How often a serving server reads whether the successor its lock names died before it asked for the port. */
const lockPoll = Schedule.spaced('1 second')

/**
 * While a server is handed off it starts nothing: its successor already runs the home's triggers, schedules and chat,
 * and two servers starting the same work would run it twice. One guard on `runs.start` covers every way new work
 * starts (a turn, a trigger, a chat message, a backlog dispatch); a run it already drives keeps going, children included,
 * because those start inside the run.
 */
const drainGate = (draining: Ref.Ref<boolean>) =>
  definePlugin({
    id: 'serve-drain-gate',
    version: '0.1.0',
    setup: Effect.succeed([
      whenLoaded(
        contribute(runsStart).admit({
          name: 'handed-off',
          guard: () =>
            Effect.map(Ref.get(draining), handedOff =>
              handedOff
                ? Verdict.deny('this `mao serve` handed its port to a successor and starts no new run; call the server at the same address again')
                : Verdict.allow,
            ),
        }),
      ),
    ]),
  })

/** How long a successor waits for the old listener to close once asked. */
const handoffWithin = Duration.seconds(10)

/** How often the draining server reads its leases, and a successor reads whether the old pid is gone. */
const drainPoll = Schedule.spaced('250 millis')

const DrivingRuns = Schema.Struct({ runIds: Schema.Array(Schema.String) })

/** The part of `runs.recover`'s report a successor reads: the runs a lease still holds. */
const RecoverReport = Schema.Struct({ leased: Schema.Array(Schema.Struct({ runId: Schema.String })) })

/** How long a successor keeps asking `runs.recover` for runs a gone server still leased: the default 15 s lease, and margin. */
const recoverWithin = Duration.seconds(30)

/** The runs this process holds a live lease on; none when the runs plugin is off, so nothing is waited for. */
const driving = (kernel: KernelShape) =>
  kernel.invokeEncoded('runs.driving', {}).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(DrivingRuns)),
    Effect.map(answer => answer.runIds),
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  )

/**
 * Hands the external CLI turns this server follows through a keeper to the successor (`agent.external.handover`): their
 * CLIs keep running under their keepers and the successor re-attaches, so the drain does not wait for them. None when
 * the agent runtimes are off.
 */
const handOver = (kernel: KernelShape) =>
  kernel.invokeEncoded('agent.external.handover', {}).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(DrivingRuns)),
    Effect.map(answer => new Set(answer.runIds)),
    Effect.orElseSucceed(() => new Set<string>()),
  )

const portOf = (url: string) => new URL(url).port

/** What a successor's bind does when the port is taken: ask the pid it replaced to let go, then retry for a while. */
const handoffTo = (previous: number) => ({
  ask: Effect.gen(function* () {
    const host = yield* Host
    yield* host.signal({ pid: previous, signal: 'SIGUSR2' })
  }),
  within: handoffWithin,
})

/**
 * A successor that renamed the lock and then died before it asked for the port (a crash at boot): the lock names a dead
 * pid while this server still serves. Take the lock back, so the home keeps exactly one server and `mao serve` refuses a
 * second one. Runs only while this server holds its port.
 */
const healLock = (options: { readonly home: string; readonly url: string; readonly out: OutputShape }) =>
  Effect.gen(function* () {
    const host = yield* Host
    const holder = yield* served.holder(options.home)
    // A successor that failed its boot cleanly removed the lock on its way out; one that crashed left its pid in it.
    if (Option.isSome(holder) && (holder.value === host.pid || (yield* host.isAlive(holder.value)))) return
    yield* served.reclaim(options.home)
    const who = Option.match(holder, { onNone: () => 'the next `mao serve`', onSome: pid => `the next \`mao serve\` (pid ${String(pid)})` })
    yield* options.out.status(`${who} stopped before it took ${options.url}; this server keeps serving it`)
  }).pipe(
    Effect.catchCause(cause => Effect.logWarning('serve: could not check the successor named in serve.lock', cause)),
    Effect.repeat(lockPoll),
    Effect.asVoid,
  )

/** What the probation watch saw: the successor died (when), or it lived through the whole window. */
type Probation = { readonly _tag: 'Died'; readonly pid: number } | { readonly _tag: 'Kept' }

/** Watches the successor for the probation window: `Died` as soon as its pid is gone, `Kept` once the window passed. */
const watchSuccessor = (options: { readonly successor: Option.Option<number>; readonly probation: Duration.Duration }) =>
  Effect.gen(function* () {
    const host = yield* Host
    if (Option.isNone(options.successor) || options.successor.value === host.pid) return { _tag: 'Kept' } satisfies Probation
    const pid = options.successor.value
    const died = yield* host.isAlive(pid).pipe(Effect.repeat({ schedule: drainPoll, while: alive => alive }), Effect.timeoutOption(options.probation))
    return Option.isSome(died) ? ({ _tag: 'Died', pid } satisfies Probation) : ({ _tag: 'Kept' } satisfies Probation)
  }).pipe(Effect.withSpan('serve handoff probation'))

/**
 * The successor died within probation: bind the address again, name this server in the lock and the served record,
 * start work again, and take back the runs the successor leased through the journal's lease fence (each one once its
 * dead owner's lease lapses, with a new claim epoch, so nothing it committed runs twice).
 */
const rollBack = (options: {
  readonly kernel: KernelShape
  readonly runtime: RuntimeShape
  readonly url: string
  readonly out: OutputShape
  readonly draining: Ref.Ref<boolean>
  readonly successor: number
}) =>
  Effect.gen(function* () {
    const home = options.runtime.config.home
    yield* options.runtime.rebind
    yield* served.reclaim(home)
    yield* served.record({ home, url: options.url })
    yield* Ref.set(options.draining, false)
    titleProcess(`mao serve :${portOf(options.url)}`)
    yield* options.out.status(
      `the next \`mao serve\` (pid ${String(options.successor)}) died within its probation; ${options.url} is served by this server again`,
    )
    yield* bootRecovery({
      recover: options.kernel
        .invokeEncoded('runs.recover', { concurrency: recoveryConcurrency })
        .pipe(Effect.flatMap(Schema.decodeUnknownEffect(RecoveryReport))),
    })
  }).pipe(Effect.withSpan('serve handoff rollback'))

/**
 * The old server's side, raced against its stop signals: on SIGUSR2 it stops starting work, lets the port go, retitles
 * itself for whoever reads a process list (golden rule 13: it names the server it handed over to), and watches its
 * successor through probation. A successor that dies in that window gets the port back from this server (`rollBack`),
 * which then serves on as before. Otherwise it returns once its runs finished or the cap passed; its caller's scope then
 * closes as on any stop, which interrupts what is left and releases its leases.
 */
const whenHandedOff = (options: {
  readonly kernel: KernelShape
  readonly runtime: RuntimeShape
  readonly url: string
  readonly out: OutputShape
  readonly draining: Ref.Ref<boolean>
}) =>
  Effect.gen(function* () {
    const host = yield* Host
    const home = options.runtime.config.home
    // One subscription for the server's life: a SIGUSR2 between two takeovers is queued, never the default (exit).
    const asked = yield* Queue.unbounded<void>()
    yield* host.onSignal('SIGUSR2').pipe(
      Stream.runForEach(() => Queue.offer(asked, undefined)),
      Effect.forkScoped,
    )
    const probation = yield* probationOf(options.runtime.config)
    for (;;) {
      yield* Effect.raceFirst(Queue.take(asked), healLock({ home, url: options.url, out: options.out }))
      const successor = yield* served.holder(home)
      const next = Option.match(successor, { onNone: () => 'its successor', onSome: pid => `pid ${String(pid)}` })
      yield* Ref.set(options.draining, true)
      yield* options.runtime.release
      titleProcess(`mao serve :${portOf(options.url)} draining for ${next}`)
      yield* options.out.status(`handed ${options.url} to ${next}; watching it for ${Duration.format(probation)} before trusting it`)
      const watched = yield* watchSuccessor({ successor, probation })
      if (watched._tag === 'Died') {
        yield* rollBack({ ...options, successor: watched.pid })
        continue
      }
      const cap = yield* drainCap
      // The successor proved itself: it starts the trigger supervisor, the chat listener and the relay connection now, so
      // this server stops its own. CLI turns move to it through their keepers, and every other run finishes the step it is
      // in and stops at the next one, its lease released for the successor (`runs.handover`); the drain then waits for
      // steps, not whole turns.
      yield* options.runtime.stopBackground
      const handed = yield* handOver(options.kernel)
      yield* options.kernel.invokeEncoded('runs.handover', {}).pipe(Effect.ignore)
      const own = driving(options.kernel).pipe(Effect.map(ids => ids.filter(id => !handed.has(id))))
      const runs = yield* own
      yield* options.out.status(
        `${next} passed its probation${handed.size === 0 ? '' : ` and re-attaches to ${String(handed.size)} CLI turn(s)`}; finishing the current step of ${String(runs.length)} run(s) before exiting (at most ${Duration.format(cap)})`,
      )
      if (runs.length === 0) return
      const left = yield* own.pipe(Effect.repeat({ schedule: drainPoll, until: ids => ids.length === 0 }), Effect.timeoutOption(cap))
      if (Option.isNone(left)) yield* options.out.status(`drain cap reached: interrupting what this server still drives; ${next} resumes it from the journal`)
      return
    }
  }).pipe(Effect.withSpan('serve handoff drain'))

/**
 * The successor's side of probation: the trigger supervisor, the chat listener and the relay connection start once the
 * server it replaced trusts it (the same window that server watches) or is gone, so they never run in both and a rollback
 * leaves them where they were.
 */
const startBackgroundWhenTrusted = (options: { readonly runtime: RuntimeShape; readonly previous: number }) =>
  Effect.gen(function* () {
    const host = yield* Host
    const probation = yield* probationOf(options.runtime.config)
    yield* Effect.raceFirst(Effect.sleep(probation), host.isAlive(options.previous).pipe(Effect.repeat({ schedule: drainPoll, while: alive => alive })))
    yield* options.runtime.startBackground
  }).pipe(Effect.withSpan('serve takeover background'))

/**
 * The successor's side once it serves: when the replaced pid is gone, recover the runs it interrupted at its cap. A run
 * it finished needs nothing, and one it still leased was skipped by this server's boot recovery.
 */
const recoverWhenGone = (options: { readonly kernel: KernelShape; readonly previous: number }) =>
  Effect.gen(function* () {
    const host = yield* Host
    yield* host.isAlive(options.previous).pipe(Effect.repeat({ schedule: drainPoll, while: alive => alive }))
    // A process that exited without releasing a lease (its last heartbeat still counts) leaves the run `leased` until the
    // lease lapses: ask again until nothing is leased, for at most a lease and a half past its pid's exit.
    // Every run the previous server drove, whatever project it recorded: one started over HTTP records none, and a
    // project-scoped pass (the boot's) never lists it.
    const invocation = yield* CurrentInvocation
    const { project: _project, ...unscoped } = invocation.scope
    const recover = options.kernel.invokeEncoded('runs.recover', {}).pipe(
      withInvocation({ ...invocation, scope: unscoped }),
      Effect.flatMap(Schema.decodeUnknownEffect(RecoverReport)),
      Effect.map(report => report.leased.length),
    )
    yield* recover.pipe(
      Effect.repeat({ schedule: Schedule.spaced('1 second'), until: leased => leased === 0 }),
      Effect.timeoutOption(recoverWithin),
      Effect.catchCause(cause => Effect.logWarning('serve takeover: runs.recover failed; run `mao runs recover`', cause)),
    )
  }).pipe(Effect.withSpan('serve takeover recover'))

/** `mao serve` as the running build starts it: the source entry in a checkout, the bundle's script, or the binary. */
const serveWords = Effect.gen(function* () {
  const host = yield* Host
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const entry = yield* path.fromFileUrl(new URL('./main.ts', import.meta.url)).pipe(Effect.option)
  if (Option.isSome(entry) && (yield* fs.exists(entry.value).pipe(Effect.orElseSucceed(() => false)))) return [host.execPath, entry.value]
  if (host.script !== undefined && /\.[cm]?[jt]s$/u.test(host.script) && !host.script.includes('/$bunfs/')) return [host.execPath, host.script]
  return [host.execPath]
})

/** The environment a successor inherits: this server's, without the unset entries a snapshot may hold. */
const inherited = (env: Readonly<Record<string, string | undefined>>) =>
  Object.fromEntries(Object.entries(env).flatMap(([key, value]) => (value === undefined ? [] : [[key, value] as const])))

/**
 * Starts `mao serve --takeover` on this server's address as a detached child, appending what it prints to
 * `<home>/logs/serve.log` by shell redirection (never a pipe: it outlives this process). Under the test owner pipe the
 * child inherits this server's stdin, so the launcher that owns this server owns its successor too.
 */
const startSuccessor = (options: { readonly home: string; readonly url: string; readonly ownerPipe: boolean; readonly hot: boolean }) =>
  Effect.gen(function* () {
    const host = yield* Host
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const address = new URL(options.url)
    const log = path.join(options.home, 'logs', 'serve.log')
    yield* fs.makeDirectory(path.dirname(log), { recursive: true, mode: 0o700 })
    const words = [
      ...(yield* serveWords),
      'serve',
      '--takeover',
      '--port',
      address.port,
      '--host',
      address.hostname.replace(/^\[|\]$/gu, ''),
      // A `--hot` server's successor keeps reloading: it is what the next save expects.
      ...(options.hot ? ['--hot'] : []),
    ]
    const command = Result.getOrThrow(CommandLine.join(words, { format: 'posix' }))
    const quotedLog = Result.getOrThrow(CommandLine.quote(log, { format: 'posix' }))
    const env = inherited(yield* host.env)
    if (options.hot) env[hotSinceVariable] = String(yield* Clock.currentTimeMillis)
    const pid = yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make(`exec ${command} >>${quotedLog} 2>&1`, {
            shell: '/bin/sh',
            cwd: path.resolve('.'),
            env,
            extendEnv: false,
            detached: true,
            stdin: options.ownerPipe ? 'inherit' : 'ignore',
            stdout: 'ignore',
            stderr: 'ignore',
            windowsHide: true,
          }),
        )
        yield* child.unref
        return Number(child.pid)
      }),
    )
    return { previousPid: host.pid, nextPid: pid, url: options.url, log }
  }).pipe(
    Effect.mapError(
      error =>
        new ServeRestartFailed({
          message: `the next \`mao serve\` could not be started: ${error.message}`,
          hint: 'Check that the installation home is writable, then run `mao serve restart` again; this server keeps serving meanwhile.',
        }),
    ),
    Effect.withSpan('serve restart start'),
  )

/**
 * `serve.restart` in the `mao serve` process (the runtime plugin defines it everywhere and answers "no server here"
 * elsewhere): start the successor on the address this server bound, once it is bound: a `--hot` core save made while this
 * server still boots (a successor itself) hands over as soon as it serves. A successor that dies while this server still
 * holds the address (before it asked for it, or rolled back) is published on `servingAgain`. Its services and scope are
 * captured once, so the effect the runtime holds needs none.
 */
const restartWith = Effect.fn('serve restart prepare')(function* (options: {
  readonly home: string
  readonly address: Deferred.Deferred<string>
  readonly ownerPipe: boolean
  readonly hot: boolean
  readonly draining: Ref.Ref<boolean>
  readonly servingAgain: PubSub.PubSub<void>
}) {
  const services = yield* Effect.context<FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner>()
  const host = yield* Host
  const scope = yield* Effect.scope
  /** Once `pid` is gone, waits until this server serves again (it never let go, or rolled back); one it handed to for good never does. */
  const watchSuccessor = Effect.fn('serve successor watch')(function* (pid: number) {
    yield* host.isAlive(pid).pipe(Effect.repeat({ schedule: drainPoll, while: alive => alive }))
    yield* Ref.get(options.draining).pipe(Effect.repeat({ schedule: drainPoll, until: handedOff => !handedOff }))
    yield* PubSub.publish(options.servingAgain, undefined)
  })
  return Effect.gen(function* () {
    const url = yield* Deferred.await(options.address)
    const started = yield* startSuccessor({ home: options.home, url, ownerPipe: options.ownerPipe, hot: options.hot })
    yield* Effect.forkIn(watchSuccessor(started.nextPid), scope)
    return started
  }).pipe(Effect.provideContext(services), Effect.provideService(Host, host))
})

export const serveHandoff = { handoffTo, whenHandedOff, recoverWhenGone, startBackgroundWhenTrusted, restartWith, drainGate } as const
