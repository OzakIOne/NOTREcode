/* oxlint-disable antislop/no-export-bag -- bench/ is evidence, not product code: these are the cells, the argv reader, the priming step and the runner one report is reproduced from, and a namespace class would only add a level between the test and the matrix it asserts. */
/**
 * What a *cold installation* costs a shipped `mao`: a fresh `NOTRECODE_HOME` and a cold V8 compile cache are two causes, so
 * the matrix varies them independently and adds an inert control. The 200 ms budget in `plans/03-harness.md` is a claim
 * about a cold CLI start; a run that quietly reuses yesterday's home, or a cache primed by a different build, measures
 * neither. `apps/cli/bench/perf-2026-11-27.py` varied the home (`cold`) and the compile cache (`cached`) as two separate
 * modes, one at a time; this driver runs all four cells of one matrix, on one build, in one pass, so the four numbers are
 * comparable.
 *
 * Build the artifact once, then measure it:
 *
 *     node apps/cli/build.ts --no-binaries --no-web --out-dir /tmp/chs/dist
 *     node apps/cli/bench/cold-home-startup.ts --artifact /tmp/chs/dist/mao.mjs --root /tmp/chs/run-1 --runs 7
 *
 * `--root` must be new: a fresh home is one that does not exist yet, and a reused one that this run seeded. The priming
 * home and the primed compile cache are used only to prepare the reused cells — no cell measures them, which is what
 * keeps "the home was already warm" and "V8 already compiled this build" two separate reasons for a number.
 *
 * A fresh installation home is **not** a cold kernel page cache: nothing here drops caches, asks for `sudo` or touches the
 * shared cache, so the artifact's own pages stay warm between cells on purpose. Rotating the cells every round (cell `i`
 * starts round `i`) spreads that warmth and any drift in the machine's load across all of them.
 *
 * A sample is only a sample once its child exited 0 and its answer is the one that cell must produce: a fresh home answers
 * no threads, a reused home answers the seeded one, the control prints a version line and creates no home. A refusal is
 * never a fast row. This bench asserts nothing about wall time; `apps/cli/bench/cold-home-startup.md` holds the numbers and
 * `apps/cli/test/cold-home-startup-bench.test.ts` holds the matrix and the refusals.
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Clock, Console, Effect, FileSystem, Path, Result, Schema, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/** One command a cold installation pays for, and the answer that proves the cell read the home it claims. */
interface Workload {
  readonly name: string
  /** The directory name a fresh home for this workload gets: two fresh cells never share one. */
  readonly slug: string
  readonly argv: ReadonlyArray<string>
  /** `threads`: the paged `--json` answer. `version`: the control, which answers from the entry and reads no home. */
  readonly answer: 'threads' | 'version'
}

const threadsList: Workload = { name: 'threads list --json', slug: 'threads-list-json', argv: ['threads', 'list', '--json'], answer: 'threads' }
/** Inert by construction: `main.ts` answers `--version` before it loads `start.ts`, so no home is touched. */
const version: Workload = { name: '--version', slug: 'version', argv: ['--version'], answer: 'version' }

export const homeStates = ['fresh', 'reused'] as const
export type HomeState = (typeof homeStates)[number]

export const cacheStates = ['off', 'primed'] as const
export type CacheState = (typeof cacheStates)[number]

export interface Case {
  readonly workload: Workload
  readonly home: HomeState
  readonly cache: CacheState
}

/** The label every sample and every refusal carries. */
export const idOf = (cell: Case): string => `${cell.workload.name} · ${cell.home} home · cache ${cell.cache}`

/**
 * Four cells cross the two causes; the fifth is the control. A matrix that dropped the primed-cache column would read a
 * compile-cache win as a home effect, and one that dropped the fresh row would read yesterday's SQLite as a cold start.
 */
export const cases: ReadonlyArray<Case> = [
  ...homeStates.flatMap(home => cacheStates.map(cache => ({ workload: threadsList, home, cache }) satisfies Case)),
  { workload: version, home: 'fresh', cache: 'off' },
]

/** The one case a label names, for a caller that asserts on a row rather than the whole matrix. */
export const caseOf = (options: { readonly workload: string; readonly home: HomeState; readonly cache: CacheState }): Case => {
  const found = cases.find(cell => cell.workload.name === options.workload && cell.home === options.home && cell.cache === options.cache)
  if (found === undefined) throw new Error(`no case ${options.workload} · ${options.home} home · cache ${options.cache}`)
  return found
}

export interface PlannedCase {
  readonly case: Case
  /** `NOTRECODE_HOME` for this cell: its own directory when `fresh`, the seeded one when `reused`. */
  readonly home: string
  /** `NODE_COMPILE_CACHE` for this cell, or `null` so the variable is absent and the cache stays cold. */
  readonly cache: string | null
  readonly project: string
}

export interface Plan {
  readonly artifact: string
  readonly root: string
  /** Invocations per cell: one round is one invocation of every cell, in the round's rotated order. */
  readonly runs: number
  /** A home and a compile cache prepared by this artifact and measured by no cell. */
  readonly primingHome: string
  readonly reusedHome: string
  readonly primedCache: string
  readonly project: string
  readonly cases: ReadonlyArray<PlannedCase>
}

class ColdHomeRefusal extends Schema.TaggedError<ColdHomeRefusal>()('ColdHomeRefusal', {
  message: Schema.String,
  hint: Schema.String,
}) {}
export type Refusal = ColdHomeRefusal

const usage = 'node apps/cli/bench/cold-home-startup.ts --artifact <dist/mao.mjs> --root <new directory> [--runs <samples>]'

const refused = (message: string, hint: string): Refusal => new ColdHomeRefusal({ message, hint })

const matrixHint = 'Keep one home per fresh cell and the priming home out of the matrix: a shared home measures the seed, not the first boot.'

/**
 * Where one cell's home lives. A fresh cell gets a directory of its own, named after what only it varies; both reused
 * cells share the home this run seeded. The priming home is a third thing, never a cell.
 */
const homeOf = (root: string, path: Path.Path, cell: Case): string =>
  cell.home === 'reused' ? path.join(root, 'homes', 'reused') : path.join(root, 'homes', `fresh-${cell.workload.slug}-${cell.cache}`)

/**
 * The four paths and the cells that read them, before anything is created: the shape a report is reproducible from.
 * `validatePlan` is the guard that a later edit to `homeOf` cannot quietly fold two cells into one directory.
 */
export const planOf = (options: { readonly artifact: string; readonly root: string; readonly runs: number }): Effect.Effect<Plan, never, Path.Path> =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const project = path.join(options.root, 'project')
    const primedCache = path.join(options.root, 'compile-cache')
    return {
      artifact: options.artifact,
      root: options.root,
      runs: options.runs,
      primingHome: path.join(options.root, 'homes', 'priming'),
      reusedHome: path.join(options.root, 'homes', 'reused'),
      primedCache,
      project,
      cases: cases.map(cell => ({
        case: cell,
        home: homeOf(options.root, path, cell),
        cache: cell.cache === 'primed' ? primedCache : null,
        project,
      })),
    } satisfies Plan
  })

/**
 * The matrix must stay a matrix: every fresh cell owns a directory no other cell and no priming step reads, the reused
 * cells read exactly the seeded home, and a cell whose cache is off names no cache directory. Refused rather than
 * reordered, so the report cannot silently describe four cells while two of them shared a home.
 */
export const validatePlan = (plan: Plan): Result.Result<Plan, Refusal> =>
  Result.gen(function* () {
    for (const planned of plan.cases) {
      const label = idOf(planned.case)
      if (planned.case.home === 'fresh' && planned.home === plan.primingHome)
        return yield* Result.fail(
          refused(`${label} would measure the priming home ${planned.home}`, `Prime the compile cache from a scratch home, never from a cell: ${matrixHint}`),
        )
      if (planned.case.home === 'fresh' && planned.home === plan.reusedHome)
        return yield* Result.fail(refused(`${label} would measure the reused home ${planned.home}`, matrixHint))
      const twin = plan.cases.find(other => other !== planned && other.home === planned.home)
      if (twin !== undefined && planned.case.home === 'fresh')
        return yield* Result.fail(refused(`${label} shares the home ${planned.home} with ${idOf(twin.case)}`, matrixHint))
      if (planned.case.cache === 'off' && planned.cache !== null)
        return yield* Result.fail(
          refused(
            `${label} names the cache ${planned.cache} with its cache off`,
            'A cell with its cache off must not inherit one: leave NODE_COMPILE_CACHE unset.',
          ),
        )
      if (planned.case.cache === 'primed' && planned.cache === null)
        return yield* Result.fail(refused(`${label} is primed but names no cache directory`, 'Point every primed cell at the one cache this run primed.'))
    }
    return plan
  })

export interface Request {
  readonly artifact: string
  readonly root: string
  readonly runs: number
}

const knownFlags = new Set(['--artifact', '--root', '--runs'])

const valueOf = (argv: ReadonlyArray<string>, flag: string): Result.Result<string, Refusal> => {
  const indexes = argv.flatMap((arg, index) => (arg === flag ? [index] : []))
  if (indexes.length === 0) return Result.fail(refused(`${flag} is required`, usage))
  if (indexes.length > 1) return Result.fail(refused(`${flag} was passed ${indexes.length} times`, usage))
  const value = argv[(indexes[0] ?? 0) + 1]
  if (value === undefined || value.startsWith('--')) return Result.fail(refused(`${flag} needs a path`, usage))
  return Result.succeed(value)
}

/** `--root` is required and must be new: a second pass over the same root would measure homes that already exist. */
export const parseRequest = (argv: ReadonlyArray<string>): Result.Result<Request, Refusal> =>
  Result.gen(function* () {
    const unknown = argv.filter((arg, index) => arg.startsWith('--') && !knownFlags.has(arg) && argv[index - 1]?.startsWith('--') !== true)
    const firstUnknown = unknown[0]
    if (firstUnknown !== undefined) return yield* Result.fail(refused(`${firstUnknown} is not a flag of this bench`, usage))
    const artifact = yield* valueOf(argv, '--artifact')
    const root = yield* valueOf(argv, '--root')
    const runsFlag = argv.indexOf('--runs')
    const rawRuns = runsFlag === -1 ? undefined : argv[runsFlag + 1]
    if (runsFlag !== -1 && rawRuns === undefined) return yield* Result.fail(refused('--runs needs a sample count', usage))
    const runs = rawRuns === undefined ? 5 : Number(rawRuns)
    if (!Number.isInteger(runs) || runs < 1)
      return yield* Result.fail(
        refused(`--runs must be a whole number of samples, not ${String(rawRuns)}`, `Pass --runs 7 for seven samples per cell: ${usage}`),
      )
    return { artifact, root, runs } satisfies Request
  })

/** One round's order: cell `i` opens round `i`, so the cell that ran first on a warming machine is last in the next. */
export const roundOrder = (cells: ReadonlyArray<PlannedCase>, round: number): ReadonlyArray<PlannedCase> =>
  cells.length === 0
    ? []
    : Array.from({ length: cells.length }, (_, index) => cells[(index + round) % cells.length]).flatMap(cell => (cell === undefined ? [] : [cell]))

/** Every sample of the pass, round by round. */
export const roundsOf = (plan: Plan): ReadonlyArray<ReadonlyArray<PlannedCase>> =>
  Array.from({ length: plan.runs }, (_, round) => roundOrder(plan.cases, round))

/**
 * The environment one invocation runs in: the cell's home, never one inherited from the caller, and no
 * `NODE_COMPILE_CACHE` at all when the cell's cache is off — an empty value would be a cache under a cold name.
 */
export const environmentOf = (plan: Plan, cell: PlannedCase) => {
  const base = { NOTRECODE_HOME: cell.home, NOTRECODE_PROJECT: cell.project, NOTRECODE_SHARED_SERVER: 'off' }
  return cell.cache === null ? base : { ...base, NODE_COMPILE_CACHE: cell.cache }
}

const encoded = new TextEncoder()

/** The version line `main.ts` prints: the package version, and the build's commit when the bundle carries one. */
const versionAnswer = /^mao \d+\.\d+\.\d+( \(source [0-9a-f]{12}\))?$/u

/** `threads list --json` as the contract declares it; anything else is not the answer this cell claims to measure. */
const ThreadsAnswer = Schema.Struct({
  threads: Schema.Array(Schema.Struct({ id: Schema.String })),
  next: Schema.optional(Schema.NullOr(Schema.String)),
})

export interface Run {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
}

/**
 * The answer this cell must have printed. A fresh home answers no threads and a reused home answers the seeded one, so a
 * cell that read a neighbour's home is refused here instead of timing faster; the control prints a version line.
 */
export const answerOf = (cell: PlannedCase, run: Run): Result.Result<number | null, Refusal> => {
  const label = idOf(cell.case)
  if (run.exitCode !== 0)
    return Result.fail(
      refused(
        `${label} exited ${run.exitCode}`,
        `Run the artifact by hand to see why (stderr: ${run.stderr.trim().slice(0, 400)}): a failed invocation has no startup time to compare.`,
      ),
    )
  if (cell.case.workload.answer === 'version') {
    const line = run.stdout.trim()
    if (!versionAnswer.test(line))
      return Result.fail(
        refused(
          `${label} printed ${JSON.stringify(line.slice(0, 200))}, not a version line`,
          'The control must answer from the entry (`main.ts`) alone: a build that boots for `--version` is not inert.',
        ),
      )
    return Result.succeed(null)
  }
  const decoded = Schema.decodeUnknownResult(Schema.fromJsonString(ThreadsAnswer))(run.stdout)
  if (Result.isFailure(decoded))
    return Result.fail(
      refused(
        `${label} printed no \`threads list --json\` answer`,
        'Check the artifact is this CLI and that `mao threads list --json` prints `{"threads":[…],"next":…}`: an undecodable answer measures a missing output, not a startup.',
      ),
    )
  const threads = decoded.success.threads.length
  if (cell.case.home === 'fresh' ? threads !== 0 : threads < 1)
    return Result.fail(
      refused(
        `${label} answered ${threads} thread(s) on its ${cell.case.home} home`,
        cell.case.home === 'fresh'
          ? 'A fresh home answers no threads: this cell read a home someone else prepared.'
          : 'The reused home must answer the thread this run seeded, or the seed never landed.',
      ),
    )
  return Result.succeed(threads)
}

interface Sample {
  readonly millis: number
  readonly bytes: number
  /** Threads the cell answered; `null` for the control, whose answer is a version line. */
  readonly threads: number | null
  /** Whether the cell's home existed after the invocation: the control must leave none behind. */
  readonly homeExists: boolean
}

export interface Measurement {
  readonly cell: PlannedCase
  readonly sample: Sample
}

/** A platform error on the scratch root is a refusal: an unreadable root measures nothing, and a stack trace names no next step. */
const rootRefusal = (file: string, error: { readonly message: string }): Refusal =>
  refused(`the scratch path ${file} could not be read`, `${error.message}: give --root a directory this process can write.`)

const spawnRefusal = (cell: PlannedCase, error: { readonly message: string }): Refusal =>
  refused(`${idOf(cell.case)} could not run`, `${error.message}: build the artifact with the recipe at the top of this file before measuring.`)

/** One invocation: timed around the child, then held to the answer its cell must produce. */
const runOnce = (options: {
  readonly plan: Plan
  readonly cell: PlannedCase
}): Effect.Effect<Measurement, Refusal, ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const argv = [options.plan.artifact, ...options.cell.case.workload.argv]
    const started = yield* Clock.currentTimeNanos
    const run = yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make('node', argv, {
            cwd: options.cell.project,
            env: environmentOf(options.plan, options.cell),
            extendEnv: true,
          }),
        )
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
          { concurrency: 'unbounded' },
        )
        return { stdout, stderr, exitCode }
      }),
    ).pipe(Effect.mapError(error => spawnRefusal(options.cell, error)))
    const finished = yield* Clock.currentTimeNanos
    const threads = yield* Result.match(answerOf(options.cell, run), {
      onFailure: refusal => Effect.fail(refusal),
      onSuccess: Effect.succeed,
    })
    const homeExists = yield* fs.exists(options.cell.home).pipe(Effect.mapError(error => rootRefusal(options.cell.home, error)))
    if (options.cell.case.workload.answer === 'version' && homeExists)
      return yield* refused(
        `${idOf(options.cell.case)} created the home ${options.cell.home}`,
        'The control reads no home: if `--version` boots a runtime, it is not a control and the row it lands in means nothing.',
      )
    return {
      cell: options.cell,
      sample: { millis: Number(finished - started) / 1_000_000, bytes: encoded.encode(run.stdout).length, threads, homeExists },
    } satisfies Measurement
  })

export interface Priming {
  /** The thread the reused home holds: every reused cell must answer it. */
  readonly seeded: string
  /** Files the primed compile cache holds: zero would make the primed column a second cold one. */
  readonly cached: number
}

/**
 * A compile cache counts as primed only when the artifact wrote into it: Node creates the directory itself, so an empty
 * directory is the ordinary state of a cold run and must not be read as a primed one.
 */
export const checkPrimed = (plan: Plan): Effect.Effect<number, Refusal, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    if (!plan.cases.some(planned => planned.cache === plan.primedCache)) return 0
    const cached = yield* fs.exists(plan.primedCache).pipe(Effect.mapError(error => rootRefusal(plan.primedCache, error)))
    if (!cached)
      return yield* refused(
        `the compile cache ${plan.primedCache} does not exist`,
        'Prime it with the same artifact before measuring: `NODE_COMPILE_CACHE=<dir> node <artifact> threads list --json` on a scratch home.',
      )
    const files = yield* fs.readDirectory(plan.primedCache).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    if (files.length === 0)
      return yield* refused(
        `the compile cache ${plan.primedCache} is empty`,
        'Node writes it on the first run of the artifact: a primed cell that finds it empty is measuring a cold cache under a warm name.',
      )
    return files.length
  })

/**
 * Prepare what the reused cells read, and nothing they measure: seed the reused home's one thread, then prime the compile
 * cache from the scratch priming home with the same argv. A fresh home that already exists is refused — the root is not
 * new — because "fresh" is the whole claim of the fresh row.
 */
export const prime = (plan: Plan): Effect.Effect<Priming, Refusal, ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    yield* fs.makeDirectory(plan.project, { recursive: true }).pipe(Effect.mapError(error => rootRefusal(plan.project, error)))
    for (const planned of plan.cases.filter(planned => planned.case.home === 'fresh'))
      if (yield* fs.exists(planned.home).pipe(Effect.mapError(error => rootRefusal(planned.home, error))))
        return yield* refused(
          `the fresh home ${planned.home} already exists`,
          'Pass a --root this run has never used: a home that exists is a reused one, whatever the cell is called.',
        )
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const run = (home: string, cache: string | null, argv: ReadonlyArray<string>) =>
      Effect.scoped(
        Effect.gen(function* () {
          const child = yield* spawner.spawn(
            ChildProcess.make('node', [plan.artifact, ...argv], {
              cwd: plan.project,
              env: {
                NOTRECODE_HOME: home,
                NOTRECODE_PROJECT: plan.project,
                NOTRECODE_SHARED_SERVER: 'off',
                ...(cache === null ? {} : { NODE_COMPILE_CACHE: cache }),
              },
              extendEnv: true,
            }),
          )
          const [stdout, stderr, exitCode] = yield* Effect.all(
            [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
            { concurrency: 'unbounded' },
          )
          if (exitCode !== 0)
            return yield* refused(
              `priming ${home} failed with exit ${exitCode}`,
              `${stderr.trim().slice(0, 400)}: the artifact must run before it can be measured.`,
            )
          return stdout
        }),
      ).pipe(
        Effect.mapError(error =>
          error instanceof ColdHomeRefusal ? error : refused(`priming ${home} could not run`, `${error.message}: build the artifact before measuring.`),
        ),
      )
    const seeded = (yield* run(plan.reusedHome, null, ['threads', 'new', 'cold-home-seed'])).split('\n')[0]?.trim() ?? ''
    if (plan.cases.some(planned => planned.cache === plan.primedCache)) yield* run(plan.primingHome, plan.primedCache, threadsList.argv)
    const cached = yield* checkPrimed(plan)
    return { seeded, cached } satisfies Priming
  })

/** Every sample of the pass, rotating the cells each round and never running two invocations at once. */
export const measure = (options: {
  readonly plan: Plan
}): Effect.Effect<ReadonlyArray<Measurement>, Refusal, ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const measurements: Array<Measurement> = []
    for (const round of roundsOf(options.plan)) for (const cell of round) measurements.push(yield* runOnce({ plan: options.plan, cell }))
    return measurements
  })

/** A sorted index, never an average: the convention `bench/generated-table.ts` uses. */
const percentile = (samples: ReadonlyArray<number>, q: number): number => {
  const sorted = [...samples].toSorted((left, right) => left - right)
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? Number.NaN
}

/** The cold CLI budget of `plans/03-harness.md`; this bench reports against it and asserts nothing about it. */
export const bootBudgetMillis = 200

export interface Row {
  readonly cell: string
  readonly home: HomeState
  readonly cache: CacheState
  readonly samples: number
  /** The fastest sample: the budget is a claim that a boot *can* be that fast, and the acceptance test reads it the same way. */
  readonly best: number
  readonly p50: number
  readonly p90: number
  /** The distinct answers the column printed: more than one means the cells did not agree with each other. */
  readonly threads: ReadonlyArray<number | null>
  readonly homeExists: boolean
}

/** One row per cell, not per round: the rotation is a control, not a column. */
export const rowsOf = (measurements: ReadonlyArray<Measurement>): ReadonlyArray<Row> =>
  measurements.length === 0
    ? []
    : [...new Set(measurements.map(measurement => measurement.cell.case))].map(cell => {
        const samples = measurements.filter(measurement => measurement.cell.case === cell).map(measurement => measurement.sample)
        return {
          cell: idOf(cell),
          home: cell.home,
          cache: cell.cache,
          samples: samples.length,
          best: percentile(
            samples.map(sample => sample.millis),
            0,
          ),
          p50: percentile(
            samples.map(sample => sample.millis),
            0.5,
          ),
          p90: percentile(
            samples.map(sample => sample.millis),
            0.9,
          ),
          threads: [...new Set(samples.map(sample => sample.threads))],
          homeExists: samples.every(sample => sample.homeExists),
        } satisfies Row
      })

const column = (value: string, width: number, align: 'left' | 'right' = 'left') => (align === 'left' ? value.padEnd(width) : value.padStart(width))

/** The report as one plain table: the numbers a reader copies into `cold-home-startup.md`, with the budget beside them. */
export const table = (rows: ReadonlyArray<Row>, budgetMillis: number = bootBudgetMillis): string => {
  const header = [
    column('cell', 40),
    column('home', 7),
    column('cache', 7),
    column('n', 4, 'right'),
    column('best ms', 9, 'right'),
    column('p50 ms', 9, 'right'),
    column('p90 ms', 9, 'right'),
    column('threads', 9, 'right'),
    column('home made', 10, 'right'),
    column(`vs ${budgetMillis} ms`.padEnd(11), 11, 'right'),
  ].join('  ')
  const body = rows.map(row =>
    [
      column(row.cell, 40),
      column(row.home, 7),
      column(row.cache, 7),
      column(String(row.samples), 4, 'right'),
      column(row.best.toFixed(1), 9, 'right'),
      column(row.p50.toFixed(1), 9, 'right'),
      column(row.p90.toFixed(1), 9, 'right'),
      column(row.threads.map(threads => (threads === null ? '-' : String(threads))).join('|'), 9, 'right'),
      column(row.homeExists ? 'yes' : 'no', 10, 'right'),
      column(row.best < budgetMillis ? 'under' : 'over', 11, 'right'),
    ].join('  '),
  )
  return [header, ...body].join('\n')
}

const program = Effect.gen(function* () {
  const argv = yield* (yield* Stdio.Stdio).args
  const request = yield* Result.match(parseRequest(argv), {
    onFailure: refusal => Effect.fail(refusal),
    onSuccess: Effect.succeed,
  })
  const plan = yield* planOf(request)
  yield* Result.match(validatePlan(plan), { onFailure: refusal => Effect.fail(refusal), onSuccess: Effect.succeed })
  yield* Console.log(`artifact ${plan.artifact} · root ${plan.root} · ${plan.runs} samples per cell · ${plan.cases.length} cells`)
  const priming = yield* prime(plan)
  yield* Console.log(`priming home ${plan.primingHome} (never measured) · primed cache ${priming.cached} files · reused home seeded with ${priming.seeded}`)
  const measurements = yield* measure({ plan })
  yield* Console.log(table(rowsOf(measurements)))
  yield* Console.log(`budget ${bootBudgetMillis} ms from plans/03-harness.md · reported, not asserted · fresh home is not a cold page cache`)
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
