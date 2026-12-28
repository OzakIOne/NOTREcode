/* oxlint-disable antislop/no-export-bag -- one seam: the line reader, the one program and the whole-program run are read together by the exchange and by prepare. */
import { ApprovedCommandFailure } from './contracts.ts'
import { makeLinePump } from './protocol.ts'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Deferred, Duration, Effect, Queue, Ref, Scope, Stream } from 'effect'

/**
 * One program this plugin starts and talks to over its input and output: ssh to a machine, or the approval window on the
 * Mac. Both live in the caller's scope, so an interruption — or the plugin being unloaded — ends them: nothing stays
 * running.
 */

/** The end of what a program wrote: a line, the end of its output, or a line over 64 KiB. */
export type Line = { readonly _tag: 'Line'; readonly text: string } | { readonly _tag: 'End' } | { readonly _tag: 'TooLong' }

export interface PipedProgram {
  /** The next thing the program wrote. `End` comes once, after its last line. */
  readonly read: Effect.Effect<Line>
  /** Writes one line, its newline included. */
  readonly write: (text: string) => Effect.Effect<void>
  /** What the program wrote on stderr, its last 4 KiB: the words a person needs when it fails. */
  readonly stderr: Effect.Effect<string>
  /** Resolves when the program's output ends or the program exits, so a caller waiting on one side hears it end. */
  readonly ended: Effect.Effect<void>
}

const stderrTailBytes = 4 * 1024
const forceKillAfter = '1 second'

export interface PipedProgramInput {
  readonly program: string
  readonly args: ReadonlyArray<string>
  readonly what: string
  readonly hint: string
  /** How long stderr may stay open after the program ended before its kept text is returned. Default 1000 ms. */
  readonly stderrWaitMs?: number | undefined
}

export const pipedProgram: (
  input: PipedProgramInput,
) => Effect.Effect<PipedProgram, ApprovedCommandFailure, Scope.Scope | ChildProcessSpawner.ChildProcessSpawner> = Effect.fn('approved-command piped program')(
  function* (input) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner
      .spawn(
        ChildProcess.make(input.program, [...input.args], {
          stdin: 'pipe',
          stdout: 'pipe',
          stderr: 'pipe',
          forceKillAfter,
        }),
      )
      .pipe(
        Effect.mapError(
          error =>
            new ApprovedCommandFailure({
              message: `${input.what} did not start (${input.program}): ${error.message}`,
              hint: input.hint,
            }),
        ),
      )

    const outgoing = yield* Queue.unbounded<Uint8Array>()
    const incoming = yield* Queue.unbounded<Line>()
    const tail = yield* Ref.make('')
    const ended = yield* Deferred.make<void>()
    const stderrDone = yield* Deferred.make<void>()
    const encoder = new TextEncoder()
    const pump = makeLinePump()
    const stopped = { tooLong: false }
    const decoder = new TextDecoder()

    // One writer for the program's whole life: a Sink run twice would close its input after the first run.
    yield* Stream.fromQueue(outgoing).pipe(
      Stream.run(handle.stdin),
      Effect.catchCause(() => Effect.void),
      Effect.forkScoped,
    )

    yield* handle.stdout.pipe(
      Stream.runForEach(chunk =>
        Effect.gen(function* () {
          if (stopped.tooLong) return
          for (const text of pump.push(chunk)) yield* Queue.offer(incoming, { _tag: 'Line', text })
          if (pump.tooLong()) {
            stopped.tooLong = true
            yield* Queue.offer(incoming, { _tag: 'TooLong' })
          }
        }),
      ),
      Effect.ensuring(
        Effect.gen(function* () {
          yield* Queue.offer(incoming, { _tag: 'End' })
          yield* Deferred.succeed(ended, undefined)
        }),
      ),
      Effect.forkScoped,
    )

    yield* handle.exitCode.pipe(Effect.ensuring(Deferred.succeed(ended, undefined)), Effect.ignore, Effect.forkScoped)

    yield* handle.stderr.pipe(
      Stream.runForEach(chunk => Ref.update(tail, kept => keepTail(`${kept}${decoder.decode(chunk)}`, stderrTailBytes).text)),
      Effect.catchCause(() => Effect.void),
      Effect.ensuring(Deferred.succeed(stderrDone, undefined)),
      Effect.forkScoped,
    )

    const stderrWaitMs = input.stderrWaitMs ?? 1_000
    const readStderr = Effect.gen(function* () {
      const finished = yield* Effect.race(Deferred.await(stderrDone).pipe(Effect.as(true)), Deferred.await(ended).pipe(Effect.as(false)))
      if (!finished) yield* Deferred.await(stderrDone).pipe(Effect.timeoutOption(Duration.millis(stderrWaitMs)), Effect.asVoid)

      return yield* Ref.get(tail)
    })

    return {
      read: Queue.take(incoming),
      write: text => Queue.offer(outgoing, encoder.encode(`${text}\n`)).pipe(Effect.asVoid),
      stderr: readStderr,
      ended: Deferred.await(ended),
    }
  },
)

/**
 * Keeps the last `limit` bytes of a program's output. Trimming happens only once something is over, so short output
 * costs nothing.
 */
export const keepTail = (text: string, limit: number) => {
  const encoder = new TextEncoder()
  if (encoder.encode(text).length <= limit) return { text, dropped: false }
  // The smallest start whose rest fits, found by search, always at a character boundary: no character is cut in half.
  let low = 0
  let high = text.length
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (encoder.encode(text.slice(middle)).length <= limit) high = middle
    else low = middle + 1
  }
  return { text: text.slice(low), dropped: true }
}

export interface ProgramOutcome {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

/**
 * One program, run to its end, with what it printed. `stdin` carries a file's bytes to `cat > file` on the other side of
 * an ssh, so a file never travels on a command line. It lives in the caller's scope, so an interruption ends it.
 */
export const runOnce = (input: {
  readonly program: string
  readonly args: ReadonlyArray<string>
  readonly env?: Readonly<Record<string, string>> | undefined
  readonly cwd?: string | undefined
  readonly stdin?: Uint8Array | undefined
  readonly timeoutMs: number
  readonly what: string
  readonly hint: string
}): Effect.Effect<ProgramOutcome, ApprovedCommandFailure, Scope.Scope | ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner
        .spawn(
          ChildProcess.make(input.program, [...input.args], {
            ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
            ...(input.env === undefined ? {} : { env: input.env, extendEnv: true }),
            stdin: input.stdin === undefined ? 'ignore' : 'pipe',
            stdout: 'pipe',
            stderr: 'pipe',
            forceKillAfter,
          }),
        )
        .pipe(
          Effect.mapError(
            error =>
              new ApprovedCommandFailure({
                message: `${input.what}: ${input.program} did not start: ${error.message}`,
                hint: input.hint,
              }),
          ),
        )
      if (input.stdin !== undefined) yield* Effect.forkScoped(Stream.run(Stream.make(input.stdin), handle.stdin).pipe(Effect.ignore))
      const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
        concurrency: 'unbounded',
      })
      const exitCode = yield* handle.exitCode

      return { stdout, stderr, exitCode: Number(exitCode) }
    }),
  ).pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(input.timeoutMs),
      orElse: () =>
        Effect.fail(
          new ApprovedCommandFailure({
            message: `${input.what} timed out after ${Math.round(input.timeoutMs / 1000)} seconds`,
            hint: input.hint,
          }),
        ),
    }),
    // What the process itself answered with (a closed pipe, no exit status) is one more way it failed, in the same words.
    Effect.mapError(error =>
      error instanceof ApprovedCommandFailure
        ? error
        : new ApprovedCommandFailure({ message: `${input.what}: ${input.program} stopped: ${error.message}`, hint: input.hint }),
    ),
  )
