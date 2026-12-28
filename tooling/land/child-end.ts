import { Array, Effect, FileSystem, Option, Path, Schema } from 'effect'
import type { PlatformError } from 'effect/PlatformError'
import type { ChildProcessSpawner } from 'effect/process'

/**
 * How a child process ended, as one exit code a parent can pass on. A gate step is a chain of processes, and the landing
 * gate reads only the last code: a tool whose own child the host killed must therefore end with the killed code, never
 * with the plain 1 of a finding. The gate decides "the host killed it" by that code alone (`lander-triage.ts`), because a
 * test may print a signal's name without anything having died (gate 3920, 2026-12-25).
 */

/** The shell's convention, 128 plus the signal's number; the numbers below are the same on Linux and macOS. */
const signalNumbers = new Map([
  ['SIGHUP', 1],
  ['SIGINT', 2],
  ['SIGQUIT', 3],
  ['SIGILL', 4],
  ['SIGTRAP', 5],
  ['SIGABRT', 6],
  ['SIGFPE', 8],
  ['SIGKILL', 9],
  ['SIGSEGV', 11],
  ['SIGPIPE', 13],
  ['SIGALRM', 14],
  ['SIGTERM', 15],
])

/** `EX_OSERR` of sysexits.h, "cannot fork": the host had no memory or no process left to start the child. */
const refused = 71

const hostCodes: ReadonlyArray<number> = [refused, 128 + 9, 128 + 15]

const Errno = Schema.Struct({ code: Schema.String })

/** ENOMEM and EAGAIN are the host's answer to a spawn; any other failure to start (a missing tool) is the tree's. */
const spawnRefused = (error: PlatformError) =>
  Option.match(Schema.decodeUnknownOption(Errno)(error.reason.cause), {
    onNone: () => false,
    onSome: cause => cause.code === 'ENOMEM' || cause.code === 'EAGAIN',
  })

const codeOf = (status: ChildProcessSpawner.ExitStatus) => (status._tag === 'Exited' ? Number(status.code) : 128 + (signalNumbers.get(status.signal) ?? 0))

const hostKilled = (code: number) => hostCodes.includes(code)

/**
 * A child that did not come to its end: a signal ended it (128 and up: 134, 137, 139), or the host refused to start it. It
 * judged nothing, whatever it printed before, so its code is never a finding, and never one a repair answers.
 */
const crashed = (code: number) => code === refused || code >= 128

const Scripts = Schema.fromJsonString(Schema.Struct({ scripts: Schema.Record(Schema.String, Schema.String) }))

/**
 * `node --run <script>` answers 0 when a signal ends the script (Node 24.22.3, Linux and macOS), so a killed check read as
 * green. A caller that judges the code runs the script's own text through `sh` instead, which answers 137. Anything else,
 * and a script this package.json does not have, stays as it is.
 */
const direct = Effect.fn('child end direct command')(function* (input: {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
}) {
  const [run, name = '', ...rest] = input.args
  if (input.command !== 'node' || run !== '--run') return { command: input.command, args: input.args }
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const text = yield* fs.readFileString(path.join(input.cwd, 'package.json')).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Scripts)),
    Effect.map(manifest => manifest.scripts[name]),
    Effect.orElseSucceed(() => undefined),
  )
  if (text === undefined) return { command: input.command, args: input.args }
  const passed = rest[0] === '--' ? rest.slice(1) : rest

  return { command: 'sh', args: ['-c', `PATH="$PWD/node_modules/.bin:$PATH"; ${text} "$@"`, name, ...passed] }
})

export const ChildEnd = {
  direct,
  refused,
  hostKilled,
  spawnRefused,
  crashed,
  /** The code of the first part that crashed, also beside parts with findings: for a caller that must not read those as the whole answer. */
  crashOf: (codes: ReadonlyArray<number>) => codes.find(crashed),
  /** What a check says of a crashed step, after the step's name: a crash says nothing about the change, and another host tells the two apart. */
  crashText: (input: { readonly code: number; readonly host: string | undefined }) =>
    `crashed on ${input.host ?? 'this host'} (exit ${String(input.code)}), not checked: run it again on another host`,
  /** The child's exit code, or 128 plus its signal: `handle.exitCode` fails on a signal and loses which one it was. */
  code: (handle: ChildProcessSpawner.ChildProcessHandle) => Effect.map(handle.exitStatus, codeOf),
  /** One code for several parts: 0 when all are green, the host's code when it ended every red one, else 1, a real red. */
  combine: (codes: ReadonlyArray<number>) => {
    const red = codes.filter(code => code !== 0)
    if (!Array.isReadonlyArrayNonEmpty(red)) return 0

    return red.every(hostKilled) ? red[0] : 1
  },
}
