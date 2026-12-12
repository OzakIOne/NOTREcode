/* oxlint-disable antislop/no-export-bag -- bench/ is evidence, not product code: these are the cells, the argv reader and the runner one report is reproduced from, and a namespace class would only add a level between the test and the matrix it asserts. */
/**
 * What the generated command table costs a *shipped* `mao`: two prebuilt artifacts per runtime, one normal and one with
 * the generated rows removed for this measurement only, run alternately so the machine's load lands on both sides.
 * `apps/cli/bench/generated-table.ts` times the same work in process, from sources; this times the delivered commands.
 *
 * Build the pair once, in temporary build directories — nothing here patches a source tree:
 *
 *     node apps/cli/build.ts --no-web --out-dir /tmp/gcs/normal                        # artifact A
 *     # artifact B: the same commit in a scratch `git worktree`, with the first statement of `generatedFor.args` in
 *     # `src/exposed/load.ts` returning `generatedCommands.none`, so the table is never planned there; the patch is
 *     # never committed.
 *     node apps/cli/build.ts --no-web --out-dir /tmp/gcs/none
 *
 * Both builds carry `mao.mjs` (the Node bundle) and `mao-bun-bytecode` (the Bun binary). Then, on a home whose manifest
 * is current (one `mao health list --json` there, with either artifact):
 *
 *     NOTRECODE_HOME=<home> node apps/cli/bench/generated-command-startup.ts \
 *       --node-a /tmp/gcs/normal/mao.mjs --node-b /tmp/gcs/none/mao.mjs \
 *       --bun-a /tmp/gcs/normal/mao-bun-bytecode --bun-b /tmp/gcs/none/mao-bun-bytecode --runs 15
 *
 * The three workloads are the ones a shell pays between keystrokes and a lost user pays on `--help`: the root `--help`
 * (lists the table), `ops --help` (a hand-written group's help), and `completions zsh` (a static script). Every cell runs
 * `--runs` pairs per side in the order it names (`a-first` or `b-first`), so both orders contribute samples to every
 * column, and records stdout bytes, p50/p90 and whether stderr carried the opt-in boot table. A side that exits nonzero
 * or prints nothing fails the run: a faster failure is not a measurement.
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Clock, Console, Effect, Result, Schema, Stdio, Stream } from 'effect'

/** One command a person's shell runs between keystrokes, or the `--help` they type when nothing answers. */
export interface Workload {
  readonly name: string
  readonly argv: ReadonlyArray<string>
}

/** The delivered commands T7 claims nothing about, plus the control that reads no manifest. */
export const workloads: ReadonlyArray<Workload> = [
  { name: '--help', argv: ['--help'] },
  { name: 'ops --help', argv: ['ops', '--help'] },
  { name: 'completions zsh', argv: ['completions', 'zsh'] },
]

/** The artifact A is the tree's own build; `node` runs `mao.mjs`, `bun` a bytecode binary spawned directly. */
export const runtimes = ['node', 'bun'] as const
export type Runtime = (typeof runtimes)[number]

/** Which artifact goes first in a pair. Both orders exist so a pass cannot be read as an order effect. */
export const orders = ['a-first', 'b-first'] as const
export type Order = (typeof orders)[number]

export type Side = 'a' | 'b'

const sides: ReadonlyArray<Side> = ['a', 'b']

export interface Cell {
  readonly runtime: Runtime
  readonly workload: Workload
  readonly order: Order
}

/** `<runtime> · <workload> · <order>`, the label every sample and every refusal carries. */
export const idOf = (cell: Cell): string => `${cell.runtime} · ${cell.workload.name} · ${cell.order}`

/** Runtime × workload × order: twelve cells, and every one of them runs. */
export const cells: ReadonlyArray<Cell> = runtimes.flatMap(runtime => workloads.flatMap(workload => orders.map(order => ({ runtime, workload, order }))))

interface Artifacts {
  readonly a: string
  readonly b: string
}

export interface BenchPlan {
  readonly artifacts: Readonly<Record<Runtime, Artifacts>>
  /** Invocations per side per cell: each pair is one A and one B, in the cell's order. */
  readonly pairs: number
  /** Set `NOTRECODE_BOOT_TRACE=1` for every invocation, so each sample records whether the phase table was written. */
  readonly bootTrace: boolean
}

class BenchRefusal extends Schema.TaggedError<BenchRefusal>()('BenchRefusal', {
  message: Schema.String,
  hint: Schema.String,
}) {}
export type Refusal = BenchRefusal

const usage =
  'node apps/cli/bench/generated-command-startup.ts --node-a <mao.mjs> --node-b <mao.mjs> --bun-a <mao-bun> --bun-b <mao-bun> [--runs <pairs>] [--boot-trace]'

const refused = (message: string) =>
  new BenchRefusal({
    message,
    hint: `Pass both artifacts of each runtime, from the build recipe at the top of this file: ${usage}`,
  })

/** The flag's value, or a refusal when it is missing: a plan with one artifact is not a comparison. */
const valueOf = (argv: ReadonlyArray<string>, flag: string): Result.Result<string, Refusal> => {
  const indexes = argv.flatMap((arg, index) => (arg === flag ? [index] : []))
  if (indexes.length === 0) return Result.fail(refused(`${flag} is required`))
  if (indexes.length > 1) return Result.fail(refused(`${flag} was passed ${indexes.length} times`))
  const value = argv[(indexes[0] ?? 0) + 1]
  if (value === undefined || value.startsWith('--')) return Result.fail(refused(`${flag} needs a path`))
  return Result.succeed(value)
}

const knownFlags = new Set(['--node-a', '--node-b', '--bun-a', '--bun-b', '--runs', '--boot-trace'])

/**
 * The argv a report is reproducible from, or the one sentence that says what is missing. Unknown flags are refused
 * rather than ignored: a typo would otherwise measure the default plan and be written down as what was asked for.
 */
export const parsePlan = (argv: ReadonlyArray<string>): Result.Result<BenchPlan, Refusal> =>
  Result.gen(function* () {
    const unknown = argv.filter((arg, index) => arg.startsWith('--') && !knownFlags.has(arg) && !argv[index - 1]?.startsWith('--'))
    const firstUnknown = unknown[0]
    if (firstUnknown !== undefined) return yield* Result.fail(refused(`${firstUnknown} is not a flag of this bench`))
    const paths = {
      nodeA: yield* valueOf(argv, '--node-a'),
      nodeB: yield* valueOf(argv, '--node-b'),
      bunA: yield* valueOf(argv, '--bun-a'),
      bunB: yield* valueOf(argv, '--bun-b'),
    }
    const runsFlag = argv.indexOf('--runs')
    const rawPairs = runsFlag === -1 ? undefined : argv[runsFlag + 1]
    if (runsFlag !== -1 && rawPairs === undefined) return yield* Result.fail(refused('--runs needs a pair count'))
    const pairs = rawPairs === undefined ? 10 : Number(rawPairs)
    if (!Number.isInteger(pairs) || pairs < 1)
      return yield* Result.fail(
        new BenchRefusal({
          message: `--runs must be a whole number of pairs, not ${String(rawPairs)}`,
          hint: `Pass --runs 15 for fifteen A/B pairs per cell: ${usage}`,
        }),
      )
    return {
      artifacts: {
        node: { a: paths.nodeA, b: paths.nodeB },
        bun: { a: paths.bunA, b: paths.bunB },
      },
      pairs,
      bootTrace: argv.includes('--boot-trace'),
    } satisfies BenchPlan
  })

/**
 * The command one sample runs. A Node artifact is a bundle the runtime starts; a Bun artifact is the executable itself,
 * which is why the two runtimes are two shapes and not a flag on one.
 */
export const invocationOf = (plan: BenchPlan, cell: Cell, side: Side): { readonly command: string; readonly args: ReadonlyArray<string> } => {
  const artifact = plan.artifacts[cell.runtime][side]
  return cell.runtime === 'node' ? { command: 'node', args: [artifact, ...cell.workload.argv] } : { command: artifact, args: [...cell.workload.argv] }
}

/** The pairs in the order the cell names, so a whole cell is one alternating sequence. */
export const sidesInOrder = (order: Order): ReadonlyArray<Side> => (order === 'a-first' ? sides : [...sides].reverse())

interface Sample {
  readonly side: Side
  readonly millis: number
  /** Bytes the invocation wrote on stdout: a cell whose output shrank is not the same work. */
  readonly bytes: number
  readonly bootTrace: boolean
}

export interface Measurement {
  readonly cell: Cell
  readonly samples: ReadonlyArray<Sample>
}

const encoder = new TextEncoder()

/**
 * One invocation must exit zero and print something. Either failure is a refusal: a `mao` that dies early, or one whose
 * output went missing, is faster than the command it was supposed to run and would tilt the column it lands in.
 */
const runOnce = (options: {
  readonly plan: BenchPlan
  readonly cell: Cell
  readonly side: Side
  readonly env?: Record<string, string> | undefined
  readonly cwd?: string | undefined
}): Effect.Effect<Sample, Refusal, ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const { command, args } = invocationOf(options.plan, options.cell, options.side)
    const started = yield* Clock.currentTimeNanos
    const run = yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(ChildProcess.make(command, [...args], { cwd: options.cwd, env: options.env, extendEnv: true }))
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
          { concurrency: 'unbounded' },
        )
        return { stdout, stderr, exitCode }
      }),
    )
    const finished = yield* Clock.currentTimeNanos
    if (run.exitCode !== 0)
      return yield* new BenchRefusal({
        message: `${idOf(options.cell)} · ${options.side} exited ${run.exitCode}`,
        hint: `Run the same artifact by hand to see why it failed (${command} ${[...args].join(' ')}): a failed invocation has no startup time to compare.`,
      })
    const bytes = encoder.encode(run.stdout).length
    if (bytes === 0)
      return yield* new BenchRefusal({
        message: `${idOf(options.cell)} · ${options.side} printed nothing on stdout`,
        hint: 'Check the artifact is this CLI and that its home has a current manifest: an empty answer measures a missing output, not a startup.',
      })
    return {
      side: options.side,
      millis: Number(finished - started) / 1_000_000,
      bytes,
      bootTrace: run.stderr.includes('mao boot phases'),
    }
  }).pipe(
    Effect.mapError(error =>
      error instanceof BenchRefusal
        ? error
        : new BenchRefusal({
            message: `${idOf(options.cell)} · ${options.side} could not run`,
            hint: `${error.message}: build both artifacts of that runtime (the recipe at the top of this file) before measuring.`,
          }),
    ),
  )

/**
 * One cell: `pairs` pairs, each pair alternating in the cell's order, one after another on purpose — each sample is one
 * invocation of the same command, and a concurrent pair would measure the machine's scheduler.
 */
export const measure = (options: {
  readonly plan: BenchPlan
  readonly cell: Cell
  readonly env?: Record<string, string> | undefined
  readonly cwd?: string | undefined
}): Effect.Effect<Measurement, Refusal, ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.gen(function* () {
    const env = options.plan.bootTrace ? { ...options.env, NOTRECODE_BOOT_TRACE: '1' } : options.env
    const samples: Array<Sample> = []
    for (let pair = 0; pair < options.plan.pairs; pair++)
      for (const side of sidesInOrder(options.cell.order)) samples.push(yield* runOnce({ plan: options.plan, cell: options.cell, side, env, cwd: options.cwd }))
    return { cell: options.cell, samples }
  })

/** The p50 and p90 of a column, on the convention `bench/generated-table.ts` uses: a sorted index, never an average. */
export const percentile = (samples: ReadonlyArray<number>, q: number): number => {
  const sorted = [...samples].toSorted((left, right) => left - right)
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? Number.NaN
}

export interface Row {
  readonly runtime: Runtime
  readonly workload: string
  readonly side: Side
  readonly samples: number
  readonly p50: number
  readonly p90: number
  /** The distinct stdout sizes the column printed: more than one means the commands did not agree with each other. */
  readonly bytes: ReadonlyArray<number>
  readonly bootTrace: boolean
}

/** One row per runtime × workload × side, both orders merged: the order is a control, not a column. */
export const rowsOf = (measurements: ReadonlyArray<Measurement>): ReadonlyArray<Row> => {
  const rows: Array<Row> = []
  for (const runtime of runtimes)
    for (const workload of workloads)
      for (const side of sides) {
        const samples = measurements
          .filter(measurement => measurement.cell.runtime === runtime && measurement.cell.workload.name === workload.name)
          .flatMap(measurement => measurement.samples)
          .filter(sample => sample.side === side)
        if (samples.length === 0) continue
        rows.push({
          runtime,
          workload: workload.name,
          side,
          samples: samples.length,
          p50: percentile(
            samples.map(sample => sample.millis),
            0.5,
          ),
          p90: percentile(
            samples.map(sample => sample.millis),
            0.9,
          ),
          bytes: [...new Set(samples.map(sample => sample.bytes))].toSorted((left, right) => left - right),
          bootTrace: samples.every(sample => sample.bootTrace),
        })
      }
  return rows
}

const column = (value: string, width: number, align: 'left' | 'right' = 'left') => (align === 'left' ? value.padEnd(width) : value.padStart(width))

/** The report as one plain table: the numbers a reader copies into `generated-command-startup.md`, and its provenance. */
export const table = (rows: ReadonlyArray<Row>): string => {
  const header = [
    column('runtime', 8),
    column('workload', 16),
    column('side', 4),
    column('n', 4, 'right'),
    column('p50 ms', 9, 'right'),
    column('p90 ms', 9, 'right'),
    column('stdout bytes', 13, 'right'),
    column('boot trace', 10, 'right'),
  ].join('  ')
  const body = rows.map(row =>
    [
      column(row.runtime, 8),
      column(row.workload, 16),
      column(row.side, 4),
      column(String(row.samples), 4, 'right'),
      column(row.p50.toFixed(1), 9, 'right'),
      column(row.p90.toFixed(1), 9, 'right'),
      column(row.bytes.join('|'), 13, 'right'),
      column(row.bootTrace ? 'yes' : 'no', 10, 'right'),
    ].join('  '),
  )
  return [header, ...body].join('\n')
}

const program = Effect.gen(function* () {
  const argv = yield* (yield* Stdio.Stdio).args
  const plan = yield* Result.match(parsePlan(argv), {
    onFailure: refusal => Effect.fail(refusal),
    onSuccess: Effect.succeed,
  })
  yield* Console.log(
    `artifacts A node ${plan.artifacts.node.a} · B node ${plan.artifacts.node.b} · A bun ${plan.artifacts.bun.a} · B bun ${plan.artifacts.bun.b}`,
  )
  yield* Console.log(`${plan.pairs} pairs per side per cell · ${cells.length} cells · boot trace ${plan.bootTrace ? 'recorded' : 'off'}`)
  const measurements: Array<Measurement> = []
  // One cell after another: the machine's load is shared by both sides of a cell, not raced inside it.
  for (const cell of cells) measurements.push(yield* measure({ plan, cell }))
  yield* Console.log(table(rowsOf(measurements)))
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
