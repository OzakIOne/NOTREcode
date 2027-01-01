import { ExternalAgentFailure } from '@notrecode/agent-runtime-contracts/turn'
import { Host } from '@notrecode/host'
import { Deferred, Effect, Option, Queue, Record, Stream, type Cause } from 'effect'
import type { CodexAppServerOptions } from '../protocol-codex-app-server.ts'
import type { KeeperOptions } from '../process.ts'
import { KeeperClient } from './client.ts'
import { KeeperTurns } from './turns.ts'

/** The keeper owns stdin and the complete JSON-RPC transcript. A successor reads from line one. */
export const keptCodex = Effect.fn('codex keeper attach')(function* (options: CodexAppServerOptions, keeper: KeeperOptions) {
  const { home, runId } = keeper
  const owner = { keeperId: runId, runId }
  KeeperTurns.hold(owner)
  yield* Effect.addFinalizer(() => Effect.sync(() => KeeperTurns.release(owner)))
  const lines = yield* Queue.unbounded<string, Cause.Done>()
  const ended = yield* Deferred.make<number>()
  const errors = yield* Deferred.make<string>()
  const stderr = Stream.fromEffect(Deferred.await(errors).pipe(Effect.map(text => new TextEncoder().encode(text))))
  const closed = Effect.andThen(Queue.end(lines), Deferred.succeed(ended, -1))
  const spool = keeper.spooled
  if (spool) {
    yield* Queue.offerAll(
      lines,
      spool.lines.map(line => line.text),
    )
    yield* Deferred.succeed(errors, spool.exit?.stderr ?? '')
    yield* Deferred.succeed(ended, spool.exit?.exitCode ?? -1)
    yield* Queue.end(lines)
    return { pid: null, lines: Stream.fromQueue(lines), stderr, kill: Effect.void, write: (_: string) => Effect.void, exitCode: Deferred.await(ended) }
  }
  const host = yield* Host
  const env = Record.getSomes(Record.map({ ...(yield* host.env), ...options.environment, PWD: options.cwd }, value => Option.fromNullishOr(value)))
  const record =
    keeper.existing ??
    (yield* KeeperClient.start(options.spawner, {
      home,
      runId,
      session: null,
      binary: options.binary,
      args: [...(options.extraArgs ?? []), 'app-server'],
      launchPriority: options.launchPriority ?? null,
      cwd: options.cwd,
      env,
      owner: { home, pid: host.pid },
      attachTimeoutMs: keeper.attachTimeoutMs,
      listenTimeoutMs: keeper.attachTimeoutMs,
      program: keeper.program,
      cleanup: [...keeper.cleanup],
      account: keeper.account,
      ...(options.mcp === undefined ? {} : { mcp: options.mcp }),
    }))
  const ready = yield* Deferred.make<{ kill: Effect.Effect<void>; write: (text: string) => Effect.Effect<void> }, ExternalAgentFailure>()
  const pid = yield* Deferred.make<number | null>()
  yield* Effect.forkScoped(
    KeeperClient.attach({
      record,
      authorize:
        keeper.existing === undefined
          ? (keeper.authorize ?? Effect.void)
          : Effect.fail(
              new ExternalAgentFailure({
                message: 'The previous Codex keeper never launched its CLI.',
                hint: 'Retry the turn to start a new session.',
              }),
            ),
      launch: { input: null, end: false },
      lostMs: keeper.lostMs,
      onAttached: child => Deferred.succeed(pid, child.childPid).pipe(Effect.asVoid),
      onConnected: controls => Deferred.succeed(ready, controls).pipe(Effect.asVoid),
      onLine: line => Queue.offer(lines, line.text).pipe(Effect.asVoid),
    }).pipe(
      Effect.tap(result => Effect.andThen(Deferred.succeed(errors, result.stderr), Deferred.succeed(ended, result.exitCode ?? -1))),
      Effect.ensuring(
        Effect.gen(function* () {
          yield* Deferred.succeed(pid, null)
          yield* Deferred.succeed(errors, '')
          yield* closed
          yield* Deferred.fail(
            ready,
            new ExternalAgentFailure({
              message: 'The Codex keeper stopped before attaching.',
              hint: 'Check the run log before retrying the turn.',
            }),
          )
        }),
      ),
    ),
  )
  const controls = yield* Deferred.await(ready)
  const kill = yield* Effect.cached(
    Effect.gen(function* () {
      if (KeeperTurns.keepAlive(runId, runId) || (keeper.takenOver && (yield* keeper.takenOver))) return
      yield* controls.kill
    }),
  )
  yield* Effect.addFinalizer(() => kill)

  return { pid: yield* Deferred.await(pid), lines: Stream.fromQueue(lines), stderr, kill, write: controls.write, exitCode: Deferred.await(ended) }
})
