import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Host } from '../../packages/host/src/index.ts'

/**
 * Finds what a test run leaked: a pid alive after the run whose command line names a temporary home the test harnesses
 * created (39 orphaned supervisor daemons, ~3 GB, survived one night that way — the incident behind the supervisor fix),
 * and a temporary home the run created and never removed. It only reports: nothing here signals, kills or removes a
 * process or a directory (executor rule 10), and a scan that cannot read the process list, the temp root or a prefix
 * source fails closed instead of passing blind.
 */

/** One line of a process snapshot: the pid and the command line as the OS reports it. */
export interface NamedProcess {
  readonly pid: number
  readonly command: string
}

/** A child that outlived its test, still naming a temporary home whose directory is gone. */
export interface LeakedProcess extends NamedProcess {
  readonly home: string
}

/**
 * What one snapshot attributes: `leaked` is a process this run left behind, `foreign` one a run of another checkout did
 * and this one only names. Several agents test in their own worktrees on this machine, and each of them starts web dev
 * servers naming `maocode-web-…` homes of the shape this repo's harnesses make.
 */
export interface LeakAttribution {
  readonly leaked: ReadonlyArray<LeakedProcess>
  readonly foreign: ReadonlyArray<LeakedProcess>
}

/** One directory directly under a temporary root that carries a harness prefix: a test home, or a run directory. */
export interface TestTemporaryHome {
  readonly path: string
}

/** One name a temporary root lists: what the scan matches against the harness prefixes. */
export interface TemporaryEntry {
  readonly root: string
  readonly name: string
}

/** How to read one snapshot: where test homes live, how the harnesses name them, and which pids predate the run. */
export interface LeakLookup {
  readonly output: string
  readonly roots: ReadonlyArray<string>
  readonly prefixes: ReadonlyArray<string>
  /** `false` once the home is gone: a home that still exists belongs to a test that is still running. */
  readonly gone: (home: string) => boolean
  /** Pids present before this run started: another run's leftovers are not this run's leak. */
  readonly known?: ReadonlySet<number> | undefined
  /**
   * Directories that appeared after this run started: a pid that names one of them, or a home below one, leaked even
   * while the directory still exists, because the run that made it is over and nothing it left should still be running.
   */
  readonly createdByRun?: ReadonlySet<string> | undefined
  /**
   * The checkout this run tests, and the one each named command runs (`undefined` when its paths sit in none). This
   * machine runs several agents at once, each in its own worktree, and another one's web dev servers name temporary
   * homes of exactly the shape this repo's harnesses make: a process running another checkout is that run's leak.
   */
  readonly checkouts?:
    | {
        readonly root: string
        readonly of: (command: string) => string | undefined
      }
    | undefined
}

/** The scan itself failed: the run fails with the reason instead of reporting "nothing leaked" from a partial view. */
export class TestLeakScanFailed extends Schema.TaggedError<TestLeakScanFailed>()('TestLeakScanFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const pathSeparator = /[\\/]/u
const processLine = /^\s*(\d+)\s+(.+?)\s*$/u
const homeFlag = /--home(?:=|\s+)(?:"([^"]+)"|'([^']+)'|(\S+))/gu
const prefixLiteral = /prefix:\s*['"`]([^'"`$]*)/gu

const pathSegments = (path: string): ReadonlyArray<string> => path.split(pathSeparator).filter(segment => segment !== '')

/**
 * True when `child` is `parent` or lies below it, comparing whole path segments: `/tmp-old` is not below `/tmp` however
 * much text the two share, and a root spelled with either separator still matches.
 */
const isBelow = (child: string, parent: string): boolean => {
  const below = pathSegments(parent)
  const segments = pathSegments(child)
  return segments.length >= below.length && below.every((segment, index) => segments[index] === segment)
}

/** The first segment `child` adds below `parent`, and `undefined` when it adds none. */
const firstSegment = (child: string, parent: string): string | undefined =>
  isBelow(child, parent) ? pathSegments(child)[pathSegments(parent).length] : undefined

/** True when `home` is a directory this run created, or sits below one: a live daemon names the `home` child of it. */
const namedByRun = (created: ReadonlySet<string> | undefined, home: string): boolean => {
  if (created === undefined) return false
  for (const entry of created) if (isBelow(home, entry)) return true
  return false
}

/**
 * The absolute paths one command line names, quoted or not: the files a process runs, which is where the checkout it
 * belongs to shows. A command with none (`/bin/sh -c 'exec daemon'`) names no checkout, and its pid stays unjudged.
 */
const commandPaths = (command: string): ReadonlyArray<string> => [...command.matchAll(/(?:^|[\s"'=])(\/[^\s"']*)/gu)].map(match => match[1] ?? '')

const lastSegment = (child: string) => pathSegments(child).at(-1) ?? ''

const readText = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return yield* fs.readFileString(file).pipe(
      Effect.mapError(
        error =>
          new TestLeakScanFailed({
            message: `could not read ${file} while finding the test temporary-home prefixes: ${error.message}`,
            hint: 'Keep the test directories readable; a prefix the scan cannot read is a home it cannot recognize, so the run must not pass.',
          }),
      ),
    )
  })

const filesMatching = (root: string, pattern: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const found = yield* fs.glob(pattern, { root }).pipe(
      Effect.mapError(
        error =>
          new TestLeakScanFailed({
            message: `could not list ${pattern} under ${root} while finding the test temporary-home prefixes: ${error.message}`,
            hint: 'Keep the test directories readable; a prefix the scan cannot read is a home it cannot recognize, so the run must not pass.',
          }),
      ),
    )
    return found.map(file => path.join(root, file))
  })

const listProcesses = Effect.scoped(
  Effect.gen(function* () {
    const host = yield* Host
    if (host.platform !== 'darwin' && host.platform !== 'linux')
      return yield* new TestLeakScanFailed({
        message: `the test-leak check has no process listing for ${host.platform}`,
        hint: 'Add the platform command to tooling/test-leaks/leaks.ts. Until then a run on it cannot prove what it left behind, so it fails instead of passing.',
      })
    const failure = (reason: string) =>
      new TestLeakScanFailed({
        message: `could not list the running processes with \`ps\`: ${reason}`,
        hint: 'A run whose leftovers the check cannot see is not a pass; fix `ps` on this machine and re-run.',
      })
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(ChildProcess.make('ps', ['-A', '-ww', '-o', 'pid=', '-o', 'command='], { forceKillAfter: '2 seconds' })).pipe(
      Effect.timeout('30 seconds'),
      Effect.mapError(error => failure(String(error))),
    )
    const [exitCode, output] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout))], {
      concurrency: 'unbounded',
    }).pipe(
      Effect.timeout('30 seconds'),
      Effect.mapError(error => failure(String(error))),
    )
    if (Number(exitCode) !== 0) return yield* failure(`it exited ${Number(exitCode)}`)
    return output
  }),
)

/** The `mkdtemp` parents a test home can sit under: the process's temp directory, its real path, and the usual roots. */
const temporaryRoots = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const probe = yield* fs.makeTempDirectory({ prefix: 'maocode-test-leaks-' }).pipe(
    Effect.mapError(
      error =>
        new TestLeakScanFailed({
          message: `could not create a temporary directory to find the temporary root: ${error.message}`,
          hint: 'Check TMPDIR and free space; without a temporary root the leak check has nothing to scan and must not pass.',
        }),
    ),
  )
  const root = path.dirname(probe)
  const real = yield* fs.realPath(root).pipe(Effect.orElseSucceed(() => root))
  yield* fs.remove(probe, { recursive: true, force: true }).pipe(Effect.ignore)
  return [root, real, '/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp']
})

/** The test temporary-home prefixes: every `prefix: '…-'` of a test, a test harness, or the verification checks. */
const prefixesOf = (repoRoot: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const groups: ReadonlyArray<readonly [string, string]> = [
      [repoRoot, 'acceptance/test/**/*.ts'],
      [repoRoot, 'evals/test/**/*.ts'],
      [repoRoot, 'deploy/test/**/*.ts'],
      [repoRoot, 'docs/test/**/*.ts'],
      [repoRoot, 'docs/guide/*/test/**/*.ts'],
      [repoRoot, 'verification/test/**/*.ts'],
      [repoRoot, 'verification/src/**/*.ts'],
      [repoRoot, 'tooling/*/test/**/*.ts'],
      [repoRoot, 'poc/*/test/**/*.ts'],
      ...[path.join(repoRoot, 'packages'), path.join(repoRoot, 'plugins'), path.join(repoRoot, 'apps')].map(
        directory => [directory, '*/test/**/*.ts'] as const,
      ),
    ]
    const files = yield* Effect.forEach(groups, ([root, pattern]) => filesMatching(root, pattern), { concurrency: 4 }).pipe(
      Effect.map(found => [...new Set(found.flat())]),
    )
    const sources = yield* Effect.forEach(files, readText, { concurrency: 16 })
    const prefixes = new Set<string>()
    for (const source of sources) for (const prefix of TestLeaks.tempPrefixesNamed(source)) prefixes.add(prefix)
    return [...prefixes]
  })

/** The process snapshot a test run is judged by: pids at the start, then the leaks it left behind. */
export class TestLeaks {
  /** `ps -A -o pid= -o command=` output, one process per pid line; a header or an empty line is not a process. */
  static readonly namedProcesses = (output: string): ReadonlyArray<NamedProcess> =>
    output.split('\n').flatMap(line => {
      const match = processLine.exec(line)
      const pid = Number(match?.[1] ?? Number.NaN)
      const command = match?.[2]
      return command === undefined || Number.isNaN(pid) ? [] : [{ pid, command }]
    })

  /** The values a command line passes to `--home`: how a supervisor names the installation whose control files it polls. */
  static readonly homesNamed = (command: string): ReadonlyArray<string> =>
    [...command.matchAll(homeFlag)].flatMap(match => {
      const home = match[1] ?? match[2] ?? match[3]
      return home === undefined ? [] : [home]
    })

  /**
   * The literal start of each `prefix: '…'` a source file names for a temporary directory. A template keeps its literal
   * part (`mao-share-${name}-` → `mao-share-`), which is the part a `mkdtemp` directory name keeps. Only a prefix ending
   * with `-` names a temporary directory: `mkdtemp` appends its six random characters with no separator, so a prefix
   * without that boundary cannot be told apart from an ordinary name that merely begins alike. Every other `prefix:` in
   * a test is some other setting — a palette scope's `prefix: 'm'` claimed `/tmp/mistralai-vibe-login-shell-…` for a
   * temporary home and failed a system run on another program's directory.
   */
  static readonly tempPrefixesNamed = (source: string): ReadonlyArray<string> =>
    [...source.matchAll(prefixLiteral)].flatMap(match => {
      const prefix = match[1]
      return prefix === undefined || !prefix.endsWith('-') ? [] : [prefix]
    })

  /**
   * True when `home` is a temporary home a test harness made (`/var/folders/…/T/maocode-cli-JehgtG/home`): it sits under
   * a temporary root, and either the `mkdtemp` directory or the home's own leaf carries one of the harnesses' prefixes.
   */
  static readonly isTestTemporaryHome = (options: {
    readonly home: string
    readonly roots: ReadonlyArray<string>
    readonly prefixes: ReadonlyArray<string>
  }): boolean =>
    options.roots.some(root => {
      const created = firstSegment(options.home, root)
      if (created === undefined) return false
      const leaf = lastSegment(options.home)
      return options.prefixes.some(prefix => created.startsWith(prefix) || leaf.startsWith(prefix))
    })

  /**
   * The processes one snapshot names, split by the checkout they run: `leaked` is this run's, `foreign` is another
   * checkout's — a web dev server of a parallel agent names a temporary home of the same shape, and blaming it here
   * would fail this run for that one's work. Known pids are skipped, live homes are skipped, one row per pid and home.
   */
  static readonly attributedOf = (lookup: LeakLookup): LeakAttribution => {
    const seen = new Set<string>()
    const leaked: Array<LeakedProcess> = []
    const foreign: Array<LeakedProcess> = []
    for (const named of TestLeaks.namedProcesses(lookup.output)) {
      if (lookup.known?.has(named.pid) === true) continue
      for (const home of TestLeaks.homesNamed(named.command)) {
        if (!TestLeaks.isTestTemporaryHome({ home, roots: lookup.roots, prefixes: lookup.prefixes })) continue
        const createdByThisRun = namedByRun(lookup.createdByRun, home)
        if (!createdByThisRun && !lookup.gone(home)) continue
        const key = `${named.pid}:${home}`
        if (seen.has(key)) continue
        seen.add(key)
        // Only a checkout the scan could tell apart from this one moves a pid out of the leak: a command that names no
        // checkout at all (`/bin/sh -c 'exec daemon'`) stays this run's, because it may well have started here.
        const runs = lookup.checkouts?.of(named.command)
        const elsewhere = runs !== undefined && lookup.checkouts !== undefined && runs !== lookup.checkouts.root
        ;(elsewhere ? foreign : leaked).push({ pid: named.pid, command: named.command, home })
      }
    }
    return { leaked, foreign }
  }

  /** The process(es) this run left behind: the ones that run this checkout. */
  static readonly leakedOf = (lookup: LeakLookup): ReadonlyArray<LeakedProcess> => TestLeaks.attributedOf(lookup).leaked

  /** The process(es) a run of another checkout left behind: named, never this run's failure. */
  static readonly foreignOf = (lookup: LeakLookup): ReadonlyArray<LeakedProcess> => TestLeaks.attributedOf(lookup).foreign

  /** The failure a run ends with: every pid, why it matters, and how to stop exactly what leaked (never a wildcard). */
  static readonly leakReport = (leaked: ReadonlyArray<LeakedProcess>): string =>
    [
      `${leaked.length} process(es) survived this test run, still naming a test temporary home this run deleted:`,
      ...leaked.map(named => `  ${named.pid}  ${named.command}`),
      '',
      'A leaked child keeps its memory, ports and file handles alive (one night of test runs left 39 supervisor daemons, ~3 GB, one per deleted NOTRECODE_HOME). The fix makes that supervisor exit when its home is gone; any other process kind still needs a finalizer that stops it.',
      'Recovery: read each pid with `ps -p <pid> -o command=`, then stop only the pids you started with `kill <pid>` — never a pattern or a wildcard.',
      'This check only reports. It kills nothing, and it fails closed when it cannot read the process list.',
    ].join('\n')

  /** The temporary homes a listing names: the first segment or the leaf carries a harness prefix. */
  static readonly temporaryHomes = (options: {
    readonly entries: ReadonlyArray<TemporaryEntry>
    readonly prefixes: ReadonlyArray<string>
  }): ReadonlyArray<TestTemporaryHome> =>
    options.entries.flatMap(entry => (options.prefixes.some(prefix => entry.name.startsWith(prefix)) ? [{ path: `${entry.root}/${entry.name}` }] : []))

  /** The failure a run ends with when it left a directory behind: every path, and how to remove exactly those. */
  static readonly homeReport = (homes: ReadonlyArray<TestTemporaryHome>): string =>
    [
      `${homes.length} test temporary home(s) survived this test run (this run created them, and only they are named):`,
      ...homes.map(home => `  ${home.path}`),
      '',
      'A harness that fails between creating its installation home and removing it leaves a full `NOTRECODE_HOME` behind: databases, logs, and whatever the test wrote. The next run is slower and disk fills quietly.',
      'Recovery: read each path, keep anything you recognize, then remove only the paths listed above with `rm -rf <path>` — never a prefix or a wildcard.',
      'This check only reports. It removes nothing, and it fails closed when it cannot list the temporary roots.',
    ].join('\n')

  /** Every live pid: a pid present before the run is another run's leftover, not this run's leak. */
  static readonly pids = Effect.gen(function* () {
    const output = yield* listProcesses
    return new Set(TestLeaks.namedProcesses(output).map(named => named.pid))
  })

  /** The prefixes the harnesses use for test temporary homes, read from their sources. */
  static readonly prefixes = prefixesOf

  /**
   * Every directory under the temporary roots that carries one of the harness prefixes: the homes a run creates, whether
   * the run removed them or not. An unreadable root fails the scan instead of hiding what it holds.
   */
  static readonly homesUnder = (repoRoot: string) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const [prefixes, roots] = yield* Effect.all([prefixesOf(repoRoot), temporaryRoots], { concurrency: 'unbounded' })
      const existing = yield* Effect.filter(roots, root => fs.exists(root).pipe(Effect.orElseSucceed(() => false)), { concurrency: 4 })
      if (existing.length === 0)
        return yield* new TestLeakScanFailed({
          message: `none of the temporary roots exists (${roots.join(', ')})`,
          hint: 'Without a temporary root the leak check has nothing to scan, so it must not pass: check TMPDIR on this machine.',
        })
      const listed = yield* Effect.forEach(
        existing,
        root =>
          fs.readDirectory(root).pipe(
            Effect.mapError(
              error =>
                new TestLeakScanFailed({
                  message: `could not list the temporary root ${root}: ${error.message}`,
                  hint: 'A run whose leftover directories the check cannot see is not a pass: fix that directory permission and re-run.',
                }),
            ),
            Effect.map(names => names.map(name => ({ root, name }))),
          ),
        { concurrency: 4 },
      )
      return TestLeaks.temporaryHomes({ entries: listed.flat(), prefixes })
    })

  /**
   * The checkout each command runs, read from the files it names: the nearest ancestor of one of its absolute paths that
   * holds a `.git` (a worktree's `.git` is a file, a clone's is a directory, and both count). A command whose paths sit
   * in no checkout, or whose ancestors cannot be read, gets `undefined` and stays unjudged.
   */
  static readonly checkoutsOf = (options: { readonly root: string; readonly commands: ReadonlyArray<string> }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      /** How far above a file its checkout can sit: `apps/web/src/dev.ts` is three below the root, a vendored tool deeper. */
      const depth = 12
      const rootOf = (file: string) =>
        Effect.gen(function* () {
          let current = path.dirname(file)
          for (let up = 0; up < depth; up += 1) {
            const found = yield* fs.exists(path.join(current, '.git')).pipe(Effect.orElseSucceed(() => false))
            if (found) return current
            const parent = path.dirname(current)
            if (parent === current) return undefined
            current = parent
          }
          return undefined
        })
      const commands = [...new Set(options.commands)]
      const answers = yield* Effect.forEach(
        commands,
        command =>
          Effect.gen(function* () {
            for (const candidate of commandPaths(command)) {
              const found = yield* rootOf(candidate)
              if (found !== undefined) return [command, found] as const
            }
            return [command, undefined] as const
          }),
        { concurrency: 8 },
      )
      const resolved = new Map(answers.filter(([, found]) => found !== undefined))
      return { root: options.root, of: (command: string) => resolved.get(command) }
    })

  /**
   * The processes a snapshot names, split by the checkout they run: a pid in `known` predates the run, and a home that
   * still exists belongs to a live test unless this run created it (`createdByRun`).
   */
  static readonly scan = (options: { readonly repoRoot: string; readonly known?: ReadonlySet<number>; readonly createdByRun?: ReadonlySet<string> }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const [prefixes, roots, output] = yield* Effect.all([prefixesOf(options.repoRoot), temporaryRoots, listProcesses], { concurrency: 'unbounded' })
      const processes = TestLeaks.namedProcesses(output)
      const named = [
        ...new Set(processes.flatMap(entry => TestLeaks.homesNamed(entry.command)).filter(home => TestLeaks.isTestTemporaryHome({ home, roots, prefixes }))),
      ]
      const existence = yield* Effect.forEach(
        named,
        home =>
          fs.exists(home).pipe(
            Effect.mapError(
              error =>
                new TestLeakScanFailed({
                  message: `could not check whether the test temporary home ${home} still exists: ${error.message}`,
                  hint: 'The leak check fails closed when it cannot tell a live test home from a deleted one.',
                }),
            ),
            Effect.map(present => [home, present] as const),
          ),
        { concurrency: 16 },
      )
      const live = new Set(existence.filter(([, present]) => present).map(([home]) => home))
      const checkouts = yield* TestLeaks.checkoutsOf({
        root: options.repoRoot,
        commands: processes.filter(entry => TestLeaks.homesNamed(entry.command).length > 0).map(entry => entry.command),
      })
      const lookup: LeakLookup = {
        output,
        roots,
        prefixes,
        gone: home => !live.has(home),
        known: options.known,
        createdByRun: options.createdByRun,
        checkouts,
      }
      return TestLeaks.attributedOf(lookup)
    })
}
