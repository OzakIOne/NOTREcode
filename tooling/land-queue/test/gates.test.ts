import { assert, describe, it } from '@effect/vitest'
import { Option } from 'effect'
import { type GateRecord, Gates } from '../gates.ts'

/** Verdict lines as the lander printed them on 2026-12-07, cut to what the parser reads. */
const fullPushed =
  'VERDICT agent-imp-l-integ39-leaks PUSHED (git batch of 1) dc5689444 gate 3m56s (install 0 typecheck 31 lint 35 fmt 2 regen 40 map 14 features 3 tests 217 system 29 s; cache hits 0; unit FULL sharded: selection refused (toolchain tooling/test-leaks/global.ts); sharded 3m35s: m1 4w 1117f i0s 3m31s; emi 8w 591f i5s 3m01s; cachyos 5w 320f i5s 1m40s); tests: FLAKY 9 passed alone on cachyos (apps/cli/test/contract.test.ts > json contract and exit codes > success with --json is the bare operation output, and --), recorded in flakes.txt'
const selectedRefused =
  'VERDICT agent-imp-l-r44-header NOT_PUSHED agent-imp-l-r44-header gate=tests first=reds new=4 already-red-on-main=0 flaky=1; first new: apps/tui/test/sandbox.test.ts > the TUI scene picker > draws one header; reran alone on cachyos,emi gate 2m10s (install 0 typecheck 39 lint 41 fmt 2 regen 46 map 13 features 3 tests 130 system 20 s; cache hits 2; unit selected 437 (table-readers+tree-guards))'

const record = (at: string, gateSeconds: number, mode: GateRecord['mode'] = 'full'): GateRecord => ({
  v: 1,
  at,
  source: 'lander',
  lines: [`l-${at}`],
  verdict: 'PUSHED',
  sha: null,
  gateSeconds,
  tasks: { tests: gateSeconds - 20 },
  mode,
  reason: null,
  reasonPaths: [],
  selectedFiles: null,
  added: [],
  fallbacks: [],
  shards: [],
  shardSeconds: null,
  cacheHits: 0,
  flaky: 0,
  newReds: 0,
  rerunOn: null,
  failGate: null,
  slow: null,
})

describe('parseVerdict', () => {
  it('reads a pushed whole-project gate: task seconds, the refusal and its path, each shard and the flake', () => {
    const parsed = Option.getOrThrow(Gates.parseVerdict({ line: fullPushed, at: '2026-12-07 10:15:14', source: 'backfill' }))
    assert.deepStrictEqual(
      { lines: parsed.lines, verdict: parsed.verdict, sha: parsed.sha, gate: parsed.gateSeconds, tests: parsed.tasks['tests'], mode: parsed.mode },
      { lines: ['l-integ39-leaks'], verdict: 'PUSHED', sha: 'dc5689444', gate: 236, tests: 217, mode: 'full' },
    )
    assert.deepStrictEqual([parsed.reason, parsed.reasonPaths], ['toolchain', ['tooling/test-leaks/global.ts']])
    assert.deepStrictEqual(
      parsed.shards?.map(shard => `${shard.host} ${String(shard.workers)}w ${String(shard.files)}f ${String(shard.runSeconds)}s`),
      ['m1 4w 1117f 211s', 'emi 8w 591f 181s', 'cachyos 5w 320f 100s'],
    )
    assert.deepStrictEqual([parsed.shardSeconds, parsed.flaky, parsed.rerunOn], [215, 9, 'cachyos'])
  })

  it('reads a refused selection: the failing gate, new reds, the receipt and where it reran', () => {
    const parsed = Option.getOrThrow(Gates.parseVerdict({ line: selectedRefused, at: '2026-12-07 10:01:22', source: 'backfill' }))
    assert.deepStrictEqual(
      [parsed.mode, parsed.selectedFiles, parsed.added, parsed.failGate, parsed.newReds, parsed.flaky, parsed.rerunOn, parsed.cacheHits],
      ['selected', 437, ['table-readers', 'tree-guards'], 'tests', 4, 1, 'cachyos,emi', 2],
    )
  })

  it('reads a gate sharded from the queue: the per-host lines still parse past the ends and the queue text', () => {
    const queued =
      'VERDICT agent-imp-l-keep-kernel-bench PUSHED (git batch of 1) 228e834a2 gate 4m31s (install 1 typecheck 25 lint 31 fmt 2 regen 36 map 12 features 1 tests 270 system 26 s; cache hits 0; unit selected 606 (tree-guards+path-readers); sharded 4m03s: m1 4w 348f i0s 4m03s; cachyos 2w 258f i3s 4m04s; ends m1 4m03s cachyos 4m04s spread 0m01s; queue 60 chunks of ~20s (606 files, 900s, longest 40s)); tests: 0 red'
    const parsed = Option.getOrThrow(Gates.parseVerdict({ line: queued, at: '2026-12-07 15:25:19', source: 'lander' }))
    assert.deepStrictEqual(
      parsed.shards?.map(
        shard => `${shard.host} ${String(shard.workers)}w ${String(shard.files)}f ${String(shard.installSeconds)}i ${String(shard.runSeconds)}s`,
      ),
      ['m1 4w 348f 0i 243s', 'cachyos 2w 258f 3i 244s'],
    )
    assert.deepStrictEqual([parsed.mode, parsed.selectedFiles, parsed.shardSeconds], ['selected', 606, 243])
  })

  it('answers none for a verdict without a gate', () => {
    assert.isTrue(Option.isNone(Gates.parseVerdict({ line: 'VERDICT agent-imp-x CONFLICTS a.ts', at: '2026-12-07 10:00:00', source: 'backfill' })))
  })
})

describe('backfill', () => {
  it('stamps verdicts with their batch header and folds one pushed batch into one record naming every line', () => {
    const second = fullPushed.replace('l-integ39-leaks', 'l-other')
    const log = ['=== 2026-12-07 10:10:43 git-batch l-integ39-leaks l-other', fullPushed, second, 'VERDICT agent-imp-y CONFLICTS b.ts'].join('\n')
    const records = Gates.backfill(log)
    assert.deepStrictEqual(
      records.map(item => [item.at, item.lines]),
      [['2026-12-07 10:10:43', ['l-integ39-leaks', 'l-other']]],
    )
  })
})

describe('slowness', () => {
  const history = [100, 200, 200, 220, 300].map((seconds, index) => record(`2026-12-0${String(index + 1)} 10:00:00`, seconds))

  it('flags a gate over 1.5 times the median of the seven days before it, in the same mode', () => {
    assert.deepStrictEqual(Gates.slowness({ record: record('2026-12-07 10:00:00', 400), history }), { ratio: 2, medianSeconds: 200 })
    assert.isNull(Gates.slowness({ record: record('2026-12-07 10:00:00', 290), history }))
  })

  it('stays quiet with fewer than five peers, and never compares a selection with a full run', () => {
    assert.isNull(Gates.slowness({ record: record('2026-12-07 10:00:00', 900), history: history.slice(1) }))
    assert.isNull(Gates.slowness({ record: record('2026-12-07 10:00:00', 900, 'selected'), history }))
  })
})

describe('stats', () => {
  it('reports percentiles, the full-run rate and the reasons that forced it', () => {
    const records = [
      { ...record('2026-12-07 08:00:00', 100, 'selected') },
      { ...record('2026-12-07 09:00:00', 300), reason: 'added', reasonPaths: ['a.json'] },
      { ...record('2026-12-07 10:00:00', 200), reason: 'added', reasonPaths: ['b.json'] },
    ]
    const summary = Gates.stats({ records, now: Date.parse('2026-12-07T11:00:00'), days: 7 })
    assert.deepStrictEqual([summary.gates, summary.gate.p50, summary.gate.p90, summary.reasons], [3, 200, 300, [{ reason: 'added', count: 2 }]])
    assert.strictEqual(Math.round(summary.fullRate * 100), 67)
    assert.strictEqual(Gates.percentile([], 50), undefined)
  })
})
