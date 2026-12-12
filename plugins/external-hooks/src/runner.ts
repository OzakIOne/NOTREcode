import { Duration, Effect, Option, PlatformError, Schema, Stream } from 'effect'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'
import { HookOutput } from './format.ts'

/** What one hook command did. `exitCode: null` with `timedOut` when it ran past its timeout (it is killed). */
export interface HookRun {
  readonly exitCode: number | null
  readonly timedOut: boolean
  readonly stdout: string
  readonly stderr: string
  /** The JSON a hook printed on stdout when it exited 0, decoded as Claude Code's hook output. */
  readonly output: Option.Option<HookOutput>
  readonly failure?: string
}

const maxStdout = 64 * 1024
const maxStderr = 16 * 1024

const decodeOutput = Schema.decodeUnknownOption(Schema.fromJsonString(HookOutput))

const collect = (stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>, limit: number) =>
  stream.pipe(
    Stream.decodeText(),
    Stream.runFold(
      () => '',
      (text, chunk) => (text.length >= limit ? text : `${text}${chunk}`.slice(0, limit)),
    ),
  )

/**
 * Runs one hook the way Claude Code does: `/bin/sh -c <command>` in the project directory, the event JSON on stdin,
 * `CLAUDE_PROJECT_DIR` set, killed (with its process group) after the timeout. Never fails: a hook that cannot start is a
 * non-blocking error the caller logs, as in Claude Code.
 */
export const runHook = (options: {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly command: string
  readonly cwd: string
  readonly payload: Schema.Json
  readonly timeoutMs: number
  readonly environment?: Readonly<Record<string, string>>
}): Effect.Effect<HookRun> =>
  Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* options.spawner.spawn(
        ChildProcess.make(options.command, {
          cwd: options.cwd,
          shell: true,
          env: { CLAUDE_PROJECT_DIR: options.cwd, NOTRECODE_HOOK: '1', ...options.environment },
          extendEnv: true,
          stdin: 'pipe',
          stdout: 'pipe',
          stderr: 'pipe',
          forceKillAfter: '1 second',
        }),
      )
      // A hook that never reads its input closes stdin early; that is not a failure.
      yield* Stream.run(Stream.make(new TextEncoder().encode(JSON.stringify(options.payload))), handle.stdin).pipe(
        Effect.catchIf(PlatformError.isPlatformError, () => Effect.void),
      )
      const finished = Effect.all([handle.exitCode, collect(handle.stdout, maxStdout), collect(handle.stderr, maxStderr)], { concurrency: 'unbounded' })
      const outcome = yield* Effect.timeoutOption(finished, Duration.millis(options.timeoutMs))
      if (Option.isNone(outcome)) return { exitCode: null, timedOut: true, stdout: '', stderr: '', output: Option.none() } satisfies HookRun
      const [exitCode, stdout, stderr] = outcome.value
      const code = Number(exitCode)
      const trimmed = stdout.trim()
      return {
        exitCode: code,
        timedOut: false,
        stdout,
        stderr,
        output: code === 0 && trimmed.startsWith('{') ? decodeOutput(trimmed) : Option.none(),
      } satisfies HookRun
    }),
  ).pipe(
    Effect.catch(error => Effect.succeed<HookRun>({ exitCode: null, timedOut: false, stdout: '', stderr: '', output: Option.none(), failure: error.message })),
    Effect.withSpan('hook run'),
  )
