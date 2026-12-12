import { Host, titleProcess } from '@maocode/host'
import { Cause, Config, Deferred, Effect, FileSystem, Option, Path, Queue, Ref, type Scope, Stream } from 'effect'
import { cliErrors, type CliFailure } from '../errors.ts'
import { Output, type OutputShape } from '../output.ts'
import { projectPath } from '../project.ts'
import { type ReplLoopOptions, type ReplOptions, replLoop } from '../repl-loop.ts'
import type { CliRequirements } from '../runtime.ts'
import type { ReplCalls } from '../turn.ts'
import { installationHomeOf } from '@maocode/runtime-contracts/cli-settings'
import { asksOtherBoot, readSharedServerSetting, sharedServerMode } from './setting.ts'
import type { ReplBackend } from './thin-repl-attach.ts'

/**
 * `mao`, `mao -c` and `mao -p` as a thin client (plans/03-harness.md "Shared kernel for terminal sessions", chunk E3): the
 * REPL loop over a transport connection to the shared server, one connection per project it touches. No `@maocode/runtime`
 * and no `../runtime.ts` import, so a terminal never boots a kernel; `false` means the caller runs the in-process REPL,
 * exactly as before.
 */

/** The in-process runtime `commands/repl.ts` hands a loop (`inProcessRepl`), as far as this module reads it. */
interface InProcessRepl {
  readonly calls: ReplCalls
  readonly slashFallback: (words: ReadonlyArray<string>) => Effect.Effect<void, never, CliRequirements>
  readonly runGenerated: ReplLoopOptions['runGenerated']
  readonly start: Effect.Effect<void>
  readonly failed: Effect.Effect<void, CliFailure>
  readonly leave: Effect.Effect<void>
}

/**
 * The REPL over the shared server. `false` means there is none to attach to (`off`, no daemon under `attach`, one that could
 * not be opened): the caller then runs the in-process REPL, which is the documented fallback for every failure (§2.1).
 */
export const runThinRepl = (options: {
  readonly repl: ReplOptions
  /** This installation's runtime behind the loop (`commands/repl.ts` `inProcessRepl`), when no shared server attaches. */
  readonly inProcess: Effect.Effect<InProcessRepl, CliFailure, Scope.Scope | CliRequirements>
}): Effect.Effect<boolean, CliFailure, CliRequirements> =>
  Effect.gen(function* () {
    // A REPL attached to the daemon is still the terminal someone typed into: `mao repl` in a process list, not `mao`.
    titleProcess('mao repl')
    const out = yield* Output
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const host = yield* Host
    // The environment a terminal hands the daemon: this process's, with the variables the Config service resolved on top,
    // so a caller that provides a different layout (a test) reaches its own home instead of the machine's (§2.2).
    const configuredHome = yield* Config.option(Config.String('NOTRECODE_HOME'))
    const configuredUserHome = yield* Config.option(Config.String('HOME'))
    const configuredMode = yield* Config.option(Config.String('NOTRECODE_SHARED_SERVER'))
    const hostEnvironment = yield* host.env
    const env = { ...hostEnvironment }
    if (Option.isSome(configuredHome)) env.NOTRECODE_HOME = configuredHome.value
    if (Option.isSome(configuredUserHome)) env.HOME = configuredUserHome.value
    if (yield* asksOtherBoot) return false
    // `NOTRECODE_SHARED_SERVER` (from the Config service, so a provided one wins), then `cli.sharedServer` from the
    // installation's config.json, then `auto` (§2.1).
    const fromFile = yield* readSharedServerSetting({ env }).pipe(Effect.orElseSucceed(() => 'auto' as const))
    const mode = sharedServerMode({ env: Option.getOrUndefined(configuredMode), file: fromFile })
    if (mode === 'off') return false
    const cwd = yield* projectPath.pipe(Effect.mapError(cliErrors.renderError))
    const resolved = yield* fs.realPath(cwd).pipe(Effect.option)
    if (Option.isNone(resolved)) return false
    const home = installationHomeOf({ env, path }) ?? cwd

    return yield* Effect.scoped(
      Effect.gen(function* () {
        const backend = yield* Deferred.make<ReplBackend, CliFailure>()
        const close = yield* Ref.make<Effect.Effect<void>>(Effect.void)
        // What the attach says while the prompt is up (a fallback warning, the daemon's start) is printed above the line
        // being edited, never over it.
        const notices = yield* Queue.unbounded<string>()
        const offer = (text: string) => Effect.asVoid(Queue.offer(notices, text))
        const noticeOutput: OutputShape = {
          write: offer,
          line: text => offer(`${text ?? ''}\n`),
          status: text => offer(`${text ?? ''}\n`),
          diagnostic: offer,
        }
        // Attached or in-process, the backend resolves behind a prompt that is already drawn.
        yield* Effect.gen(function* () {
          const thin = yield* Effect.uninterruptibleMask(restore =>
            Effect.tap(
              restore(
                Effect.flatMap(
                  Effect.promise(() => import('./thin-repl-attach.ts')),
                  module => module.attachThin({ env, mode, project: resolved.value, out }),
                ).pipe(Effect.provideService(Output, noticeOutput)),
              ),
              attached => (Option.isSome(attached) ? Ref.set(close, attached.value.close) : Effect.void),
            ),
          )
          if (Option.isSome(thin)) return yield* Deferred.succeed(backend, thin.value)
          const repl = yield* options.inProcess
          yield* Ref.set(close, repl.leave)
          yield* repl.start
          return yield* Deferred.succeed(backend, {
            calls: repl.calls,
            slashFallback: repl.slashFallback,
            runGenerated: repl.runGenerated,
            close: repl.leave,
            failed: repl.failed,
          })
        }).pipe(
          Effect.onError(cause => (Cause.hasInterruptsOnly(cause) ? Deferred.interrupt(backend) : Deferred.failCause(backend, cause))),
          Effect.withSpan('repl attach'),
          Effect.forkScoped,
        )
        const ready = Deferred.await(backend)
        const calls: ReplCalls = {
          invoke: (operation, input) => Effect.flatMap(ready, current => current.calls.invoke(operation, input)),
          stream: (operation, input) => Stream.flatMap(Stream.fromEffect(ready), current => current.calls.stream(operation, input)),
          invokeEncoded: (operationId, input) => Effect.flatMap(ready, current => current.calls.invokeEncoded(operationId, input)),
          streamEncoded: (operationId, input) => Stream.flatMap(Stream.fromEffect(ready), current => current.calls.streamEncoded(operationId, input)),
        }
        const loop = replLoop({
          calls,
          home,
          project: resolved.value,
          options: options.repl,
          notices,
          slashFallback: words =>
            Effect.flatMap(ready, current => current.slashFallback(words)).pipe(
              Effect.catch(error => out.status(`error: ${error.message}\nhint: ${error.hint}`)),
            ),
          runGenerated: call => Effect.flatMap(ready, current => current.runGenerated(call)),
          onThread: opened => Effect.flatMap(ready, current => current.onThread?.(opened) ?? Effect.void).pipe(Effect.ignore),
          onProjectSwitch: target =>
            Effect.flatMap(ready, current =>
              current.onProjectSwitch === undefined
                ? Effect.as(
                    out.status(`[this REPL runs in-process on ${resolved.value}: start it with cli.sharedServer auto to switch projects]`),
                    Option.none<string>(),
                  )
                : current.onProjectSwitch(target),
            ).pipe(Effect.orElseSucceed(() => Option.none<string>())),
          onDetach: Effect.flatMap(ready, current => current.onDetach ?? Effect.succeed(false)).pipe(Effect.orElseSucceed(() => false)),
        }).pipe(Effect.ensuring(Effect.flatten(Ref.get(close))))
        const failed = Effect.flatMap(ready, current => current.failed)
        yield* Effect.raceFirst(loop, failed)
        return true
      }),
    )
  }).pipe(Effect.mapError(cliErrors.renderError))
