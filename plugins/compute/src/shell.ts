import { Duration, Effect, Redacted, Stream } from 'effect'
import { ChildProcess } from 'effect/process'
import { ComputeFailure } from './contracts.ts'

/** One POSIX shell word: single-quoted, with embedded quotes closed and escaped. */
const quote = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`

/** Replaces `{url}` in each word of a configured command with the coordinator URL. */
const withUrl = (words: ReadonlyArray<string>, url: string) => words.map(word => word.replaceAll('{url}', url))

/** The `worker join` flags every adapter passes after its command: id, home, slots, tools and labels. */
const workerFlags = (input: {
  readonly machineId: string
  readonly home: string
  readonly slots: number
  readonly tools: ReadonlyArray<string>
  readonly labels: ReadonlyArray<string> | undefined
}) => [
  '--id',
  input.machineId,
  '--home',
  input.home,
  '--slots',
  String(input.slots),
  '--tools',
  input.tools.join(','),
  ...(input.labels === undefined || input.labels.length === 0 ? [] : ['--labels', input.labels.join(',')]),
]

/**
 * `docker run` arguments for one machine's worker container. The token is passed as `--env NOTRECODE_ENROLLMENT_TOKEN`
 * with no value: docker copies it from its own environment, so it is never on a command line (`ps`, docker events).
 * `extra` goes before the resource flags and the image (`--runtime runsc`, `--add-host`, user `runArgs`).
 */
const containerRun = (input: {
  readonly name: string
  readonly machineId: string
  readonly cpu: number | undefined
  readonly memoryMb: number | undefined
  readonly extra: ReadonlyArray<string>
  readonly image: string
  readonly command: ReadonlyArray<string>
  readonly flags: ReadonlyArray<string>
}) => [
  'run',
  '--detach',
  '--name',
  input.name,
  '--label',
  `maocode.compute=${input.machineId}`,
  '--env',
  'NOTRECODE_ENROLLMENT_TOKEN',
  ...input.extra,
  ...(input.cpu === undefined ? [] : ['--cpus', String(input.cpu)]),
  ...(input.memoryMb === undefined ? [] : ['--memory', `${input.memoryMb}m`]),
  input.image,
  ...input.command,
  ...input.flags,
]

interface CliOutcome {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

/**
 * Runs an adapter's CLI (`ssh`, `docker`) by absolute path, never through a shell, and collects its output. `stdin`
 * is how a secret reaches a remote shell (`read -r`), and `env` values may be `Redacted`: neither is ever on argv.
 */
const run = (input: {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly stdin?: Redacted.Redacted<string> | undefined
  readonly env?: Record<string, string | Redacted.Redacted<string>> | undefined
  readonly timeoutMs: number
  readonly what: string
  readonly hint: string
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* ChildProcess.make(input.command, [...input.args], {
        ...(input.env === undefined ? {} : { env: input.env, extendEnv: true }),
        stdin: input.stdin === undefined ? 'ignore' : Stream.encodeText(Stream.make(`${Redacted.value(input.stdin)}\n`)),
        stdout: 'pipe',
        stderr: 'pipe',
      })
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr)), handle.exitCode],
        {
          concurrency: 'unbounded',
        },
      )
      const outcome: CliOutcome = { exitCode: Number(exitCode), stdout, stderr }
      return outcome
    }),
  ).pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(input.timeoutMs),
      orElse: () => Effect.fail(new ComputeFailure({ message: `${input.what} timed out after ${input.timeoutMs} ms`, hint: input.hint })),
    }),
    Effect.mapError(error => (error instanceof ComputeFailure ? error : new ComputeFailure({ message: `${input.what}: ${String(error)}`, hint: input.hint }))),
    Effect.withSpan('compute cli run', { attributes: { command: input.command, what: input.what } }),
  )

/** Fails with the CLI's stderr tail when it exited non-zero. */
const requireSuccess = (outcome: CliOutcome, what: string, hint: string) =>
  outcome.exitCode === 0
    ? Effect.succeed(outcome)
    : Effect.fail(
        new ComputeFailure({ message: `${what} exited ${outcome.exitCode}: ${outcome.stderr.trim().split('\n').slice(-3).join(' | ') || 'no output'}`, hint }),
      )

/** Helpers the CLI-driven adapters (ssh, docker) share. */
export const Shell = { quote, withUrl, workerFlags, containerRun, run, requireSuccess }
