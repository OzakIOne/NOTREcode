import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { claimProcessName, Host, testOwnerLoss, titleProcess } from '@maocode/host'
import { migrate } from '@maocode/storage'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { Cause, Clock, Context, Deferred, Duration, Effect, Exit, Fiber, FileSystem, Layer, Option, Path, Ref, Schema, Scope, Semaphore, Stdio } from 'effect'
import type { ChildProcessSpawner } from 'effect/process'
import { SqlClient } from 'effect/sql'
import {
  type DaemonError,
  type Process,
  ProcessesError,
  ProcessNotFound,
  ProcessRequestInvalid,
  ProcessSignalFailed,
  ProcessStorageFailure,
  ProcessStartFailed,
} from '../contracts.ts'
import {
  InputRequest,
  type PingInfo,
  type ProcessPaths,
  processPaths,
  ResizeRequest,
  type StartRequest,
  startRequest,
  supervisorProtocol,
  WireRequest,
  type WireResponse,
} from '../protocol.ts'
import { supervisorControl } from '../control.ts'
import { supervisorBuild } from './build.ts'
import { makeRegistry, migrations, type Registry } from './registry.ts'
import { type Pty, PtyUnavailable } from './pty.ts'
import { decideRestart, runSession } from './session.ts'
import { runTerminalSession } from './terminal-session.ts'

const pollMs = 20
/** How long `processes.start` waits for the child to report its pid. */
const gateTimeoutMs = 10_000
const restartDelayMs = 1_000
/** How long one run's output pipe may stay open after its leader exited before its process group is terminated. */
const flushMs = 500
const sweepAgeMs = 60 * 60 * 1_000
const sweepEveryMs = 60 * 1_000
const stopGraceMs = 5_000

/** What the supervisor needs beyond the filesystem it already uses. */
type Env = FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner | Scope.Scope

/** The supervisor cannot serve this home: no `--home` was given, or another supervisor holds its slot. */
class SupervisorStartFailed extends Schema.TaggedError<SupervisorStartFailed>()('SupervisorStartFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

interface StartOutcome {
  readonly _tag: 'Spawned' | 'Failed'
  readonly message?: string
  /** The failure's own next step, when it knows one better than the generic start hint. */
  readonly hint?: string | undefined
}

const appendLine = (fs: FileSystem.FileSystem, file: string, line: string) =>
  Effect.gen(function* () {
    const at = yield* Clock.currentTimeMillis
    yield* fs.writeFileString(file, `${new Date(at).toISOString()} ${line}\n`, { flag: 'a' }).pipe(Effect.ignore)
  })

const decodeInput = <A>(schema: Schema.Codec<A, unknown, never, never>, input: string): Effect.Effect<A, ProcessRequestInvalid> =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(input).pipe(
    Effect.mapError(
      error =>
        new ProcessRequestInvalid({
          message: `a request this supervisor does not understand: ${error.message}`,
          hint: 'The plugin and the running supervisor are different versions. Run `mao processes shutdown`, then retry: the next call starts a supervisor from the current plugin.',
        }),
    ),
  )

const encodeError = (error: DaemonError): string => JSON.stringify(Schema.encodeSync(ProcessesError)(error))

const definedOnly = (env: Readonly<Record<string, string | undefined>>): Record<string, string> =>
  Object.fromEntries(Object.entries(env).flatMap(([key, value]) => (value === undefined ? [] : [[key, value]])))

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const waitGone = (pid: number, deadline: number): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const host = yield* Host
    if (!(yield* host.isGroupAlive(pid))) return true
    if ((yield* Clock.currentTimeMillis) >= deadline) return false
    yield* Effect.sleep(Duration.millis(25))
    return yield* waitGone(pid, deadline)
  })

/** SIGTERM the group, wait for it, then SIGKILL what is left. A group that is already gone counts as stopped. */
const terminateGroup = (name: string, pid: number, timeoutMs: number): Effect.Effect<void, ProcessSignalFailed> =>
  Effect.gen(function* () {
    const host = yield* Host
    const signal = (kind: 'SIGTERM' | 'SIGKILL'): Effect.Effect<void, ProcessSignalFailed> =>
      host.signalGroup({ pid, signal: kind }).pipe(
        // A group that exited while being signalled is stopped, not a failure.
        Effect.catch(error =>
          Effect.flatMap(host.isGroupAlive(pid), alive =>
            alive
              ? Effect.fail(
                  new ProcessSignalFailed({
                    name,
                    pid,
                    message: error.message,
                    hint: 'The process group may belong to another user, or it exited while being signalled. `mao processes list` shows the record; a process whose group is gone is cleaned up when the supervisor next starts.',
                  }),
                )
              : Effect.void,
          ),
        ),
      )
    if (!(yield* host.isGroupAlive(pid))) return
    yield* signal('SIGTERM')
    const gone = yield* waitGone(pid, (yield* Clock.currentTimeMillis) + timeoutMs)
    if (!gone) yield* signal('SIGKILL')
    yield* waitGone(pid, (yield* Clock.currentTimeMillis) + 2_000)
  })

/** Marks records a previous supervisor left behind: the children may still run, but their output is not captured. */
const reconcile = (registry: Registry) =>
  Effect.gen(function* () {
    const host = yield* Host
    const records = yield* registry.list()
    const at = yield* Clock.currentTimeMillis
    yield* Effect.forEach(
      records.filter(record => record.status === 'running'),
      record =>
        Effect.gen(function* () {
          const orphaned = record.pid !== null && (yield* host.isGroupAlive(record.pid))
          return yield* orphaned
            ? registry.markFinished(
                record.name,
                'orphaned',
                record.exitCode,
                'The supervisor restarted while this process ran: it is still alive, but its output is not captured anymore. `processes.stop` can end it.',
                at,
              )
            : registry.markFinished(record.name, 'exited', null, 'The supervisor restarted and this process was already gone.', at)
        }),
      { concurrency: 1, discard: true },
    )
  })

const claimLock = (
  fs: FileSystem.FileSystem,
  paths: ProcessPaths,
  control: ReturnType<typeof supervisorControl>,
): Effect.Effect<'owned' | 'busy', SupervisorStartFailed> =>
  Effect.gen(function* () {
    const host = yield* Host
    const at = yield* Clock.currentTimeMillis
    const body = JSON.stringify({ pid: host.pid, startedAt: at })
    const create = fs.writeFileString(paths.lock, body, { flag: 'wx' }).pipe(
      Effect.as(true),
      Effect.catch(() => Effect.succeed(false)),
    )
    if (yield* create) return 'owned'
    const existing = yield* control.lockedPid
    if (existing !== undefined && existing !== host.pid && (yield* host.isAlive(existing))) {
      // Another supervisor holds the slot; it may still be publishing its registration, so ask before failing.
      const answered = yield* control.ping(3_000)
      if (answered !== undefined) return 'busy'
      return yield* Effect.fail(
        new SupervisorStartFailed({
          message: `supervisor pid ${existing} holds ${paths.lock} but does not answer on ${paths.control}`,
          hint: 'Stop that pid, or run `processes.shutdown` to clear the installation’s supervisor slot before a new supervisor can start.',
        }),
      )
    }
    // A stale lock from a supervisor that died: take the slot.
    yield* fs.remove(paths.lock, { force: true }).pipe(Effect.ignore)
    if (!(yield* create))
      return yield* Effect.fail(
        new SupervisorStartFailed({
          message: `could not claim ${paths.lock}: another supervisor created it at the same time`,
          hint: 'Another supervisor won the slot, so this one exits. Retry the call that needed it: it reaches the supervisor that owns the installation.',
        }),
      )
    return 'owned'
  })

const releaseLock = (fs: FileSystem.FileSystem, paths: ProcessPaths, control: ReturnType<typeof supervisorControl>) =>
  Effect.gen(function* () {
    const host = yield* Host
    const owner = yield* control.lockedPid
    if (owner === host.pid) yield* fs.remove(paths.lock, { force: true }).pipe(Effect.ignore)
  })

const makeDirs = (fs: FileSystem.FileSystem, paths: ProcessPaths) =>
  Effect.forEach([paths.root, paths.control, paths.logs], directory => fs.makeDirectory(directory, { recursive: true }), { discard: true })

/** Requests nobody is waiting for anymore must not accumulate: a crashed plugin leaves its request file behind. */
const sweepControl = (fs: FileSystem.FileSystem, paths: ProcessPaths, entries: ReadonlyArray<string>, now: number) =>
  Effect.gen(function* () {
    yield* Effect.forEach(
      entries,
      entry => {
        const file = `${paths.control}/${entry}`
        return fs.stat(file).pipe(
          Effect.flatMap(info =>
            Option.match(info.mtime, {
              onNone: () => Effect.void,
              onSome: mtime => (now - mtime.getTime() > sweepAgeMs ? fs.remove(file, { force: true }).pipe(Effect.ignore) : Effect.void),
            }),
          ),
          Effect.ignore,
        )
      },
      { concurrency: 4, discard: true },
    )
  })

const supervisorProgram = (paths: ProcessPaths, registry: Registry, control: ReturnType<typeof supervisorControl>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const host = yield* Host
    const sessions = new Map<string, Fiber.Fiber<void>>()
    /** The live terminals by process name: what `input` and `resize` reach. */
    const terminals = new Map<string, Pty>()
    const mutations = yield* Semaphore.make(1)
    const shutdown = yield* Deferred.make<void>()
    const lastSweep = yield* Ref.make(0)
    const startedAt = yield* Clock.currentTimeMillis
    const log = (line: string) => appendLine(fs, paths.daemonLog, line)
    /**
     * A record the supervisor could not write is still something the caller has to know about, and the supervisor has no
     * other channel than its own log: `ps` reads the record, `supervisor.log` reads what happened to it.
     */
    const warn = (line: string) => log(`warning: ${line}`)

    yield* migrate({ plugin: 'processes-supervisor', migrations })
    yield* reconcile(registry)

    const supervision = (request: StartRequest, logFile: string, gate: Deferred.Deferred<StartOutcome>): Effect.Effect<void, never, Env> =>
      Effect.gen(function* () {
        const state = { restarts: 0 }
        const run: Effect.Effect<void, never, Env> = Effect.gen(function* () {
          const started = yield* Clock.currentTimeMillis
          const spawned = (pid: number) =>
            Effect.gen(function* () {
              const at = yield* Clock.currentTimeMillis
              yield* registry.markRunning(request.name, pid, at)
              yield* Deferred.succeed(gate, { _tag: 'Spawned' })
            })
          const size = request.terminal
          const exit = yield* Effect.exit(
            size === null
              ? runSession({
                  command: request.command,
                  cwd: request.cwd,
                  env: request.env,
                  log: logFile,
                  header: `--- ${request.name} started ${new Date(started).toISOString()} ---\n`,
                  flushMs,
                  onSpawned: spawned,
                })
              : runTerminalSession({
                  command: request.command,
                  cwd: request.cwd,
                  // A pty takes its environment whole, unlike a piped child: without the supervisor's own (HOME, USER,
                  // SHELL, PATH) the login shell starts with no home.
                  env: { ...definedOnly(yield* host.env), ...request.env },
                  log: logFile,
                  cols: size.cols,
                  rows: size.rows,
                  flushMs,
                  terminate: pid => terminateGroup(request.name, pid, stopGraceMs),
                  onSpawned: pty =>
                    Effect.gen(function* () {
                      terminals.set(request.name, pty)
                      yield* spawned(pty.pid)
                    }),
                }).pipe(Effect.ensuring(Effect.sync(() => terminals.delete(request.name)))),
          )
          if (Exit.isFailure(exit)) {
            if (Cause.hasInterruptsOnly(exit.cause)) return
            const failure = Cause.findErrorOption(exit.cause)
            const message = Option.match(failure, { onNone: () => 'the process could not be started', onSome: messageOf })
            const hint = Option.isSome(failure) && failure.value instanceof PtyUnavailable ? failure.value.hint : undefined
            const at = yield* Clock.currentTimeMillis
            yield* registry
              .markFinished(request.name, 'failed', null, `Could not run: ${message}`, at)
              .pipe(Effect.catch(error => warn(`could not record that ${request.name} failed to run: ${error.message}`)))
            yield* Deferred.succeed(gate, { _tag: 'Failed', message, hint }).pipe(Effect.ignore)
            return
          }
          const exitCode = exit.value
          const decision = decideRestart({
            restart: request.restart,
            exitCode,
            restarts: state.restarts,
            gaveUpNote: `Gave up after ${request.restart.maxRestarts} restarts (last exit code ${exitCode}).`,
          })
          const at = yield* Clock.currentTimeMillis
          if (decision._tag === 'Finish') {
            yield* registry
              .markFinished(request.name, decision.status, exitCode, decision.note, at)
              .pipe(Effect.catch(error => warn(`could not record that ${request.name} ended (${decision.status}): ${error.message}`)))
            return
          }
          state.restarts += 1
          yield* registry
            .markRestarting(request.name, state.restarts, at)
            .pipe(Effect.catch(error => warn(`could not record restart ${state.restarts} of ${request.name}: ${error.message}`)))
          yield* Effect.sleep(Duration.millis(restartDelayMs))
          return yield* run
        })
        return yield* run
      })

    /** Starts or reuses a record, and returns once the child runs or the reason it could not. */
    const begin = (request: StartRequest): Effect.Effect<Process, DaemonError, Env> =>
      Effect.gen(function* () {
        const at = yield* Clock.currentTimeMillis
        const existing = yield* registry.find(request.name)
        if (existing !== undefined && (existing.status === 'running' || existing.status === 'orphaned')) {
          // A name belongs to the thread that started it: returning the row to another thread would hand it a pid, a log
          // and a command it never started. The refusal names nothing of the row it protects.
          if (request.thread !== null && existing.thread !== null && request.thread !== existing.thread)
            return yield* new ProcessStartFailed({
              name: request.name,
              command: request.command,
              message: `${request.name} already runs for another thread`,
              hint: 'Give this thread’s process its own name; `mao processes list` shows what each thread already runs.',
            })
          return existing
        }
        const spec = {
          name: request.name,
          command: request.command,
          cwd: request.cwd,
          thread: request.thread,
          env: request.env,
          ports: request.ports,
          restart: request.restart,
          terminal: request.terminal !== null,
        }
        const logFile = existing?.log ?? path.join(paths.logs, `${crypto.randomUUID()}.log`)
        const stored = existing === undefined ? yield* registry.insert(crypto.randomUUID(), spec, logFile, at) : yield* registry.reuse(spec, logFile, at)
        const record = stored ?? (yield* registry.find(request.name))
        if (record === undefined)
          return yield* new ProcessStorageFailure({
            message: `the record for ${request.name} disappeared while starting it`,
            hint: 'Retry `mao processes start`; `mao processes list` shows what the supervisor holds.',
          })
        const gate = yield* Deferred.make<StartOutcome>()
        const fiber = yield* supervision(request, logFile, gate).pipe(Effect.forkScoped)
        sessions.set(request.name, fiber)
        const outcome = yield* Effect.timeoutOption(Deferred.await(gate), Duration.millis(gateTimeoutMs))
        const failed = (message: string, hint?: string): Effect.Effect<never, ProcessStartFailed> =>
          Effect.gen(function* () {
            yield* Fiber.interrupt(fiber)
            sessions.delete(request.name)
            const failedAt = yield* Clock.currentTimeMillis
            yield* registry
              .markFinished(request.name, 'failed', null, message, failedAt)
              .pipe(Effect.catch(error => warn(`could not record that ${request.name} did not start: ${error.message}`)))
            return yield* new ProcessStartFailed({
              name: request.name,
              command: request.command,
              message,
              hint: hint ?? 'Check that `cwd` exists and that the command runs in a terminal; `processes.logs` has what the shell printed.',
            })
          })
        if (Option.isNone(outcome)) return yield* failed(`the process did not start within ${gateTimeoutMs} ms`)
        if (outcome.value._tag === 'Failed') return yield* failed(outcome.value.message ?? 'the process could not be started', outcome.value.hint)
        return (yield* registry.find(request.name)) ?? record
      })

    const stop = (name: string, timeoutMs: number): Effect.Effect<Process, DaemonError, Env> =>
      Effect.gen(function* () {
        const record = yield* registry.find(name)
        if (record === undefined)
          return yield* new ProcessNotFound({
            name,
            hint: '`mao processes list` shows the processes this installation knows; `mao processes start` starts one.',
          })
        const fiber = sessions.get(name)
        if (fiber !== undefined) {
          yield* Fiber.interrupt(fiber)
          sessions.delete(name)
        } else if (record.status === 'orphaned' && record.pid !== null) {
          yield* terminateGroup(name, record.pid, timeoutMs)
        }
        const at = yield* Clock.currentTimeMillis
        const current = yield* registry.find(name)
        if (current !== undefined && (current.status === 'running' || current.status === 'orphaned'))
          return (yield* registry.markStopped(name, 'Stopped by request.', at)) ?? current
        return current ?? record
      })

    const liveTerminal = (name: string): Effect.Effect<Pty, ProcessNotFound> => {
      const pty = terminals.get(name)
      return pty === undefined
        ? Effect.fail(
            new ProcessNotFound({
              name,
              hint: 'No terminal of that name runs: `mao processes list` shows each process and whether it is a terminal; open a new terminal to type into.',
            }),
          )
        : Effect.succeed(pty)
    }

    const handle = (request: { readonly id: string; readonly op: string; readonly input: string }): Effect.Effect<unknown, DaemonError, Env> => {
      switch (request.op) {
        case 'ping':
          return Effect.map(
            Effect.all([registry.count(), registry.countRunning()], { concurrency: 'unbounded' }),
            ([total, running]) =>
              ({
                pid: host.pid,
                protocol: supervisorProtocol,
                startedAt,
                home: paths.home,
                processes: total,
                running,
              }) satisfies PingInfo,
          )
        case 'list':
          return registry.list()
        case 'get':
          return decodeInput(Schema.Struct({ name: Schema.String }), request.input).pipe(
            Effect.flatMap(input =>
              Effect.flatMap(registry.find(input.name), record =>
                record === undefined
                  ? Effect.fail(new ProcessNotFound({ name: input.name, hint: '`mao processes list` shows the processes this installation knows.' }))
                  : Effect.succeed(record),
              ),
            ),
          )
        case 'start':
          return decodeInput(startRequest, request.input).pipe(Effect.flatMap(input => mutations.withPermit(begin(input))))
        case 'stop':
          return decodeInput(Schema.Struct({ name: Schema.String, timeoutMs: Schema.Int }), request.input).pipe(
            Effect.flatMap(input => mutations.withPermit(stop(input.name, input.timeoutMs))),
          )
        case 'restart':
          return decodeInput(Schema.Struct({ name: Schema.String, timeoutMs: Schema.Int }), request.input).pipe(
            Effect.flatMap(input =>
              mutations.withPermit(
                Effect.gen(function* () {
                  const stopped = yield* stop(input.name, input.timeoutMs)
                  return yield* begin({
                    name: stopped.name,
                    command: stopped.command,
                    cwd: stopped.cwd,
                    thread: stopped.thread,
                    env: stopped.env,
                    ports: stopped.ports,
                    restart: stopped.restart,
                    terminal: stopped.terminal ? { cols: 80, rows: 24 } : null,
                  })
                }),
              ),
            ),
          )
        // Keys and sizes skip the mutation lock: a start that waits on its child must not delay typing in another terminal.
        case 'input':
          return decodeInput(InputRequest, request.input).pipe(
            Effect.flatMap(input =>
              Effect.flatMap(liveTerminal(input.name), pty =>
                Effect.sync(() => {
                  pty.write(input.data)
                  return {}
                }),
              ),
            ),
          )
        case 'resize':
          return decodeInput(ResizeRequest, request.input).pipe(
            Effect.flatMap(input =>
              Effect.flatMap(liveTerminal(input.name), pty =>
                Effect.sync(() => {
                  pty.resize(input.size)
                  return {}
                }),
              ),
            ),
          )
        case 'shutdown':
          return decodeInput(Schema.Struct({}), request.input).pipe(
            Effect.flatMap(() =>
              mutations.withPermit(
                Effect.gen(function* () {
                  const records = yield* registry.list()
                  const active = records.filter(record => record.status === 'running' || record.status === 'orphaned')
                  yield* Effect.forEach(active, record => stop(record.name, stopGraceMs).pipe(Effect.ignore), { concurrency: 2, discard: true })
                  return { stopped: active.map(record => record.name) }
                }),
              ),
            ),
          )
        default:
          return Effect.fail(
            new ProcessRequestInvalid({
              message: `unknown supervisor operation ${request.op}`,
              hint: 'The plugin and the running supervisor are different versions. Run `mao processes shutdown`, then retry.',
            }),
          )
      }
    }

    const respond = (request: { readonly id: string; readonly op: string; readonly input: string }) =>
      Effect.gen(function* () {
        const outcome = yield* Effect.exit(handle(request))
        if (Exit.isSuccess(outcome)) return { id: request.id, ok: true, value: JSON.stringify(outcome.value) }
        const error = Option.getOrElse(
          Cause.findErrorOption(outcome.cause),
          () =>
            new ProcessStorageFailure({
              message: 'the supervisor failed without a typed error',
              hint: 'Retry; `supervisor.log` under NOTRECODE_HOME/processes has the details.',
            }),
        )
        return { id: request.id, ok: false, error: encodeError(error) }
      })

    /** The answer to a request nobody could decode: the caller is already waiting on a file only this can write. */
    const undecodable = (id: string) =>
      new ProcessRequestInvalid({
        message: `the control request ${id} is not one this supervisor can read`,
        hint: 'The plugin and the running supervisor are different versions, or something else wrote into the control directory. Run `mao processes shutdown`, then retry: the next call starts a supervisor from the current plugin.',
      })

    /**
     * Writes one answer into the control directory. A write that fails has nowhere else to go — the caller is waiting on
     * this file — so it is logged with the request it belongs to instead of vanishing.
     */
    const answer = (id: string, body: WireResponse) =>
      control
        .writeAtomic(paths.pendingResponse(id), paths.response(id), JSON.stringify(body))
        .pipe(Effect.catch(error => warn(`could not write the answer to request ${id}: ${error.message}`)))

    const handleFile = (entry: string) =>
      Effect.gen(function* () {
        const id = entry.slice(0, -'.req'.length)
        const text = yield* fs.readFileString(paths.request(id)).pipe(Effect.orElseSucceed((): string | undefined => undefined))
        if (text === undefined) return
        const decoded = yield* Effect.exit(decodeInput(WireRequest, text))
        if (Exit.isFailure(decoded)) {
          // Answered, not dropped: the caller fails now, with the reason, instead of at its own deadline.
          const invalid = Option.getOrElse(Cause.findErrorOption(decoded.cause), () => undecodable(id))
          yield* answer(id, { id, ok: false, error: encodeError(invalid) })
          yield* fs.remove(paths.request(id), { force: true }).pipe(Effect.ignore)
          return
        }
        const request = decoded.value
        const response = yield* respond(request)
        yield* answer(id, response)
        yield* fs.remove(paths.request(id), { force: true }).pipe(Effect.ignore)
        // Only after the answer is on disk: completing the deferred stops the poll loop this request runs in.
        if (request.op === 'shutdown') yield* Deferred.succeed(shutdown, undefined)
      })

    /**
     * One poll's view of the control directory. A read failure is only transient while the installation exists: with
     * the home gone nobody can ask this supervisor anything anymore, so it stops instead of polling a hole forever.
     */
    const controlEntries: Effect.Effect<ReadonlyArray<string>, never, Env> = Effect.gen(function* () {
      const entries = yield* fs.readDirectory(paths.control).pipe(Effect.option)
      if (Option.isSome(entries)) return entries.value
      if (!(yield* fs.exists(paths.root).pipe(Effect.orElseSucceed(() => false)))) {
        // No log line either: the file it would write lives under the directory that is gone.
        yield* Deferred.succeed(shutdown, undefined)
        return []
      }
      yield* makeDirs(fs, paths).pipe(Effect.ignore)
      yield* log(`recreated the missing control directory ${paths.control}`).pipe(Effect.ignore)
      return []
    })

    const poll: Effect.Effect<void, never, Env> = Effect.gen(function* () {
      const entries = yield* controlEntries
      const requests = entries.filter(entry => entry.endsWith('.req')).sort()
      yield* Effect.forEach(requests, handleFile, { concurrency: 4, discard: true })
      const at = yield* Clock.currentTimeMillis
      const swept = yield* Ref.get(lastSweep)
      if (at - swept > sweepEveryMs) {
        yield* Ref.set(lastSweep, at)
        yield* sweepControl(fs, paths, entries, at)
        // Another supervisor claimed the slot, or the lock vanished under us: never keep serving in the dark.
        const owner = yield* control.lockedPid
        if (owner !== host.pid) {
          yield* log(`supervisor.lock belongs to ${owner ?? 'nobody'}, not ${host.pid}: stopping`).pipe(Effect.ignore)
          yield* Deferred.succeed(shutdown, undefined)
        }
      }
      yield* Effect.sleep(Duration.millis(pollMs))
    })

    const cleanup = Effect.gen(function* () {
      yield* Effect.forEach([...sessions.values()], fiber => Fiber.interrupt(fiber), { concurrency: 'unbounded', discard: true })
      const registered = yield* control.registration
      if (registered === undefined || registered.pid === host.pid) yield* fs.remove(paths.registration, { force: true }).pipe(Effect.ignore)
      yield* log('supervisor stopped')
    })
    yield* Effect.addFinalizer(() => cleanup)

    const build = yield* supervisorBuild
    yield* control.writeAtomic(
      `${paths.registration}.tmp`,
      paths.registration,
      JSON.stringify({ pid: host.pid, protocol: supervisorProtocol, build, startedAt, home: paths.home }),
    )
    yield* log(`supervisor started pid=${host.pid} protocol=${supervisorProtocol} build=${build} home=${paths.home}`)
    yield* Effect.raceFirst(Effect.forever(poll), Deferred.await(shutdown))
  }).pipe(Effect.withSpan('processes supervise'))

/** The supervisor's only flag: `--home <NOTRECODE_HOME>`. */
const homeFlag = (argv: ReadonlyArray<string>): string | undefined => {
  const index = argv.indexOf('--home')
  return index === -1 ? undefined : argv[index + 1]
}

const program = Effect.gen(function* () {
  const base = yield* Layer.build(NodeServices.layer)
  const home = homeFlag(yield* Context.get(base, Stdio.Stdio).args)
  if (home === undefined)
    return yield* Effect.fail(
      new SupervisorStartFailed({
        message: 'usage: processes supervisor --home <NOTRECODE_HOME>',
        hint: 'The supervisor serves one installation. Start it through `processes.start` (which passes the home for you), or add `--home` with the NOTRECODE_HOME directory to serve.',
      }),
    )
  const fs = Context.get(base, FileSystem.FileSystem)
  const path = Context.get(base, Path.Path)
  // A supervisor per home: `mao supervisor <home>` says which one in `ps`, `top` and a desktop monitor, where the raw
  // `__supervisor --home` argv names nothing a person reads.
  titleProcess(`mao supervisor ${path.basename(home)}`)
  const paths = processPaths(path, home)
  yield* makeDirs(fs, paths)
  const control = supervisorControl(fs, paths)
  const ownership = yield* claimLock(fs, paths, control)
  if (ownership === 'busy') return
  yield* Effect.addFinalizer(() => releaseLock(fs, paths, control))
  const sqlite = yield* Layer.build(SqlitePlatform.open({ filename: paths.database }))
  const registry = makeRegistry(Context.get(sqlite, SqlClient.SqlClient))
  const supervising = supervisorProgram(paths, registry, control).pipe(Effect.provide(base), Effect.provide(sqlite))
  // A supervisor a test run started goes with that run, even one killed before its finalizers ran (`testOwnerLoss`).
  return yield* Option.match(yield* testOwnerLoss, { onNone: () => supervising, onSome: loss => Effect.raceFirst(supervising, loss) })
})

/**
 * The supervisor for `--home <NOTRECODE_HOME>`, run to completion. The direct entry below starts it from a source checkout;
 * `mao __supervisor` starts the same Effect from inside a compiled binary, which cannot spawn the `.ts` entry.
 */
export const runSupervisor = (): void => NodeRuntime.runMain({})(Effect.scoped(program))

// `node …/supervisor/daemon.ts --home <home>`. A compiled binary's argv[1] is its `$bunfs` entry, never this file, so the
// import that `mao __supervisor` does stays side-effect free. Started this way the file is the entry, so it claims the
// process's name before `program` titles it; `mao __supervisor` claimed already, in `main.ts`.
if (globalThis.process?.argv[1]?.endsWith('daemon.ts') === true) {
  claimProcessName()
  runSupervisor()
}
