import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Result, type Scope } from 'effect'
import {
  answerOf,
  bootBudgetMillis,
  caseOf,
  cases,
  cacheStates,
  checkPrimed,
  environmentOf,
  homeStates,
  idOf,
  measure,
  parseRequest,
  planOf,
  prime,
  roundOrder,
  roundsOf,
  rowsOf,
  table,
  validatePlan,
  type Case,
  type Plan,
  type PlannedCase,
} from '../bench/cold-home-startup.ts'

/**
 * The bench driver is the only place a cold installation's cost is measured, so two things are the test's job: that the
 * matrix stays a matrix (four cells, one cause each, plus an inert control), and that everything it refuses stays refused —
 * a fresh cell on the priming home, a compile cache nobody primed, and a child that exited nonzero or printed an answer
 * its cell cannot have produced. Every live test here runs real child processes on fixtures small enough to read; nothing
 * asserts elapsed time.
 */

/**
 * A stand-in `mao` that answers from `NOTRECODE_HOME` alone and touches no file: `--version` prints from the entry (as the
 * real one does before it loads `start.ts`), `threads new` names a thread, and `threads list --json` answers the seeded
 * thread only on the reused home — which is what makes a cell on the wrong home a wrong *answer*, not just a wrong path.
 */
const answerFixture = [
  "const home = process.env.NOTRECODE_HOME ?? ''",
  'const argv = process.argv.slice(2)',
  "if (argv[0] === '--version') console.log('mao 0.0.2')",
  "else if (argv[0] === 'threads' && argv[1] === 'new') console.log('thread-seeded')",
  "else if (argv[0] === 'threads' && argv[1] === 'list')",
  "  console.log(JSON.stringify(home.endsWith('/reused') ? { threads: [{ id: 'thread-seeded' }], next: null } : { threads: [], next: null }))",
  "else { console.error(`unexpected argv: ${argv.join(' ')}`); process.exit(9) }",
  '',
].join('\n')

interface Fixture {
  readonly root: string
  readonly artifact: string
}

/**
 * A scratch root with the artifact in it, and — when the test asks for it — the one cache file Node would have written,
 * since a fixture cannot write one itself.
 */
const fixture = (options: { readonly primed?: boolean } = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-cold-home-' })
    const artifact = path.join(root, 'mao.mjs')
    yield* fs.writeFileString(artifact, answerFixture)
    if (options.primed === true) {
      yield* fs.makeDirectory(path.join(root, 'compile-cache'), { recursive: true })
      yield* fs.writeFileString(path.join(root, 'compile-cache', 'seed.cache'), 'what NODE_COMPILE_CACHE writes on the first run\n')
    }
    return { root, artifact } satisfies Fixture
  })

const threadsList = 'threads list --json'
const version = '--version'

/** A plan whose paths are already decided: the shape `validatePlan` is the guard over. */
const planWith = (cells: ReadonlyArray<PlannedCase>): Plan => ({
  artifact: '/scratch/mao.mjs',
  root: '/scratch',
  runs: 2,
  primingHome: '/scratch/homes/priming',
  reusedHome: '/scratch/homes/reused',
  primedCache: '/scratch/compile-cache',
  project: '/scratch/project',
  cases: cells,
})

const planned = (cell: Case, home: string, cache: string | null = null): PlannedCase => ({ case: cell, home, cache, project: '/scratch/project' })

/** The one valid matrix, written out: what a mutation of the builder has to differ from. */
const validPlan = () =>
  planWith([
    planned(caseOf({ workload: threadsList, home: 'fresh', cache: 'off' }), '/scratch/homes/fresh-threads-list-json-off'),
    planned(caseOf({ workload: threadsList, home: 'fresh', cache: 'primed' }), '/scratch/homes/fresh-threads-list-json-primed', '/scratch/compile-cache'),
    planned(caseOf({ workload: threadsList, home: 'reused', cache: 'off' }), '/scratch/homes/reused'),
    planned(caseOf({ workload: threadsList, home: 'reused', cache: 'primed' }), '/scratch/homes/reused', '/scratch/compile-cache'),
    planned(caseOf({ workload: version, home: 'fresh', cache: 'off' }), '/scratch/homes/fresh-version-off'),
  ])

const refusalOf = (result: Result.Result<unknown, { readonly message: string; readonly hint: string }>) =>
  Result.match(result, {
    onFailure: refusal => refusal,
    onSuccess: () => {
      throw new Error('the case was accepted instead of refused')
    },
  })

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), 60_000)

describe('the cold-home startup bench', () => {
  /**
   * Four cells cross the two causes independently — a fresh or reused installation home, a cold or primed compile cache —
   * and the fifth is the control that reads no home. Literal expectations, not the lengths of the lists the matrix is
   * built from: a matrix that lost its primed column would otherwise stay self-consistent and pass.
   */
  it('crosses a fresh/reused home with a cold/primed compile cache, and keeps one inert control', () => {
    assert.deepStrictEqual([...homeStates], ['fresh', 'reused'])
    assert.deepStrictEqual([...cacheStates], ['off', 'primed'])
    assert.strictEqual(cases.length, 5, 'four cells and one control')
    assert.deepStrictEqual(
      cases
        .map(cell => idOf(cell))
        .filter(label => label.startsWith(threadsList))
        .toSorted(),
      [
        'threads list --json · fresh home · cache off',
        'threads list --json · fresh home · cache primed',
        'threads list --json · reused home · cache off',
        'threads list --json · reused home · cache primed',
      ],
      'every combination of the two causes is one cell',
    )
    assert.strictEqual(cases.filter(cell => cell.workload.name === version).length, 1, 'exactly one control')
    assert.deepStrictEqual(
      cases.find(cell => cell.workload.name === version),
      caseOf({ workload: version, home: 'fresh', cache: 'off' }),
      'the control is inert by construction: a fresh name it must never create, and no cache',
    )
    assert.strictEqual(new Set(cases.map(idOf)).size, cases.length, 'every cell has its own label')
  })

  /** The builder gives each fresh cell a directory of its own and both reused cells the seeded one; the guard agrees. */
  live('builds four cells that own their homes, and two reused cells that share the seeded one', () =>
    Effect.gen(function* () {
      const { root, artifact } = yield* fixture()
      const plan = yield* planOf({ artifact, root, runs: 2 })
      assert.isTrue(Result.isSuccess(validatePlan(plan)))
      assert.deepStrictEqual(plan.cases.map(plannedCase => plannedCase.case.workload.name).filter(name => name === threadsList).length, 4)
      const fresh = plan.cases.filter(plannedCase => plannedCase.case.home === 'fresh')
      assert.strictEqual(new Set(fresh.map(plannedCase => plannedCase.home)).size, fresh.length, 'no two fresh cells share a home')
      for (const plannedCase of fresh) {
        assert.notStrictEqual(plannedCase.home, plan.primingHome, 'a fresh cell never measures the priming home')
        assert.notStrictEqual(plannedCase.home, plan.reusedHome)
      }
      const reused = plan.cases.filter(plannedCase => plannedCase.case.home === 'reused')
      assert.deepStrictEqual([...new Set(reused.map(plannedCase => plannedCase.home))], [plan.reusedHome])
      for (const plannedCase of plan.cases)
        assert.strictEqual(
          plannedCase.cache,
          plannedCase.case.cache === 'primed' ? plan.primedCache : null,
          `${idOf(plannedCase.case)} names its cache or none`,
        )
    }),
  )

  /**
   * The failing-first mutation: point the builder's fresh homes at the priming home. Two fresh cells then measure the home
   * that primed the cache, and the guard refuses instead of reporting four cold cells.
   */
  it('refuses a fresh cell that would measure the priming home or a twin', () => {
    const valid = validPlan()
    const priming = planWith(valid.cases.map(plannedCase => (plannedCase.case.home === 'fresh' ? { ...plannedCase, home: valid.primingHome } : plannedCase)))
    const folded = refusalOf(validatePlan(priming))
    assert.include(folded.message, 'priming home')
    assert.include(folded.hint, 'scratch home')

    const twins = planWith(
      valid.cases.map(plannedCase =>
        plannedCase.case.workload.name === version ? { ...plannedCase, home: '/scratch/homes/fresh-threads-list-json-off' } : plannedCase,
      ),
    )
    assert.include(refusalOf(validatePlan(twins)).message, 'shares the home')

    const seeded = planWith(
      valid.cases.map(plannedCase => (plannedCase.case.workload.name === version ? { ...plannedCase, home: valid.reusedHome } : plannedCase)),
    )
    assert.include(refusalOf(validatePlan(seeded)).message, 'reused home')
  })

  it('refuses a cell whose cache column disagrees with its cache directory', () => {
    const valid = validPlan()
    const offWithCache = planWith(
      valid.cases.map(plannedCase => (plannedCase.cache === null ? { ...plannedCase, cache: '/scratch/compile-cache' } : plannedCase)),
    )
    assert.include(refusalOf(validatePlan(offWithCache)).message, 'with its cache off')
    const primedWithout = planWith(valid.cases.map(plannedCase => (plannedCase.cache === null ? plannedCase : { ...plannedCase, cache: null })))
    assert.include(refusalOf(validatePlan(primedWithout)).message, 'names no cache directory')
    for (const refusal of [refusalOf(validatePlan(offWithCache)), refusalOf(validatePlan(primedWithout))])
      assert.isAtLeast(refusal.hint.length, 20, 'a refusal names the next step, not only the mistake')
  })

  /**
   * A child that exits nonzero, prints something else, or answers from another home is a refusal: each of those is faster
   * than the boot it was supposed to measure and would win the column it landed in.
   */
  it('refuses a nonzero exit, a foreign answer, and a control that did not answer from the entry', () => {
    const freshThreads = planned(caseOf({ workload: threadsList, home: 'fresh', cache: 'off' }), '/scratch/homes/fresh-threads-list-json-off')
    const reusedThreads = planned(caseOf({ workload: threadsList, home: 'reused', cache: 'off' }), '/scratch/homes/reused')
    const control = planned(caseOf({ workload: version, home: 'fresh', cache: 'off' }), '/scratch/homes/fresh-version-off')
    const answer = (stdout: string, exitCode = 0) => answerOf(freshThreads, { stdout, stderr: '', exitCode })

    assert.include(refusalOf(answer('{"threads":[]}', 3)).message, 'exited 3')
    assert.include(refusalOf(answer('not json at all')).message, 'no `threads list --json` answer')
    assert.include(refusalOf(answer('{"threads":5}')).message, 'no `threads list --json` answer')
    assert.include(
      refusalOf(answer(JSON.stringify({ threads: [{ id: 'thread-seeded' }], next: null }))).message,
      'answered 1 thread(s) on its fresh home',
      'a fresh cell that finds a thread read someone else’s home',
    )
    assert.include(refusalOf(answerOf(reusedThreads, { stdout: '{"threads":[],"next":null}', stderr: '', exitCode: 0 })).message, 'answered 0 thread(s)')
    assert.include(refusalOf(answerOf(control, { stdout: 'mao booted and printed nothing useful', stderr: '', exitCode: 0 })).message, 'not a version line')
    assert.include(
      refusalOf(answerOf(control, { stdout: '', stderr: 'mao: a stack trace', exitCode: 1 })).message,
      'exited 1',
      'the control is held to its own exit code too',
    )

    assert.strictEqual(Result.getOrThrow(answer('{"threads":[],"next":null}')), 0)
    assert.deepStrictEqual(
      Result.getOrThrow(answerOf(reusedThreads, { stdout: '{"threads":[{"id":"a"},{"id":"b"}],"next":null}', stderr: '', exitCode: 0 })),
      2,
    )
    assert.strictEqual(Result.getOrThrow(answerOf(control, { stdout: 'mao 0.0.2 (source 0123456789ab)\n', stderr: '', exitCode: 0 })), null)
  })

  it('reads its argv into the plan a report is reproducible from, and refuses the rest', () => {
    const request = Result.getOrThrow(parseRequest(['--artifact', 'dist/mao.mjs', '--root', '/tmp/chs/run-1', '--runs', '7']))
    assert.deepStrictEqual(request, { artifact: 'dist/mao.mjs', root: '/tmp/chs/run-1', runs: 7 })
    assert.strictEqual(Result.getOrThrow(parseRequest(['--artifact', 'a', '--root', 'r'])).runs, 5, 'five samples unless asked')
    assert.include(refusalOf(parseRequest(['--root', 'r'])).message, '--artifact is required')
    assert.include(refusalOf(parseRequest(['--artifact', 'a'])).message, '--root is required')
    assert.include(refusalOf(parseRequest(['--artifact', 'a', '--root', 'r', '--runs', '0'])).message, '--runs must be a whole number')
    assert.include(refusalOf(parseRequest(['--artifact', 'a', '--root', 'r', '--runs', '2.5'])).message, '--runs must be a whole number')
    assert.include(refusalOf(parseRequest(['--artifact', 'a', '--root', 'r', '--budget', '5'])).message, '--budget is not a flag')
  })

  /** Each round opens with the cell that ran last in the round before, so the machine's warmth is not one cell's column. */
  it('rotates the cells every round', () => {
    const cells = validPlan().cases
    const first = cells[0]
    assert.isDefined(first)
    if (first === undefined) return
    assert.deepStrictEqual(roundOrder(cells, 0), cells)
    assert.deepStrictEqual(roundOrder(cells, 1), [...cells.slice(1), first])
    assert.deepStrictEqual(roundOrder(cells, cells.length), cells, 'a full turn comes back to the start')
    assert.deepStrictEqual(roundOrder([], 3), [])
    assert.strictEqual(roundsOf(planWith(cells)).length, 2)
    for (const round of roundsOf(planWith(cells)))
      assert.deepStrictEqual(
        [...round].toSorted((left, right) => idOf(left.case).localeCompare(idOf(right.case))),
        [...cells].toSorted((left, right) => idOf(left.case).localeCompare(idOf(right.case))),
      )
    const primedCell = cells.find(plannedCase => plannedCase.cache !== null)
    const coldCell = cells.find(plannedCase => plannedCase.cache === null)
    assert.isDefined(primedCell)
    assert.isDefined(coldCell)
    if (primedCell === undefined || coldCell === undefined) return
    assert.deepStrictEqual(environmentOf(planWith(cells), primedCell), {
      NOTRECODE_HOME: '/scratch/homes/fresh-threads-list-json-primed',
      NOTRECODE_PROJECT: '/scratch/project',
      NOTRECODE_SHARED_SERVER: 'off',
      NODE_COMPILE_CACHE: '/scratch/compile-cache',
    })
    assert.notProperty(environmentOf(planWith(cells), coldCell), 'NODE_COMPILE_CACHE', 'a cell with its cache off inherits none')
  })

  /** A cache directory Node never wrote into is a cold cache under a warm name, whether it is missing or empty. */
  live('refuses a compile cache that is missing or empty, and accepts one the artifact wrote', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { root, artifact } = yield* fixture()
      const plan = yield* planOf({ artifact, root, runs: 1 })
      assert.isFalse(yield* fs.exists(plan.primedCache))
      assert.include(refusalOf(yield* Effect.result(checkPrimed(plan))).message, 'does not exist')

      yield* fs.makeDirectory(plan.primedCache, { recursive: true })
      assert.include(refusalOf(yield* Effect.result(checkPrimed(plan))).message, 'is empty')

      yield* fs.writeFileString(path.join(plan.primedCache, 'seed.cache'), 'primed\n')
      assert.strictEqual(yield* checkPrimed(plan), 1)
    }),
  )

  /** A fresh home that already exists is a reused one: the row would claim a first boot it never paid for. */
  live('refuses a root whose fresh home already exists', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { root, artifact } = yield* fixture({ primed: true })
      const plan = yield* planOf({ artifact, root, runs: 1 })
      const fresh = plan.cases.find(plannedCase => plannedCase.case.home === 'fresh')
      assert.isDefined(fresh)
      if (fresh === undefined) return
      yield* fs.makeDirectory(fresh.home, { recursive: true })
      const refusal = refusalOf(yield* Effect.result(prime(plan)))
      assert.include(refusal.message, 'already exists')
      assert.include(refusal.hint, '--root')
      assert.isTrue(yield* fs.exists(path.join(root, 'homes')), 'the refusal comes before anything is primed')
    }),
  )

  /**
   * The whole pass on fixtures: priming seeds the reused home without being measured, every cell runs once per round in
   * its rotated order, the answers are the ones each cell must produce and the control leaves no home behind.
   */
  live('primes outside the matrix, then measures every cell in the rotated order', () =>
    Effect.gen(function* () {
      const { root, artifact } = yield* fixture({ primed: true })
      const plan = yield* planOf({ artifact, root, runs: 2 })
      const priming = yield* prime(plan)
      assert.strictEqual(priming.seeded, 'thread-seeded', 'the reused home is seeded by the same artifact')
      assert.isAtLeast(priming.cached, 1)

      const measurements = yield* measure({ plan })
      assert.strictEqual(measurements.length, plan.runs * plan.cases.length)
      for (const [round, order] of roundsOf(plan).entries()) {
        const measured = measurements.slice(round * order.length, (round + 1) * order.length)
        assert.deepStrictEqual(
          measured.map(measurement => measurement.cell.case),
          order.map(plannedCase => plannedCase.case),
          `round ${round} runs its own order`,
        )
      }
      for (const measurement of measurements) {
        assert.isAtLeast(measurement.sample.bytes, 1, `${idOf(measurement.cell.case)} printed an answer`)
        assert.isTrue(Number.isFinite(measurement.sample.millis))
        if (measurement.cell.case.workload.name === version) {
          assert.strictEqual(measurement.sample.threads, null, 'the control answers no thread')
          assert.isFalse(measurement.sample.homeExists, 'the control creates no home')
        } else {
          assert.strictEqual(measurement.sample.threads, measurement.cell.case.home === 'fresh' ? 0 : 1)
        }
      }

      const rows = rowsOf(measurements)
      assert.strictEqual(rows.length, plan.cases.length, 'one row per cell, the rotation is not a column')
      for (const row of rows) {
        assert.strictEqual(row.samples, plan.runs)
        assert.isAtMost(row.best, row.p50, 'the fastest sample is the budget column')
        assert.isAtMost(row.p50, row.p90)
      }
      const printed = table(rows)
      assert.include(printed, 'cell')
      assert.include(printed, 'best ms')
      assert.include(printed, `vs ${bootBudgetMillis} ms`)
      assert.include(printed, 'threads list --json · reused home · cache primed')
      assert.strictEqual(printed.split('\n').length, rows.length + 1, 'one header and one line per row')
    }),
  )
})
