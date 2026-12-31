import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { Reports } from '../report.ts'

/**
 * The report over a hand-written queue state (briefs/metrics-reconcile.md): a line refused once then fixed and pushed
 * (one submission, two attempts, one intervention), a line the queue marked `host-failed` and requeued (no verdict, not a
 * refusal), a held line (a hold, never a refusal, never abandoned), a line refused and never re-enqueued (an abandoned
 * submission), a refusal the queue wrote with no gate and no test (an unknown row), a conflict on documents, a test that
 * passed on the retry (a flake), and one red snapshot pair that confirms a selection miss, a direct push and a flake.
 */
const fixture = Effect.gen(function* () {
  const path = yield* Path.Path
  const directory = path.join(import.meta.dirname, 'fixtures', 'report')
  const state = path.join(directory, 'state')
  const files = path.join(directory, 'files.tsv')
  const ops = path.join(directory, 'queue-ops.txt')
  const texts = yield* Reports.read({ state, ops, files, gates: undefined, reds: undefined })
  const report = Reports.build({
    state: 'fixture',
    ops,
    files,
    reds: state,
    since: '2026-12-10',
    until: null,
    offset: '+00:00',
    ...texts,
  })

  return report
}).pipe(Effect.provide(NodeServices.layer))

describe('reconciled metrics', () => {
  it.effect('gives every attempt one terminal verdict: a requeue is an attempt, never a submission', () =>
    Effect.gen(function* () {
      const result = yield* fixture
      assert.deepStrictEqual(
        {
          attempts: result.reconciled.attempts,
          pushed: result.reconciled.pushed,
          refused: result.reconciled.refused,
          noVerdict: result.reconciled.noVerdict,
          held: result.reconciled.held,
          cancelled: result.reconciled.cancelled,
          unknown: result.reconciled.unknown,
          submissions: result.reconciled.submissions,
        },
        { attempts: 12, pushed: 5, refused: 5, noVerdict: 1, held: 1, cancelled: 0, unknown: 0, submissions: 8 },
      )
      assert.strictEqual(result.reconciled.rate, 0.5)
      assert.strictEqual(result.reconciled.firstAttemptPassRate, 0.125)
      assert.strictEqual(result.reconciled.submissionsNeedingIntervention, 5)
    }),
  )

  it.effect('counts refusals per landed line, and interventions per landed line with the median repair time', () =>
    Effect.gen(function* () {
      const result = yield* fixture
      assert.strictEqual(result.reconciled.refusalsPerLandedLine, 1)
      assert.deepStrictEqual(result.interventions, { refusalsOnLandedLines: 3, intakeRebases: 1, reverts: 0, total: 4 })
      assert.strictEqual(result.reconciled.interventionsPerLandedLine, 0.8)
      assert.strictEqual(result.reconciled.medianRepairMilliseconds, 30 * 60 * 1000)
    }),
  )

  it.effect('classifies every refusal with the old classifier labels, and fills each class’s first-attempt columns', () =>
    Effect.gen(function* () {
      const result = yield* fixture
      assert.deepStrictEqual(
        result.reconciled.classes.map(row => [row.cls, row.count, row.firstAttempts, row.landed, row.abandoned]),
        [
          ["line's own red", 2, 2, 2, 0],
          ['conflict with a line that landed first', 1, 1, 0, 1],
          ['flaky', 1, 1, 1, 0],
          ['other', 1, 1, 0, 1],
        ],
      )
      assert.deepStrictEqual(
        result.raw.classes.map(row => [row.cls, row.count]),
        [
          ["line's own red", 2],
          ['conflict with a line that landed first', 1],
          ['flaky', 1],
          ['other', 1],
        ],
      )
      assert.deepStrictEqual([result.raw.refusals, result.raw.pushes, result.raw.rate], [5, 5, 0.5])
    }),
  )

  it('two lines refused for one red are one red, although each row ends in the repro of its own commit', () => {
    const row = (seq: number, sha: string) =>
      `${String(seq)}\t2026-12-10 10:0${String(seq)}:00\tl-${String(seq)}\trefused\tNOT_PUSHED agent-imp-l gate=lint reds=lint first=x eslint(no-debugger) in a.ts…; repro=${sha} node --run lint\n`
    const report = Reports.build({
      state: 'fixture',
      ops: '',
      files: null,
      reds: '',
      since: '2026-12-10',
      until: null,
      offset: '+00:00',
      ledger: `${row(1, '1111111')}${row(2, '2222222')}`,
      gates: '',
      opsText: '',
      filesText: '',
      redTexts: [],
      flakesText: '',
      baseStatus: { directory: '', records: 0 },
    })
    assert.deepStrictEqual(
      report.raw.classes.map(entry => [entry.cls, entry.count]),
      [['red already on main', 2]],
    )
  })

  it.effect('lists holds, requeues and abandoned submissions apart', () =>
    Effect.gen(function* () {
      const result = yield* fixture
      assert.strictEqual(result.reconciled.held, 1)
      assert.deepStrictEqual(
        { total: result.requeues.total, afterRefusal: result.requeues.afterRefusal, afterNoVerdict: result.requeues.afterNoVerdict },
        { total: 4, afterRefusal: 3, afterNoVerdict: 1 },
      )
      assert.deepStrictEqual(
        result.abandoned.map(entry => entry.branch),
        ['l-abandoned', 'l-odd'],
      )
    }),
  )

  it.effect('names every row it cannot decode, never dropping it silently', () =>
    Effect.gen(function* () {
      const result = yield* fixture
      assert.strictEqual(result.inputs.malformedRows, 1)
      assert.isTrue(result.discrepancies.some(item => item.includes('line(s) 35')))
    }),
  )
})

describe('incidents and selection recall', () => {
  it.effect('reports a main red as one incident, with its origin, culprits, refusals and fix', () =>
    Effect.gen(function* () {
      const result = yield* fixture
      const incident = result.incidents.find(entry => entry.red === 'plugins/demo/test/a.test.ts')
      assert.deepStrictEqual(incident, {
        red: 'plugins/demo/test/a.test.ts',
        confirmation: 'known-reds',
        firstRedSha: '3333333333333333333333333333333333333333',
        lastRedSha: '3333333333333333333333333333333333333333',
        from: '2026-12-10 09:00:00',
        to: '2026-12-10 13:00:00',
        origin: 'selection-miss',
        culprit: 'l-intro',
        refusals: [5],
        hold: null,
        fix: 'l-requeued 111111111111',
        evidence: [
          'known-reds snapshot known-reds.txt.bak-20261210-090000 names it on main 333333333333',
          'the next snapshot known-reds.txt no longer names it',
          'l-intro pushed 333333333333 with 1 path(s) the red reads',
        ],
      })
      assert.deepStrictEqual(
        result.incidents.map(entry => [entry.red, entry.origin]),
        [
          ['plugins/demo/test/a.test.ts', 'selection-miss'],
          ['apps/demo/test/broken.test.ts', 'direct-push'],
          ['tools/f/test/flaky.test.ts', 'flake'],
        ],
      )
      assert.strictEqual(result.quietIncidents, 1)
    }),
  )

  it.effect('turns a gate-green line that touched a red’s inputs into a named selection input, and lists the escapes', () =>
    Effect.gen(function* () {
      const result = yield* fixture
      assert.deepStrictEqual(
        result.selectionRecall.misses.map(miss => [miss.branch, miss.suggestion]),
        [['l-intro', 'input: plugins/demo/src/a.ts → plugins/demo/test/a.test.ts, or the plugins/demo package fallback']],
      )
      assert.deepStrictEqual(result.selectionRecall.escaped, ['apps/demo/test/broken.test.ts (direct-push)', 'tools/f/test/flaky.test.ts (flake)'])
    }),
  )
})

describe('rows and json', () => {
  it.effect('prints the per-row output the old classifier printed, one line per refusal', () =>
    Effect.gen(function* () {
      const result = yield* fixture
      const lines = Reports.rows(result).split('\n')
      assert.strictEqual(lines.length, 5)
      assert.deepStrictEqual(lines[0]?.split('\t'), [
        '2',
        '2026-12-10 10:05:00',
        'l-requeued',
        'tests',
        "line's own red",
        'touches the package',
        'plugins/demo/test/a.test.ts > a demo > fails',
      ])
    }),
  )

  it.effect('round-trips its --json through its own Schema', () =>
    Effect.gen(function* () {
      const result = yield* fixture
      const decoded = Schema.decodeUnknownSync(Schema.fromJsonString(Reports.schema))(JSON.stringify(result))
      assert.deepStrictEqual(decoded, result)
    }),
  )

  it.effect('finds the base-status records where the live queue keeps them, and names them when holds are 0 recorded', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const state = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-report-basestatus-' })
      yield* fs.writeFileString(path.join(state, 'ledger.tsv'), '1\t2026-12-14 07:00:00\tl-x\tpushed\tgate 1m00s\n')
      yield* fs.writeFileString(path.join(state, 'gates.jsonl'), '')
      yield* fs.writeFileString(path.join(state, 'queue-ops.log'), '')
      // The live layout: `--state` is the queue directory, and its state= directory holds base-status.
      yield* fs.makeDirectory(path.join(state, 'state', 'base-status'), { recursive: true })
      for (const sha of ['4d1e3e763a3a', 'ff961238d577']) yield* fs.writeFileString(path.join(state, 'state', 'base-status', `${sha}.json`), '{}')
      const texts = yield* Reports.read({ state, ops: undefined, files: undefined, gates: undefined, reds: undefined })
      assert.strictEqual(texts.baseStatus.records, 2)
      assert.include(texts.baseStatus.directory, path.join('state', 'base-status'))
      const report = Reports.build({
        state,
        ops: path.join(state, 'queue-ops.log'),
        files: null,
        reds: state,
        since: null,
        until: null,
        offset: '+00:00',
        ...texts,
      })
      const holds = report.unverified.find(line => line.startsWith('holds:')) ?? ''
      assert.include(holds, '2 base-status record(s)')
      assert.include(holds, 'state/base-status')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('fails with the missing file’s path, never with an empty result', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const missing = path.join(import.meta.dirname, 'fixtures', 'report', 'not-a-state-directory')
      const message = yield* Reports.read({ state: missing, ops: undefined, files: undefined, gates: undefined, reds: undefined }).pipe(
        Effect.match({
          onSuccess: () => 'read succeeded',
          onFailure: error => ('message' in error ? error.message : String(error)),
        }),
      )
      assert.include(message, 'ledger.tsv')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
