import * as NodeServices from '@effect/platform-node/NodeServices'
import {
  Cause,
  Clock,
  Config,
  ConfigProvider,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  Queue,
  Ref,
  Schema,
  type Scope,
  Stdio,
  Stream,
  Terminal,
} from 'effect'
import { registerPluginApiModules } from '@maocode/runtime/plugin-api-registry'
import { expect } from 'vitest'
import { runCli, runMain } from '../src/cli.ts'
import { cliErrors, type CliFailure } from '../src/errors.ts'
import { bufferedOutput, Output, type OutputShape } from '../src/output.ts'
import { ProfileBuiltins } from '../src/runtime.ts'
import { recordingClock } from './clock.ts'
import { scrub, writeRecording } from './scrub.ts'

/**
 * What `start.ts` does before any command runs: a plugin file resolves its imports through the shims written beside it,
 * and those shims re-export this process's copies. The harness drives `runCli`/`runMain` directly, bypassing `start.ts`,
 * so it registers the same module list; without it an installed plugin loads only when maocode's packages happen to
 * resolve from a `node_modules` above it — true in the monorepo, not on a CI runner's install.
 */
registerPluginApiModules(() => import('@maocode/runtime/plugin-api-modules').then(modules => modules.pluginApiModules))

export interface Scratch {
  readonly root: string
  readonly home: string
  readonly project: string
  readonly file: (name: string) => string
  readonly write: (name: string, text: string) => Effect.Effect<void, unknown>
  readonly writeFile: (path: string, text: string) => Effect.Effect<void, unknown>
  readonly read: (name: string) => Effect.Effect<string, unknown>
}

/**
 * The test file that made a scratch home: the path vitest reports for the running test, else this harness (a helper that
 * builds one outside a test, where nothing names a file). A scratch home is made inside a test body or its suite, so a
 * home a crashed worker leaves behind names the file that leaked it.
 */
const testFileOf = (): string => {
  const testPath = expect.getState().testPath
  return typeof testPath === 'string' && testPath !== '' ? testPath : 'apps/cli/test/harness.ts'
}

/**
 * Records the scratch home in its own ownership ledger (`<home>/leftovers/owners.json`), before a command can use it: a
 * home a crashed worker leaves behind is exactly the directory nobody comes back for, and `leftovers.list` names it from
 * this row — the test file that made it, the worker's pid, and the marker file inside the root that removal proves before
 * deleting anything. Written here rather than through `leftovers.own`, which needs the kernel this home is the argument
 * of: the row has to exist before the process that would boot one. The fields are the ones that operation writes
 * (`plugins/leftovers/src/contracts.ts` `OwnedInput`), so a preview and a removal read the row unchanged.
 */
const recordScratchHome = (deps: { readonly fs: FileSystem.FileSystem; readonly path: Path.Path; readonly root: string; readonly home: string }) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const id = `owned:scratch/${deps.root}`
    const file = deps.path.join(deps.home, 'leftovers', 'owners.json')
    const marker = deps.path.join(deps.root, '.maocode-owned')
    const existing: ReadonlyArray<unknown> = yield* deps.fs.readFileString(file).pipe(
      Effect.map(text =>
        Option.getOrElse(Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.Unknown)))(text), (): ReadonlyArray<unknown> => []),
      ),
      Effect.catch(() => Effect.succeed<ReadonlyArray<unknown>>([])),
    )
    const record = {
      id,
      kind: 'scratch',
      key: deps.root,
      title: 'test scratch home',
      detail: `the temporary home ${deps.home} a test made`,
      startedAt: now,
      owner: { thread: null, by: { id: testFileOf(), kind: 'test' }, test: true, pid: process.pid, since: now },
      pid: null,
      command: null,
      path: deps.root,
      marker,
    }
    yield* deps.fs.makeDirectory(deps.path.dirname(file), { recursive: true })
    yield* deps.fs.writeFileString(marker, `${id}\n`)
    const temporary = `${file}.tmp`
    yield* deps.fs.writeFileString(temporary, `${JSON.stringify([record, ...existing], null, 2)}\n`)
    yield* deps.fs.rename(temporary, file)
  })

/** A fresh installation home and project directory, both temporary; the caller scopes it. */
export const scratch: Effect.Effect<Scratch, unknown, FileSystem.FileSystem | Path.Path | Scope.Scope> = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  // Canonical, so the root a recording replaces is the path a command prints: macOS keeps its temp directories under
  // `/var`, which links to `/private/var`, and `mao trust status` prints the project's canonical path.
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-cli-' }))
  const home = path.join(root, 'home')
  const project = path.join(root, 'project')
  yield* fs.makeDirectory(home, { recursive: true })
  yield* fs.makeDirectory(project, { recursive: true })
  yield* recordScratchHome({ fs, path, root, home })
  // Registered after the temporary root, so it runs before the removal: a command that lists or starts a process spawns
  // the home's detached supervisor, which outlives that command and keeps writing under `processes/` while the root is
  // removed (ENOTEMPTY). The shutdown answers once that supervisor exited and released its registration and lock.
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      if (!(yield* fs.exists(path.join(home, 'processes', 'supervisor.json')).pipe(Effect.orElseSucceed(() => false)))) return
      const stopped = yield* runCliIn({ home, project, args: ['processes', 'shutdown', '--yes'] })
      if (!stopped.success) return yield* Effect.die(new Error(`the scratch supervisor did not stop: ${stopped.output}`))
    }),
  )
  return {
    root,
    home,
    project,
    file: name => path.join(project, name),
    write: (name, text) => fs.writeFileString(path.join(project, name), text),
    writeFile: (target, text) => fs.writeFileString(target, text),
    read: name => fs.readFileString(path.join(project, name)),
  }
})

/**
 * A scripted model for one test: `turns` (or the JSON text a test already built) written to `name` in the scratch
 * project, as the environment a run takes (`NOTRECODE_SCRIPTED_MODEL`). `turns.json` is the name every copy of this
 * recipe used; a test that needs a second script names it.
 */
export const withScript = (dirs: Pick<Scratch, 'file' | 'writeFile'>, turns: ReadonlyArray<unknown> | string, name = 'turns.json') =>
  Effect.gen(function* () {
    const file = dirs.file(name)
    yield* dirs.writeFile(file, typeof turns === 'string' ? turns : JSON.stringify(turns))
    return { NOTRECODE_SCRIPTED_MODEL: file }
  })

/** A fixture profile, keyed by its directory's basename (`claude`, `codex`, `opencode`): whether it is signed in. */
export interface FixtureProfiles {
  readonly [profile: string]: { readonly loggedIn: boolean }
}

/**
 * `opencode`, `claude` and `codex` as fixture CLIs on a PATH of their own. A command that probes a CLI by name (`mao
 * setup` asks `opencode auth list` whether a subscription is signed in) decides what it does from whatever the host
 * installed; these shims answer the drivers' own arguments from the same `fake-cli.mjs` the ai-accounts tests use.
 * An account on its CLI's default profile runs with no variable to move its home, so each shim names its own: the
 * fixture home's profile directory, never the machine's. `#!/bin/sh` with an absolute node keeps them runnable when
 * PATH holds nothing else. Returns the directory to put on PATH (`onlyOnPath`).
 */
export const fixtureClis = (options: { readonly root: string; readonly home: string; readonly profiles: FixtureProfiles }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const bin = path.join(options.root, 'bin')
    const fixture = path.join(import.meta.dirname, '..', '..', '..', 'plugins', 'ai-accounts', 'test', 'fixtures', 'fake-cli.mjs')
    const profiles = JSON.stringify(options.profiles)
    // The basename of each directory is the fixture profile's key; OpenCode's driver reads XDG_CONFIG_HOME, not the data
    // root its login lives under.
    const homes = {
      claude: { variable: 'CLAUDE_CONFIG_DIR', directory: path.join(options.home, '.claude') },
      codex: { variable: 'CODEX_HOME', directory: path.join(options.home, '.codex') },
      opencode: { variable: 'XDG_CONFIG_HOME', directory: path.join(options.home, '.local', 'share', 'opencode', 'config') },
    } satisfies Record<string, { readonly variable: string; readonly directory: string }>
    yield* fs.makeDirectory(bin, { recursive: true })
    yield* Effect.forEach(
      Object.entries(homes),
      ([kind, home]) =>
        Effect.gen(function* () {
          const shim = path.join(bin, kind)
          yield* fs.writeFileString(
            shim,
            `#!/bin/sh\n[ -n "\${${home.variable}}" ] || ${home.variable}="${home.directory}"\nexport ${home.variable}\nexec "${process.execPath}" "${fixture}" --as ${kind} --fixture '${profiles}' "$@"\n`,
          )
          yield* fs.chmod(shim, 0o755)
        }),
      { discard: true },
    )
    return bin
  })

/** The variables each official CLI reads to move its profile; a default-profile account runs without them. */
const profileVariables = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'XDG_CONFIG_HOME', 'COPILOT_HOME', 'VIBE_HOME']

/**
 * Runs everything after it against the fixture CLIs only: PATH holds `bin`, and no profile variable points at the
 * host's own login (the shims name theirs). A spawned CLI inherits this process's environment — a ConfigProvider would
 * not reach it — and the release puts every variable back.
 */
export const onlyOnPath = (bin: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const before = new Map<string, string | undefined>(['PATH', ...profileVariables].map(name => [name, process.env[name]]))
      for (const name of profileVariables) delete process.env[name]
      process.env.PATH = bin
      return before
    }),
    before =>
      Effect.sync(() => {
        for (const [name, value] of before) {
          if (value === undefined) delete process.env[name]
          else process.env[name] = value
        }
      }),
  )

export interface CliRunOptions {
  readonly home: string
  readonly project: string
  readonly args: ReadonlyArray<string>
  /** Extra environment variables (e.g. `NOTRECODE_SCRIPTED_MODEL`). */
  readonly env?: Readonly<Record<string, string>>
  /** Text on stdin (`-p` prompts, `ops run … -`). */
  readonly stdin?: string
  /** Booting as an interactive terminal: `mao <prompt>` opens the REPL instead of refusing (the typo guard's path). */
  readonly terminal?: boolean
  /** Lines the REPL reads (a line-mode terminal); the input ends after the last one. */
  readonly lines?: ReadonlyArray<string>
  /** Keep the scripted terminal open after the last line (a REPL that stays up until the test stops it). */
  readonly keepOpen?: boolean
  /** A live stdin a test writes to: the command's `readLine` takes from it instead of the preset lines. */
  readonly input?: Queue.Queue<string, Terminal.QuitError> | undefined
  /** Compose only these built-in entry ids (`ProfileBuiltins`): a render baseline pins a fixed, minimal set. */
  readonly builtins?: ReadonlyArray<string>
  /** The terminal's width (80 when absent): what a command lays its rows out against. */
  readonly columns?: number | undefined
}

export interface CliResult {
  /** Everything the command wrote, stdout and stderr in order (tests provide the output service, not the process streams). */
  readonly output: string
  readonly stdout: string
  readonly stderr: string
  /** The rendered failure, when the command failed (parse errors included). */
  readonly failure: CliFailure | undefined
  readonly success: boolean
  /** What the process would exit with. */
  readonly exitCode: number
}

/**
 * A line-mode terminal fed from a list: `readLine` returns each line, then fails like a closed stdin. `live` turns it
 * into a queue the test writes to, for a command that asks while it runs (a help session's y / a / n and its stop key).
 */
const scriptedTerminal = (lines: ReadonlyArray<string>, keepOpen = false, live?: Queue.Queue<string, Terminal.QuitError>, columns = 80) =>
  Layer.effect(
    Terminal.Terminal,
    Effect.gen(function* () {
      const queue = live ?? (yield* Queue.unbounded<string, Terminal.QuitError>())
      if (live === undefined) {
        for (const line of lines) yield* Queue.offer(queue, line)
        if (!keepOpen) yield* Queue.fail(queue, new Terminal.QuitError({}))
      }
      return Terminal.make({
        columns: Effect.succeed(columns),
        rows: Effect.succeed(24),
        size: Effect.die('not a terminal'),
        readInput: Effect.die('not a terminal'),
        readLine: Queue.take(queue),
        display: () => Effect.void,
      })
    }),
  )

/** What `start.ts` provides, and nothing more (no HTTP client), so a test sees what the binary sees. */
const environment = (options: CliRunOptions) =>
  Layer.mergeAll(
    NodeServices.layer,
    ConfigProvider.layer(
      ConfigProvider.fromEnv({
        env: {
          HOME: options.home,
          NOTRECODE_HOME: options.home,
          NOTRECODE_PROJECT: options.project,
          // These tests drive one command in this process, so they pin the in-process path: a REPL would otherwise attach
          // to a shared daemon and boot a second runtime. The thin path is a spawned-process system test
          // (`thin-repl.system.test.ts`), and a test that wants it passes `NOTRECODE_SHARED_SERVER: 'auto'` itself.
          NOTRECODE_SHARED_SERVER: 'off',
          ...options.env,
        },
      }),
    ),
    Stdio.layerTest({
      stdin: Stream.make(new TextEncoder().encode(options.stdin ?? '')),
      stdinIsTerminal: Effect.succeed(options.terminal ?? false),
      stdoutIsTerminal: Effect.succeed(options.terminal ?? false),
    }),
    scriptedTerminal(options.lines ?? [], options.keepOpen ?? false, options.input, options.columns),
    options.builtins === undefined ? Layer.empty : Layer.succeed(ProfileBuiltins, options.builtins),
    // A recording is compared line for line: its wall clock is the recording's, not how long the machine took.
    (options.env?.NOTRECODE_SCREENSHOTS ?? globalThis.process?.env.NOTRECODE_SCREENSHOTS) === '1' ? Layer.succeed(Clock.Clock, recordingClock()) : Layer.empty,
  )

/** Drives the real CLI in-process: the same `runMain` the binary uses, with a temp home and a buffered output. */
export const runCliIn = (options: CliRunOptions): Effect.Effect<CliResult> =>
  Effect.gen(function* () {
    const buffered = yield* bufferedOutput
    const layer = Layer.mergeAll(buffered.layer, environment(options))
    // A defect or an interruption is a failure too: the binary exits non-zero for both.
    const failure = yield* Effect.exit(runCli(options.args)).pipe(
      Effect.map(exit =>
        Exit.isSuccess(exit)
          ? undefined
          : Option.getOrElse(Option.map(Cause.findErrorOption(exit.cause), cliErrors.renderError), () =>
              cliErrors.failure(
                Cause.pretty(exit.cause),
                'unexpected: a defect or an interruption',
                Cause.hasInterruptsOnly(exit.cause) ? 'cancelled' : 'operation_failed',
              ),
            ),
      ),
      Effect.provide(layer),
    )
    const exitCode = failure === undefined ? 0 : cliErrors.exitCodeOf(failure)
    return {
      output: yield* buffered.text,
      stdout: yield* buffered.stdout,
      stderr: yield* buffered.stderr,
      failure,
      success: failure === undefined,
      exitCode,
    }
  })

/**
 * Recorded CLI output (golden rule 9): `apps/cli/artifacts/<name>.txt`, written only with `NOTRECODE_SCREENSHOTS=1` so a
 * normal run never rewrites the committed samples. Ids, temp paths and timestamps become placeholders (`scrub`), so two
 * recordings of the same session are byte-identical.
 */
export const recordOutput = (options: {
  readonly name: string
  readonly command: string
  readonly text: string
  readonly replace: ReadonlyArray<readonly [string, string]>
}) =>
  Effect.gen(function* () {
    const enabled = Option.getOrUndefined(yield* Config.option(Config.String('NOTRECODE_SCREENSHOTS')).pipe(Effect.orElseSucceed(() => Option.none())))
    if (enabled !== '1') return
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.resolve(import.meta.dirname, '..', 'artifacts')
    yield* fs.makeDirectory(directory, { recursive: true })
    const home = Option.getOrUndefined(yield* Config.option(Config.String('HOME')).pipe(Effect.orElseSucceed(() => Option.none())))
    const written = scrub({ text: options.text, replace: options.replace, home })
    yield* writeRecording({ file: path.join(directory, `${options.name}.txt`), text: `$ ${options.command}\n${written}` })
  })

export interface CliStream {
  /** The next complete stdout line; waits for the command to print it. */
  readonly nextLine: Effect.Effect<string>
  /** Writes one line to the command's terminal, for a command that asks while it runs. */
  readonly send: (line: string) => Effect.Effect<void>
  /** Closes the command's terminal, like Ctrl-D: its next read gets EOF once the lines already written are consumed. */
  readonly closeInput: Effect.Effect<void>
  /** What the command wrote on stderr so far, for a test that drives a command still running. */
  readonly stderr: Effect.Effect<string>
  /** Waits for the command to return on its own, for a test that asserts what it printed only after it finished. */
  readonly done: Effect.Effect<void>
  /** Interrupts the command (what Ctrl-C does through `main`) and returns what it wrote on stderr. */
  readonly stop: Effect.Effect<{ readonly stderr: string }>
}

/**
 * Starts a long-running command (a tail, a watch) in the background of the caller's scope. The test reads its stdout
 * line by line, acts in between (posts a message), and stops it: signals, never timers.
 */
export const startCli = (options: CliRunOptions): Effect.Effect<CliStream, never, Scope.Scope> =>
  Effect.gen(function* () {
    const lines = yield* Queue.unbounded<string>()
    const input = yield* Queue.unbounded<string, Terminal.QuitError>()
    const stderr = yield* Ref.make('')
    const partial = yield* Ref.make('')
    const write = (text: string) =>
      Effect.gen(function* () {
        const [complete, rest] = splitLines((yield* Ref.get(partial)) + text)
        yield* Ref.set(partial, rest)
        yield* Queue.offerAll(lines, complete)
      })
    const output: OutputShape = {
      write,
      line: text => write(`${text ?? ''}\n`),
      status: text => Ref.update(stderr, current => `${current}${text ?? ''}\n`),
      diagnostic: text => Ref.update(stderr, current => current + text),
    }
    const fiber = yield* Effect.forkScoped(
      Effect.exit(runCli(options.args)).pipe(Effect.provide(Layer.mergeAll(Layer.succeed(Output, output), environment({ ...options, input })))),
    )
    return {
      nextLine: Queue.take(lines),
      send: line => Queue.offer(input, line),
      closeInput: Effect.asVoid(Queue.fail(input, new Terminal.QuitError({}))),
      stderr: Ref.get(stderr),
      done: Fiber.join(fiber).pipe(Effect.asVoid),
      stop: Fiber.interrupt(fiber).pipe(
        Effect.andThen(Ref.get(stderr)),
        Effect.map(text => ({ stderr: text })),
      ),
    }
  })

const splitLines = (text: string): readonly [ReadonlyArray<string>, string] => {
  const parts = text.split('\n')
  return [parts.slice(0, -1), parts.at(-1) ?? '']
}

/** Like `runCliIn`, but through `runMain`: the rendered error (envelope or `error:`/`hint:`) and the exit code. */
export const runMainIn = (options: CliRunOptions) =>
  Effect.gen(function* () {
    const buffered = yield* bufferedOutput
    const exitCode = yield* runMain(options.args).pipe(Effect.provide(Layer.mergeAll(buffered.layer, environment(options))))
    return { exitCode, stdout: yield* buffered.stdout, stderr: yield* buffered.stderr, output: yield* buffered.text }
  })
