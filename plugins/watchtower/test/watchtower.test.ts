import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { modelsPlugin, scriptedModels } from '@notrecode/models'
import { runsGet, runsPlugin, runsStart } from '@notrecode/runs'
import { RuntimeLocations } from '@notrecode/runtime-contracts/profile'
import { Effect, FileSystem, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import { watchtowerBuiltin } from '../src/builtin.ts'
import { watchtowerDiff, watchtowerFeaturemap, watchtowerReport, watchtowerScan, watchtowerSources } from '../src/contracts.ts'
import { watchtowerPlugin, watchtowerWeeklyPlugin, WeeklyResult } from '../src/index.ts'
import type { WatchtowerOptions } from '../src/options.ts'
import { copyFixture, database, fixturePath, temporaryDirectory } from './harness.ts'

/** A plugin that registers a `questions.*` operation, standing in for a future ask-the-user plugin in the live registry. */
const fixtureQuestions = defineOperation({
  id: 'questions.ask',
  kind: 'query',
  description: 'Fixture.',
  input: Schema.Struct({}),
  output: Schema.Array(Schema.String),
})
const questionsPlugin = definePlugin({
  id: 'fixture-questions',
  version: '1.0.0',
  operations: [fixtureQuestions],
  setup: Effect.succeed([contribute(fixtureQuestions).impl({ name: 'fixture', run: () => Effect.succeed([]) })]),
})

/** Two watched projects: `alpha` (a copy, so tests can edit it) and the `beta` fixture standing in for OpenCode's column. */
const fixtureWorld = Effect.gen(function* () {
  const home = yield* temporaryDirectory
  const alpha = yield* copyFixture('alpha', `${home}/alpha`)
  const beta = yield* fixturePath('beta')

  const options: WatchtowerOptions = {
    home,
    sources: [
      {
        id: 'alpha',
        name: 'Alpha',
        localPath: alpha,
        docs: ['README.md', 'docs'],
        packageDirs: ['packages'],
        helpFiles: ['alpha.txt'],
        configSchemas: ['config.schema.json'],
      },
      { id: 'opencode', name: 'OpenCode', localPath: beta },
    ],
    curated: [{ feature: 'tui', project: 'alpha', status: 'no', evidence: 'checked by hand' }],
  }
  return { home, alpha, options }
})

describe('watchtower', () => {
  it.effect('the built-in scans and reports with Runs off', () =>
    Effect.gen(function* () {
      const { home, options } = yield* fixtureWorld
      const plugins = yield* Effect.promise(() => watchtowerBuiltin.load(options))
      const kernel = yield* makeKernel(plugins).pipe(Effect.provideService(RuntimeLocations, { home, dataDir: home, project: null }))
      const scan = yield* kernel.invoke(watchtowerScan, { offline: true })
      assert.lengthOf(scan.sources, 2)
      const report = yield* kernel.invoke(watchtowerReport, {})
      assert.include(report.markdown, '| Feature | notrecode | Alpha | OpenCode |')
      assert.notProperty(watchtowerBuiltin.manifest, 'requires')
    }).pipe(Effect.provide(database), Effect.provide(NodeServices.layer)),
  )

  it.effect('names a missing local checkout as configured, never with the home it expanded to', () =>
    Effect.gen(function* () {
      const home = yield* temporaryDirectory
      const kernel = yield* makeKernel([watchtowerPlugin({ home, sources: [{ id: 'gone', name: 'Gone', localPath: '~/no-such-watchtower-checkout' }] })])
      const scan = yield* kernel.invoke(watchtowerScan, { offline: true })
      assert.deepStrictEqual(scan.sources[0]?.warnings, [
        '~/no-such-watchtower-checkout does not exist; set sources[gone].localPath to an existing checkout, or add a `repo` to clone',
      ])
    }).pipe(Effect.provide(database), Effect.provide(NodeServices.layer)),
  )

  it.effect('scans fixture projects and builds the feature map, with ours from the live registry', () =>
    Effect.gen(function* () {
      const world = yield* fixtureWorld
      const kernel = yield* makeKernel([watchtowerPlugin(world.options), questionsPlugin])

      const scan = yield* kernel.invoke(watchtowerScan, { offline: true })
      const alpha = scan.sources.find(source => source.sourceId === 'alpha')
      assert.isDefined(alpha)
      assert.strictEqual(alpha?.head, null, 'a plain directory has no commit')
      assert.deepStrictEqual(alpha?.changelog, [
        'v2.0.0 — 2026-11-20',
        'Worktrees: choose a worktree per session. (#12)',
        'Compaction keeps 20% of the window free.',
      ])
      assert.deepStrictEqual(alpha?.warnings, [])
      assert.deepStrictEqual(alpha?.featuresAdded, [], 'the first scan has nothing to compare against')

      const map = yield* kernel.invoke(watchtowerFeaturemap, {})
      assert.strictEqual(map.scanId, scan.scanId)
      assert.deepStrictEqual(
        map.projects.map(project => project.id),
        ['alpha', 'opencode'],
      )
      const row = (id: string) => {
        const found = map.rows.find(candidate => candidate.id === id)
        if (found === undefined) throw new Error(`no row ${id}`)
        return found
      }

      const mcp = row('mcp-client')
      assert.strictEqual(mcp.cells.alpha?.status, 'yes', '`mcp` command in alpha.txt and the mcp-client package')
      assert.strictEqual(mcp.cells.alpha?.origin, 'extracted')
      assert.strictEqual(mcp.cells.opencode?.status, 'yes', 'curated baseline for OpenCode')
      assert.strictEqual(mcp.cells.opencode?.origin, 'curated', 'the beta fixture shows nothing about MCP')
      const questions = row('ask-user')
      assert.strictEqual(questions.ours.status, 'yes', 'the curated baseline wins over the registry')
      assert.strictEqual(questions.ours.origin, 'both', 'the live registry agrees with the curated baseline')
      assert.isNull(questions.ours.review, 'a curated yes the registry confirms is not flagged for review')

      const tui = row('tui')
      assert.strictEqual(tui.cells.alpha?.status, 'no', 'a configured override')
      assert.include(tui.cells.alpha?.review ?? '', 'tui')

      assert.strictEqual(row('plan-mode').cells.alpha?.status, 'yes', '--plan flag and Plan mode heading')
      assert.strictEqual(row('federation').cells.alpha?.status, 'unknown', 'not seen is not proof of absence')
      assert.strictEqual(row('agent-loop').ours.status, 'yes')

      const toolsOnly = yield* kernel.invoke(watchtowerFeaturemap, { group: 'tools' })
      assert.isTrue(toolsOnly.rows.length > 0 && toolsOnly.rows.every(candidate => candidate.group === 'tools'))

      const listed = yield* kernel.invoke(watchtowerSources, {})
      assert.deepStrictEqual(
        listed.map(entry => [entry.source.id, entry.lastScanAt]),
        [
          ['alpha', scan.at],
          ['opencode', scan.at],
        ],
      )
    }).pipe(Effect.provide(database), Effect.provide(NodeServices.layer)),
  )

  it.effect('reads the newest section of a changelog larger than the doc size cap', () =>
    Effect.gen(function* () {
      const world = yield* fixtureWorld
      const fs = yield* FileSystem.FileSystem
      const older = Array.from({ length: 6_000 }, (_, index) => `- Older entry ${index} with enough text to grow the file.`).join('\n')
      yield* fs.writeFileString(`${world.alpha}/CHANGELOG.md`, `# Changelog\n\n## 9.0.0\n\n- Agent pools sized by demand.\n\n## 1.0.0\n\n${older}\n`)
      const kernel = yield* makeKernel([watchtowerPlugin(world.options)])
      const scan = yield* kernel.invoke(watchtowerScan, { offline: true, sources: ['alpha'] })
      assert.deepStrictEqual(scan.sources[0]?.changelog.slice(0, 2), ['9.0.0', 'Agent pools sized by demand.'])
    }).pipe(Effect.provide(database), Effect.provide(NodeServices.layer)),
  )

  it.effect('reads notrecode READMEs for the ours column when oursRoot is set', () =>
    Effect.gen(function* () {
      const world = yield* fixtureWorld
      const fs = yield* FileSystem.FileSystem
      const ours = `${world.home}/notrecode`
      yield* fs.makeDirectory(`${ours}/plugins/browser`, { recursive: true })
      yield* fs.writeFileString(`${ours}/plugins/browser/README.md`, '# In-app browser preview\n\n## Preview pane\n')
      const kernel = yield* makeKernel([watchtowerPlugin({ ...world.options, oursRoot: ours })])
      const browser = (yield* kernel.invoke(watchtowerFeaturemap, {})).rows.find(row => row.id === 'browser')
      assert.strictEqual(browser?.ours.status, 'no', 'curated')
      assert.include(browser?.ours.review ?? '', 'plugins', 'the plugin README is reported for review')
    }).pipe(Effect.provide(database), Effect.provide(NodeServices.layer)),
  )

  it.effect('renders the report, writes it, and diffs later scans against it', () =>
    Effect.gen(function* () {
      const world = yield* fixtureWorld
      const fs = yield* FileSystem.FileSystem
      const kernel = yield* makeKernel([watchtowerPlugin(world.options)])

      const empty = yield* kernel.invoke(watchtowerDiff, {})
      assert.strictEqual(empty.sinceReportId, null)
      // The status item's count: every commit since the report, across every project (`newCommits`).
      assert.strictEqual(
        empty.newCommits,
        empty.sources.reduce((total, change) => total + change.commits.length, 0),
      )

      yield* kernel.invoke(watchtowerScan, { offline: true })
      const target = `${world.home}/COMPARISON.md`
      const report = yield* kernel.invoke(watchtowerReport, { writeTo: target })
      assert.strictEqual(report.written, target)
      assert.strictEqual(yield* fs.readFileString(target), report.markdown)
      assert.include(report.markdown, 'Generated by **watchtower**')
      assert.include(report.markdown, '| Feature | notrecode | Alpha | OpenCode |')
      const map = yield* kernel.invoke(watchtowerFeaturemap, {})
      const firstGap = report.markdown.split('## They have, we don’t (prioritized)')[1]?.trim().split('\n')[0] ?? ''
      // The report ranks the same map, so derive the expected first gap from it instead of pinning one project's feature.
      const [lowestPriority] = map.rows
        .filter(row => row.ours.status !== 'yes' && Object.values(row.cells).some(cell => cell.status === 'yes'))
        .toSorted((left, right) => left.priority - right.priority)
      assert.isDefined(lowestPriority)
      assert.match(firstGap, new RegExp(`^1\\. \\*\\*${lowestPriority?.name.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}\\*\\*`))
      assert.include(report.markdown, '- Worktrees: choose a worktree per session. (#12)')

      const unchanged = yield* kernel.invoke(watchtowerDiff, {})
      assert.strictEqual(unchanged.sinceReportId, report.reportId)
      assert.deepStrictEqual([unchanged.sources, unchanged.statusChanges, unchanged.newCommits], [[], [], 0])

      yield* TestClock.adjust('1 hour')
      yield* fs.writeFileString(`${world.alpha}/README.md`, `${yield* fs.readFileString(`${world.alpha}/README.md`)}\n## Subagents\n`)
      const rescan = yield* kernel.invoke(watchtowerScan, { offline: true, sources: ['alpha'] })
      assert.deepStrictEqual(rescan.sources[0]?.featuresAdded, ['subagents'])

      const changed = yield* kernel.invoke(watchtowerDiff, {})
      assert.deepStrictEqual(
        changed.sources.map(source => [source.sourceId, source.featuresAdded]),
        [['alpha', ['subagents']]],
      )
      assert.deepStrictEqual(changed.statusChanges, [{ featureId: 'subagents', projectId: 'alpha', before: 'unknown', after: 'partial' }])

      const failed = yield* Effect.flip(kernel.invoke(watchtowerReport, { writeTo: `${world.home}/missing/dir/COMPARISON.md` }))
      assert.strictEqual(failed._tag, 'ReportWriteFailed')
      const unknown = yield* Effect.flip(kernel.invoke(watchtowerScan, { sources: ['nope'] }))
      assert.strictEqual(unknown._tag, 'UnknownSource')
    }).pipe(Effect.provide(database), Effect.provide(NodeServices.layer)),
  )

  it.effect('names the database’s own reason when a scan cannot be written', () =>
    Effect.gen(function* () {
      const world = yield* fixtureWorld
      const sql = yield* SqlClient.SqlClient
      const kernel = yield* makeKernel([watchtowerPlugin(world.options)])
      // The database lost a table the scan writes to (a damaged or half-migrated file): the driver says which.
      yield* sql`DROP TABLE watchtower_snapshots`
      const failure = yield* Effect.flip(kernel.invoke(watchtowerScan, { offline: true }))
      assert.strictEqual(failure._tag, 'WatchtowerStorageFailure')
      assert.match(failure.message, /no such table/)
      assert.match(failure.message, /watchtower_snapshots/)
      assert.match(failure.hint ?? '', /notre doctor/)
    }).pipe(Effect.provide(database), Effect.provide(NodeServices.layer)),
  )

  it.effect('summarizes changes with a model only when enabled', () =>
    Effect.gen(function* () {
      const world = yield* fixtureWorld
      const off = yield* makeKernel([watchtowerPlugin(world.options), modelsPlugin({ usage: false }), scriptedModels({ turns: [] })])
      const plain = yield* off.invoke(watchtowerScan, { offline: true })
      assert.deepStrictEqual(
        plain.sources.map(source => [source.summary, source.warnings]),
        [
          [null, []],
          [null, []],
        ],
        'off by default: an exhausted script would have failed any call',
      )

      const on = yield* makeKernel([
        watchtowerPlugin({ ...world.options, summarize: { enabled: true, model: 'scripted/default' } }),
        modelsPlugin({ usage: false }),
        scriptedModels({ turns: [{ text: ['- per-session ', 'worktrees'] }] }),
      ])
      const summarized = yield* on.invoke(watchtowerScan, { offline: true })
      assert.deepStrictEqual(
        summarized.sources.map(source => [source.sourceId, source.summary]),
        [
          ['alpha', '- per-session worktrees'],
          ['opencode', null],
        ],
        'only a source with changes is summarized',
      )
      const report = yield* on.invoke(watchtowerReport, {})
      assert.include(report.markdown, 'Summary: - per-session worktrees', 'the summary is stored with the snapshot')
    }).pipe(Effect.provide(database), Effect.provide(NodeServices.layer)),
  )

  it.effect(
    'runs weekly: scans and reports, then skips until the interval elapses unless forced',
    () =>
      Effect.gen(function* () {
        const world = yield* fixtureWorld
        const fs = yield* FileSystem.FileSystem
        const reportPath = `${world.home}/weekly.md`
        // The weekly run has no durable waits; avoid replaying a week's worth of unrelated timer polls under TestClock.
        const kernel = yield* makeKernel([
          runsPlugin({ timerPollInterval: '8 days' }),
          watchtowerPlugin(world.options),
          watchtowerWeeklyPlugin({ reportPath, intervalDays: 7 }),
        ])
        const decode = Schema.decodeUnknownEffect(WeeklyResult)
        const weekly = (input: { readonly force?: boolean }) =>
          Effect.gen(function* () {
            const run = yield* kernel.invoke(runsStart, { kind: 'watchtower.weekly', input: { offline: true, ...input } })
            const detail = yield* kernel.invoke(runsGet, { runId: run.runId })
            assert.strictEqual(detail.state, 'completed', detail.reason ?? '')
            return yield* decode(detail.output)
          })

        const first = yield* weekly({})
        assert.isFalse(first.skipped)
        assert.isNotNull(first.scanId)
        assert.isNotNull(first.reportId)
        assert.include(yield* fs.readFileString(reportPath), '# Harness comparison')

        // The forced scan lands at t0, so the two adjustments below stay inside one interval of simulated time.
        assert.isFalse((yield* weekly({ force: true })).skipped)
        yield* TestClock.adjust('6 days')
        assert.deepStrictEqual(yield* weekly({}), { skipped: true, scanId: null, reportId: null })

        // One source scanned by hand must not defer the others: `opencode` is still a day short of its interval.
        yield* kernel.invoke(watchtowerScan, { offline: true, sources: ['alpha'] })
        const handScanned = yield* kernel.invoke(watchtowerSources, {})
        assert.deepStrictEqual(
          handScanned.map(entry => entry.source.id),
          ['alpha', 'opencode'],
        )
        assert.isTrue((handScanned[0]?.lastScanAt ?? 0) > (handScanned[1]?.lastScanAt ?? 0), 'only alpha was re-scanned')
        yield* TestClock.adjust('1 day')
        const staleOne = yield* weekly({})
        assert.isFalse(staleOne.skipped, 'a source scanned by hand does not hide one that is due')
        assert.isNotNull(staleOne.reportId)
        assert.include(
          yield* fs.readFileString(reportPath),
          '| Feature | notrecode | Alpha | OpenCode |',
          'the due run scans every source and renders the whole comparison',
        )
        const afterBoth = yield* kernel.invoke(watchtowerSources, {})
        assert.strictEqual(afterBoth[0]?.lastScanAt, afterBoth[1]?.lastScanAt, 'both sources were scanned in one pass')
        assert.isTrue((afterBoth[1]?.lastScanAt ?? 0) > (handScanned[1]?.lastScanAt ?? 0), 'the stale source was re-read')
        assert.deepStrictEqual(yield* weekly({}), { skipped: true, scanId: null, reportId: null })
      }).pipe(Effect.provide(database), Effect.provide(NodeServices.layer)),
    // Four durable runs, each an offline scan of the fixture sources over SQLite and the file system: ~0.6 s alone, over 2 s
    // when the full suite saturates the CPU.
    10_000,
  )

  it.effect(
    'runs weekly: with nothing watched it skips instead of scanning an empty catalog',
    () =>
      Effect.gen(function* () {
        const world = yield* fixtureWorld
        const kernel = yield* makeKernel([
          runsPlugin({ timerPollInterval: '8 days' }),
          watchtowerPlugin({ home: world.home, sources: [] }),
          watchtowerWeeklyPlugin({}),
        ])
        const run = yield* kernel.invoke(runsStart, { kind: 'watchtower.weekly', input: { offline: true } })
        const detail = yield* kernel.invoke(runsGet, { runId: run.runId })
        assert.strictEqual(detail.state, 'completed', detail.reason ?? '')
        assert.deepStrictEqual(yield* Schema.decodeUnknownEffect(WeeklyResult)(detail.output), {
          skipped: true,
          scanId: null,
          reportId: null,
        })
      }).pipe(Effect.provide(database), Effect.provide(NodeServices.layer)),
    10_000,
  )
})
