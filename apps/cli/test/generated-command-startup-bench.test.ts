import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Result, type PlatformError, type Scope } from 'effect'
import {
  cells,
  idOf,
  measure,
  orders,
  parsePlan,
  percentile,
  rowsOf,
  runtimes,
  sidesInOrder,
  table,
  workloads,
  invocationOf,
  type BenchPlan,
  type Cell,
  type Measurement,
  type Runtime,
} from '../bench/generated-command-startup.ts'

/**
 * The bench driver is the only place the delivered commands' cost is measured, so what it refuses to measure matters as
 * much as what it prints: an artifact that exits nonzero, a cell that prints nothing and an argv that names one artifact
 * of a pair are all failures, not faster numbers. Everything here runs real child processes — a bundle behind `node`, an
 * executable spawned directly, the two shapes `invocationOf` picks between — on fixtures small enough to read.
 */

/** Artifact A prints a table-sized answer, B a short one: the size difference is recorded, never compared as equal work. */
const verbose = (label: string) => `#!/bin/sh\necho "${label}: a generated table of 351 rows"\n`

/** Prints the opt-in boot table on stderr only when `NOTRECODE_BOOT_TRACE=1`, like the real bundle (`start.ts`). */
const traced = (label: string) =>
  `#!/bin/sh\nif [ -n "\${NOTRECODE_BOOT_TRACE:-}" ]; then echo "mao boot phases (ms) · NOTRECODE_BOOT_TRACE=1" >&2; fi\necho "${label}: a generated table of 351 rows"\n`

const nodeScript = (label: string) => `console.log(${JSON.stringify(`${label}: a generated table of 351 rows`)})\n`

interface Fixture {
  readonly dir: string
  readonly plan: BenchPlan
}

/** Both artifact shapes in one scratch directory: `node` bundles are files `node` starts, `bun` artifacts run directly. */
const fixture = (
  options: { readonly bootTrace?: boolean; readonly pairs?: number; readonly executable?: (label: string) => string } = {},
): Effect.Effect<Fixture, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path | Scope.Scope> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-generated-startup-' })
    const executable = options.executable ?? verbose
    const write = (name: string, content: string, mode?: number) =>
      Effect.gen(function* () {
        const file = path.join(dir, name)
        yield* fs.writeFileString(file, content)
        if (mode !== undefined) yield* fs.chmod(file, mode)
        return file
      })
    const nodeA = yield* write('mao-a.mjs', nodeScript('A'))
    const nodeB = yield* write('mao-b.mjs', nodeScript('B').replace('351 rows', 'no rows'))
    const bunA = yield* write('mao-bun-a', executable('A'), 0o755)
    const bunB = yield* write('mao-bun-b', executable('B').replace('351 rows', 'no rows'), 0o755)
    const plan = yield* Result.match(
      parsePlan(['--node-a', nodeA, '--node-b', nodeB, '--bun-a', bunA, '--bun-b', bunB, '--runs', String(options.pairs ?? 1)]),
      {
        onFailure: refusal => Effect.die(new Error(`the fixture's own argv was refused: ${refusal.message}`)),
        onSuccess: plan => Effect.succeed(options.bootTrace === true ? { ...plan, bootTrace: true } : plan),
      },
    )
    return { dir, plan }
  })

const cellOf = (options: { readonly runtime: Runtime; readonly workload: string; readonly order: (typeof orders)[number] }): Cell => {
  const cell = cells.find(
    candidate => candidate.runtime === options.runtime && candidate.workload.name === options.workload && candidate.order === options.order,
  )
  if (cell === undefined) throw new Error(`no cell ${options.runtime} ${options.workload} ${options.order}`)
  return cell
}

/** The whole command, in case it runs instead of refusing: then the test fails on the missing refusal, not on a metric. */
const refusedMeasure = (plan: BenchPlan) =>
  Effect.matchEffect(measure({ plan, cell: cellOf({ runtime: 'bun', workload: '--help', order: 'a-first' }) }), {
    onFailure: refusal => Effect.succeed(refusal),
    onSuccess: measurement => Effect.die(new Error(`${idOf(measurement.cell)} was measured instead of refused: ${String(measurement.samples.length)} samples`)),
  })

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie))

describe('the generated-command startup bench', () => {
  /**
   * Twelve cells, and each of them is required: both runtimes (a bundle behind `node`, an executable), both orders (so a
   * pass is not an order effect) and all three workloads. Dropping the completion cell or pairing only A→B leaves a claim
   * about `--help` standing for the shell, which is exactly what T7 is not allowed to do.
   */
  it('covers both runtimes, both A/B orders and all three workloads', () => {
    // Literal expectations, not the lengths of the lists the matrix is built from: a matrix that lost its completion
    // workload or its second order would otherwise stay self-consistent and pass.
    assert.deepStrictEqual([...new Set(cells.map(cell => cell.runtime))].toSorted(), ['bun', 'node'])
    assert.deepStrictEqual([...new Set(cells.map(cell => cell.order))].toSorted(), ['a-first', 'b-first'])
    assert.deepStrictEqual([...new Set(cells.map(cell => cell.workload.name))].toSorted(), ['--help', 'completions zsh', 'ops --help'])
    assert.strictEqual(cells.length, 12, 'two runtimes × three workloads × two orders')
    for (const runtime of runtimes)
      for (const workload of workloads)
        for (const order of orders) {
          const matching = cells.filter(cell => cell.runtime === runtime && cell.workload.name === workload.name && cell.order === order)
          assert.strictEqual(matching.length, 1, `${runtime} ${workload.name} ${order} is one cell`)
        }
    assert.deepStrictEqual([...new Set(cells.map(idOf))].toSorted(), cells.map(idOf).toSorted())
    assert.deepStrictEqual(sidesInOrder('a-first'), ['a', 'b'])
    assert.deepStrictEqual(sidesInOrder('b-first'), ['b', 'a'])
  })

  it('turns one argv into the plan a report is reproducible from, and refuses an argv that is not a comparison', () => {
    const plan = Result.getOrThrow(
      parsePlan([
        '--node-a',
        'dist-a/mao.mjs',
        '--node-b',
        'dist-b/mao.mjs',
        '--bun-a',
        'dist-a/mao-bun',
        '--bun-b',
        'dist-b/mao-bun',
        '--runs',
        '15',
        '--boot-trace',
      ]),
    )
    assert.deepStrictEqual(plan.artifacts.node, { a: 'dist-a/mao.mjs', b: 'dist-b/mao.mjs' })
    assert.deepStrictEqual(plan.artifacts.bun, { a: 'dist-a/mao-bun', b: 'dist-b/mao-bun' })
    assert.strictEqual(plan.pairs, 15)
    assert.strictEqual(plan.bootTrace, true)

    const refused = (argv: ReadonlyArray<string>) =>
      Result.match(parsePlan(argv), {
        onFailure: refusal => refusal,
        onSuccess: () => {
          throw new Error(`${argv.join(' ')} was accepted instead of refused`)
        },
      })
    assert.include(refused(['--node-a', 'a', '--node-b', 'b', '--bun-a', 'c']).message, '--bun-b is required')
    assert.include(refused(['--node-a', 'a', '--node-a', 'b']).message, '--node-a was passed 2 times')
    assert.include(refused(['--node-a', 'a', '--node-b', 'b', '--bun-a', 'c', '--bun-b', 'd', '--node-c', 'e']).message, '--node-c is not a flag')
    assert.include(refused(['--node-a', 'a', '--node-b', 'b', '--bun-a', 'c', '--bun-b', 'd', '--runs', '0']).message, '--runs must be a whole number')
    assert.include(refused(['--node-a', 'a', '--node-b', 'b', '--bun-a', 'c', '--bun-b', 'd', '--runs', '1.5']).message, '--runs must be a whole number')
    for (const refusal of [refused([]), refused(['--node-a', 'a', '--node-b', 'b', '--bun-a', 'c'])])
      assert.include(refusal.hint, '--node-a', 'a refusal names the next step, not only the mistake')
  })

  /**
   * The whole matrix on fixtures, one pair per cell: both shapes of invocation run for real, every cell alternates in the
   * order it names, A's longer answer is visible in the byte column, and the row count is the report a reader gets.
   */
  live('runs every cell in its own order, recording bytes, timings and the boot table', () =>
    Effect.gen(function* () {
      const { plan } = yield* fixture({ pairs: 1 })
      const measurements: Array<Measurement> = []
      for (const cell of cells) measurements.push(yield* measure({ plan, cell }))

      assert.strictEqual(measurements.length, cells.length)
      for (const measurement of measurements) {
        assert.strictEqual(measurement.samples.length, 2, `${idOf(measurement.cell)} runs one pair, two sides`)
        assert.deepStrictEqual(
          measurement.samples.map(sample => sample.side),
          sidesInOrder(measurement.cell.order),
          `${idOf(measurement.cell)} alternates in its own order`,
        )
        for (const sample of measurement.samples) assert.isAtLeast(sample.bytes, 1)
      }

      const rows = rowsOf(measurements)
      assert.strictEqual(rows.length, runtimes.length * workloads.length * 2)
      for (const row of rows) {
        assert.isAtLeast(row.samples, 2, `${row.runtime} ${row.workload} merges both orders`)
        assert.isTrue(Number.isFinite(row.p50), `${row.runtime} ${row.workload} ${row.side} has a p50`)
        assert.isAtMost(row.p50, row.p90)
        assert.isFalse(row.bootTrace, 'no trace without NOTRECODE_BOOT_TRACE=1')
      }
      for (const runtime of runtimes)
        for (const workload of workloads) {
          const side = (sided: 'a' | 'b') => rows.find(row => row.runtime === runtime && row.workload === workload.name && row.side === sided)
          assert.isDefined(side('a'))
          assert.isDefined(side('b'))
          assert.isBelow(
            side('b')?.bytes[0] ?? Number.NaN,
            side('a')?.bytes[0] ?? Number.NaN,
            `${runtime} ${workload.name}: the byte column keeps A and B apart`,
          )
        }

      const printed = table(rows)
      assert.include(printed, 'runtime')
      assert.include(printed, 'stdout bytes')
      assert.include(printed, 'completions zsh')
      assert.strictEqual(printed.split('\n').length, rows.length + 1, 'one header and one line per row')
    }),
  )

  live('records the boot table it was asked for, on the artifact that writes it', () =>
    Effect.gen(function* () {
      const { plan } = yield* fixture({ bootTrace: true, executable: traced })
      const measured = yield* measure({ plan, cell: cellOf({ runtime: 'bun', workload: '--help', order: 'a-first' }) })
      assert.deepStrictEqual(
        measured.samples.map(sample => sample.bootTrace),
        [true, true],
        'NOTRECODE_BOOT_TRACE=1 reaches both sides, so the trace is recorded and not a surprise',
      )
    }),
  )

  /** A failure is refused with its cell's label: a bundle that dies in 5 ms would otherwise win the column. */
  live('refuses a nonzero exit and an empty answer instead of measuring them', () =>
    Effect.gen(function* () {
      const { plan: failing } = yield* fixture({ executable: () => '#!/bin/sh\nexit 3\n' })
      const exited = yield* refusedMeasure(failing)
      assert.include(exited.message, 'exited 3')
      assert.include(exited.message, 'bun · --help · a-first', 'the refusal names the cell it refuses')

      const { plan: silent } = yield* fixture({ executable: () => '#!/bin/sh\nexit 0\n' })
      const empty = yield* refusedMeasure(silent)
      assert.include(empty.message, 'printed nothing on stdout')
    }),
  )

  /** The two artifact shapes: a Node bundle is a file the runtime starts, a Bun artifact is the executable itself. */
  it('asks each runtime for the one invocation its artifact needs', () => {
    const plan = Result.getOrThrow(
      parsePlan(['--node-a', 'normal/mao.mjs', '--node-b', 'none/mao.mjs', '--bun-a', 'normal/mao-bun', '--bun-b', 'none/mao-bun']),
    )
    const help = cellOf({ runtime: 'node', workload: '--help', order: 'a-first' })
    assert.deepStrictEqual(invocationOf(plan, help, 'a'), { command: 'node', args: ['normal/mao.mjs', '--help'] })
    assert.deepStrictEqual(invocationOf(plan, { ...help, runtime: 'bun' }, 'b'), {
      command: 'none/mao-bun',
      args: ['--help'],
    })
  })

  it('reads a column as a sorted percentile, never an average', () => {
    assert.strictEqual(percentile([5, 1, 3, 9, 7], 0.5), 5)
    assert.strictEqual(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9), 10)
    assert.strictEqual(percentile([42], 0.9), 42)
  })
})
