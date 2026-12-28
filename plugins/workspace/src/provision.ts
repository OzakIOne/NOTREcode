import { LaunchPriority } from '@notrecode/host'
import { Duration, Effect, Exit, Option, Stream, type PlatformError } from 'effect'
import type { ChildProcessSpawner } from 'effect/process'
import { WorkspaceSetupFailed } from './contracts.ts'

/** The tail of a setup command's output is what the error carries: the end says why it failed. */
const maxOutputBytes = 8 * 1024

interface Output {
  chunks: Array<Uint8Array>
  kept: number
}

const output = (): Output => ({ chunks: [], kept: 0 })

const push = (buffer: Output, chunk: Uint8Array): void => {
  buffer.chunks.push(chunk)
  buffer.kept += chunk.length
  while (buffer.chunks.length > 1 && buffer.kept - (buffer.chunks[0]?.length ?? 0) >= maxOutputBytes) {
    const first = buffer.chunks.shift()
    buffer.kept -= first?.length ?? 0
  }
}

const text = (buffer: Output): string => {
  const decoder = new TextDecoder()
  const all = new Uint8Array(buffer.kept)
  let offset = 0
  for (const chunk of buffer.chunks) {
    all.set(chunk, offset)
    offset += chunk.length
  }
  const excess = Math.max(0, buffer.kept - maxOutputBytes)
  const decoded = decoder.decode(all.subarray(excess))
  return excess > 0 ? decoded.replace(/^\uFFFD+/u, '') : decoded
}

export interface SetupOptions {
  /** Provided by the entry point once (`NodeServices.layer`); closed over so contributions need no extra service. */
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly thread: string
  readonly commands: ReadonlyArray<string>
  readonly cwd: string
  /** Recipe environment: slot, workspace path, ports and the recipe's own variables. */
  readonly environment: Readonly<Record<string, string>>
  /** A command still running after this long is killed with its group. */
  readonly timeoutMs: number
  /** Nobody waits for it: the commands yield to every app and agent that wants the machine. */
  readonly background?: boolean | undefined
}

/**
 * Runs the recipe's setup commands in order, in the new workspace, through `/bin/sh`. The first failure stops the run:
 * the caller discards the workspace, so a half-provisioned checkout never reaches the caller. Output is bounded to its
 * tail and travels in the error.
 */
export const runSetupCommands = (options: SetupOptions): Effect.Effect<void, WorkspaceSetupFailed> =>
  Effect.gen(function* () {
    const { spawner } = options
    const failure = (command: string, exitCode: number, output: string, hint: string) =>
      new WorkspaceSetupFailed({ thread: options.thread, command, exitCode, output, hint })

    const run = (command: string) =>
      Effect.gen(function* () {
        const buffer = output()
        const drain = (stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>) =>
          Stream.runForEach(stream, chunk => Effect.sync(() => push(buffer, chunk)))
        const outcome = yield* Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* spawner.spawn(
              yield* LaunchPriority.launchScript({
                priority: options.background === true ? LaunchPriority.default : null,
                script: command,
                options: { cwd: options.cwd, env: options.environment, extendEnv: true, stdin: 'ignore', forceKillAfter: '2 seconds' },
              }),
            )
            const [exitCode] = yield* Effect.all([handle.exitCode, drain(handle.all)], { concurrency: 'unbounded' })

            return Number(exitCode)
          }),
        ).pipe(Effect.timeoutOption(Duration.millis(options.timeoutMs)), Effect.exit)
        if (Exit.isFailure(outcome)) {
          return yield* failure(
            command,
            -1,
            text(buffer),
            'The command could not start; check that the workspace exists and that the tools it needs are installed and on PATH.',
          )
        }
        if (Option.isNone(outcome.value)) {
          return yield* failure(
            command,
            -1,
            text(buffer),
            `The command did not finish within ${options.timeoutMs} ms; raise the plugin's setupTimeoutMs or run it in a terminal to see what it waits on.`,
          )
        }
        const exitCode = outcome.value.value
        if (exitCode !== 0) {
          return yield* failure(
            command,
            exitCode,
            text(buffer),
            'Fix the command or the project state it depends on; the workspace was discarded, so retrying workspaces.create starts clean.',
          )
        }
      })

    yield* Effect.forEach(options.commands, run, { concurrency: 1, discard: true })
  }).pipe(Effect.withSpan('workspace setup'))
