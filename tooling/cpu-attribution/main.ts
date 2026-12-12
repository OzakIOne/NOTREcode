import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host } from '@maocode/host'
import { Console, Effect, FileSystem, Path, Runtime, Schema, Stdio } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { attribute, type Attribution, CpuProfile } from './attribute.ts'

/**
 * `node tooling/cpu-attribution/main.ts [--profile <file>] [--top N] [--json] [-- <mao args>]`: exclusive CPU time per
 * owner and source line for one `mao` command, run from source with `--cpu-prof`.
 *
 * The profile is V8's own `.cpuprofile`, decoded once with a Schema so a file that is not one fails by name instead of
 * by `undefined` deep in a reduction. Nothing here measures wall time: a sample that found the process idle is idle
 * time, reported apart and excluded from every share.
 */

const usage = [
  'node tooling/cpu-attribution/main.ts [--profile <file>] [--top N] [--json] [-- <mao args>]',
  '',
  'Profile one `mao` command from source and report the packages and source lines that cost its CPU, by self time.',
  'Without --profile it runs `apps/cli/src/main.ts` with `--cpu-prof` on a scratch NOTRECODE_HOME, so neither this home',
  'nor a running server is touched.',
  '',
  '--profile <file>  attribute an existing .cpuprofile instead of profiling a command',
  '--top N           how many frames to list (default: 15)',
  '--json            print the attribution as JSON instead of a table',
  '-- <mao args>     the command to profile, exactly as typed after `mao`, e.g. `-- threads list`',
  '--help            print this',
].join('\n')

class UsageError extends Schema.TaggedError<UsageError>()('UsageError', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 2
  override readonly [Runtime.errorReported] = false
}

/** The run produced no profile, or not exactly one, so there is nothing to attribute and no number to report. */
class ProfileError extends Schema.TaggedError<ProfileError>()('ProfileError', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 1
  override readonly [Runtime.errorReported] = false
}

/** The hint a bare invocation gets: the one command that shows what it is for, copyable as it stands. */
const nothingToProfile = 'Pass a profile (--profile <file.cpuprofile>) or a command after --, for example: node tooling/cpu-attribution/main.ts -- threads list'

/** Built up flag by flag while the arguments are read, so its fields stay writable. */
interface Options {
  profile: string | undefined
  top: number
  json: boolean
  help: boolean
  command: ReadonlyArray<string>
}

const positive = (value: string | undefined) => (value !== undefined && /^[1-9]\d*$/u.test(value) ? Number(value) : undefined)

/** `--profile <file>`, `--top N`, `--json`, `-- <mao args>`; anything else is a usage error, never a silent default. */
const options = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const parsed: Options = {
      profile: undefined,
      top: 15,
      json: false,
      help: false,
      command: [],
    }
    for (let index = 0; index < args.length; index += 1) {
      const arg = args[index] ?? ''
      if (arg === '--') {
        parsed.command = args.slice(index + 1)
        break
      }
      if (arg === '--profile') {
        const value = args[index + 1]
        if (value === undefined) return yield* unknown('--profile needs a .cpuprofile file')
        parsed.profile = value
        index += 1
      } else if (arg.startsWith('--profile=')) parsed.profile = arg.slice('--profile='.length)
      else if (arg === '--top') {
        const value = positive(args[index + 1])
        if (value === undefined) return yield* unknown('--top needs a positive whole number of frames')
        parsed.top = value
        index += 1
      } else if (arg.startsWith('--top=')) {
        const value = positive(arg.slice('--top='.length))
        if (value === undefined) return yield* unknown('--top needs a positive whole number of frames')
        parsed.top = value
      } else if (arg === '--json') parsed.json = true
      else if (arg === '--help' || arg === '-h') parsed.help = true
      else return yield* unknown(arg)
    }
    return parsed
  })

const unknown = (arg: string) =>
  new UsageError({
    message: `cpu-attribution: unknown argument \`${arg}\``,
    hint: 'Run `node tooling/cpu-attribution/main.ts --help` for the four flags it takes: --profile, --top, --json and --.',
  })

/**
 * One source-mode `mao` run under `--cpu-prof`, on a scratch home: the child writes its profile into a second temporary
 * directory this scope removes, and the run is described by the command a person typed.
 */
const profileRun = (input: { readonly root: string; readonly command: ReadonlyArray<string> }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const host = yield* Host
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-cpu-profile-' })
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-cpu-home-' })
      const argv = [path.join(input.root, 'apps/cli/src/main.ts'), ...input.command]
      const handle = yield* spawner.spawn(
        ChildProcess.make(host.execPath, ['--cpu-prof', `--cpu-prof-dir=${directory}`, ...argv], {
          cwd: input.root,
          env: { NOTRECODE_HOME: home, NOTRECODE_PROJECT: home, NOTRECODE_SHARED_SERVER: 'off' },
          extendEnv: true,
          stdin: 'ignore',
          stdout: 'ignore',
          stderr: 'inherit',
        }),
      )
      const code = Number(yield* handle.exitCode)
      const written = (yield* fs.readDirectory(directory)).filter(entry => entry.endsWith('.cpuprofile'))
      const [only] = written
      if (only === undefined || written.length > 1) {
        return yield* new ProfileError({
          message: `cpu-attribution: the run wrote ${String(written.length)} .cpuprofile files, not one`,
          hint: 'Run the command on its own to see why it failed, then pass its profile with --profile <file>.',
        })
      }
      // The profile is read inside the scope: the directory it lives in is gone once this returns.
      const text = yield* fs.readFileString(path.join(directory, only))
      if (code !== 0) yield* Console.error(`cpu-attribution: \`mao ${input.command.join(' ')}\` exited ${String(code)}; its profile may be incomplete.`)
      return { text, label: ['mao', ...input.command].join(' ') }
    }),
  )

/** A profile file decoded once, so a Schema failure names the file that is not one instead of failing mid-report. */
const decode = (input: { readonly text: string; readonly file: string }) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(CpuProfile))(input.text).pipe(
    Effect.mapError(
      cause =>
        new ProfileError({
          message: `cpu-attribution: ${input.file} is not a V8 CPU profile: ${cause.message}`,
          hint: 'Write one with `node --cpu-prof --cpu-prof-dir <dir> <script>`, or drop --profile to have this tool run the command itself.',
        }),
    ),
  )

/** Right-padded columns, so a terminal and a copied block read the same. */
const table = (headers: ReadonlyArray<string>, rows: ReadonlyArray<ReadonlyArray<string>>): string => {
  const widths = headers.map((header, column) => Math.max(header.length, ...rows.map(row => (row[column] ?? '').length)))
  const line = (cells: ReadonlyArray<string>) =>
    cells
      .map((cell, column) => cell.padEnd(widths[column] ?? 0))
      .join('  ')
      .trimEnd()
  return [line(headers), ...rows.map(row => line(row))].join('\n')
}

/** The header names the command and its sampled time; idle is named there so a share is never read as wall time. */
const report = (input: { readonly label: string; readonly result: Attribution }): string =>
  [
    `${input.label} — ${input.result.totalMillis.toFixed(1)} ms sampled, ${input.result.idleMillis.toFixed(1)} ms idle`,
    '',
    table(
      ['OWNER', 'SELF ms', 'SHARE'],
      input.result.owners.map(owner => [owner.owner, owner.selfMillis.toFixed(1), owner.share.toFixed(3)]),
    ),
    '',
    'TOP FRAMES',
    table(
      ['FRAME', 'SELF ms', 'OWNER'],
      input.result.frames.map(frame => [frame.frame, frame.selfMillis.toFixed(1), frame.owner]),
    ),
  ].join('\n')

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const flags = yield* options(yield* (yield* Stdio.Stdio).args)
  if (flags.help) return yield* Console.log(usage)
  if (flags.profile === undefined && flags.command.length === 0) {
    return yield* new UsageError({
      message: nothingToProfile,
      hint: 'Run `node tooling/cpu-attribution/main.ts --help` for the flags, or attribute a profile you already have with --profile.',
    })
  }
  const root = path.resolve(import.meta.dirname, '../..')
  const measured =
    flags.profile === undefined ? yield* profileRun({ root, command: flags.command }) : { text: yield* fs.readFileString(flags.profile), label: flags.profile }
  const profile = yield* decode({ text: measured.text, file: measured.label })
  const result = attribute({ profile, root, top: flags.top })
  yield* Console.log(flags.json ? JSON.stringify(result) : report({ label: measured.label, result }))
})

/** One line naming what went wrong, one naming the recovery; both errors report themselves, so the runtime prints once. */
const reported = (error: UsageError | ProfileError) => Effect.andThen(Console.error(`${error.message}\n${error.hint}`), Effect.fail(error))

NodeRuntime.runMain(program.pipe(Effect.catchTag('UsageError', reported), Effect.catchTag('ProfileError', reported), Effect.provide(NodeServices.layer)))
