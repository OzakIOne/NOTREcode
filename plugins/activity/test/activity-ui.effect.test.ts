// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, afterEach, describe, it } from '@effect/vitest'
import type { ActivityEntry, KindReport } from '../src/contracts.ts'
import { Effect } from 'effect'
import { ActivityMessage, ActivityNoDeps, LoadActivity } from '../src/ui/activity.ts'

/**
 * The Activity panel (`plans/activity-log.md`, chunk D): one newest-first timeline over `activity.list`, one row per
 * entry, a tap that opens its detail and the `inspect` command to copy, and a filter bar (window, minimum level, kinds)
 * that wraps on a phone. The last case opens two panels and changes one: each keeps its own filters (AGENTS
 * writing-plugins rule 7).
 */

const run = (at: number, over: Partial<ActivityEntry> = {}): ActivityEntry => ({
  id: `run:r${at}`,
  kind: 'run',
  at,
  level: 'info',
  title: 'agent turn completed',
  detail: null,
  thread: null,
  project: null,
  inspect: 'mao runs inspect r1',
  ...over,
})

const healthReport: KindReport = { kind: 'health', state: 'withheld', count: 0, message: 'Ask an admin, or run `mao activity` on the host.' }
const runReport: KindReport = { kind: 'run', state: 'ok', count: 1, message: null }

const loaded = (entries: ReadonlyArray<ActivityEntry>, kinds: ReadonlyArray<KindReport>) => ActivityMessage.Loaded({ entries: [...entries], kinds: [...kinds] })

const chip = (attribute: string, value: string) => Locator.attr(attribute, value)

afterEach(() => {
  globalThis.history.replaceState(null, '', '/')
})

describe('Activity on Effect UI', () => {
  it.effect('scene: identical entries in a row fold into one row with their count; a different one between them breaks the run', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ActivityNoDeps, {})
      const session = (at: number) => run(at, { id: `session:s${at}`, kind: 'session', title: 'local connected via websocket', inspect: null })
      s.resolve(LoadActivity, loaded([session(5), session(4), session(3), run(2), session(1)], [runReport]))
        .expect(Locator.attr('data-activity'))
        .toHaveCount(3)
        .expect(Locator.attr('data-activity-repeat', '3'))
        .toHaveText('×3')
        .expect(Locator.attr('data-activity-repeat'))
        .toHaveCount(1)
    }),
  )

  it.effect('scene: a failed read offers one Retry that asks again with the same window, level and kinds', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ActivityNoDeps, {})
      const url = new URLSearchParams(globalThis.location.search)
      s.resolve(LoadActivity, ActivityMessage.Failed({ message: 'ActivityStoreError: database is locked' }))
        .expect(Locator.attr('id', 'activity-retry'))
        .toHaveCount(1)
        .click(Locator.attr('id', 'activity-retry'))
        .expectExact(LoadActivity.make({ since: url.get('p.activity.since') ?? '', level: url.get('p.activity.level') ?? '', kinds: [] }))
        .expect(HtmlLocator.role('alert'))
        .toBeAbsent()
        .resolve(LoadActivity, loaded([], [runReport]))
    }),
  )

  it.effect('scene: a failed kind offers Retry too', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ActivityNoDeps, {})
      s.resolve(
        LoadActivity,
        loaded([run(1_700_000_200_000)], [{ kind: 'run', state: 'failed', count: 0, message: 'Reading run activity failed: database is locked' }]),
      )
        .expect(Locator.attr('id', 'activity-retry'))
        .toHaveCount(1)
    }),
  )

  it.effect('scene: one row per entry, and a tap opens its detail and the command that digs in', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ActivityNoDeps, {})
      s.resolve(LoadActivity, loaded([run(1_700_000_200_000, { detail: 'step 3 failed: model timeout', level: 'error' })], [runReport]))
        .expect(Locator.attr('data-activity', 'run:r1700000200000'))
        .toExist()
        .expect(Locator.attr('data-activity-kind', 'run'))
        .toHaveText('run')
        .expect(Locator.attr('data-activity-title', ''))
        .toHaveText('agent turn completed')
        .expect(Locator.attr('data-activity-level', 'error'))
        .toExist()
        // Collapsed: the detail and the inspect command stay out of the way until the row is tapped.
        .expect(Locator.attr('data-activity-detail', ''))
        .toBeAbsent()
        .click(chip('data-activity-toggle', 'run:r1700000200000'))
        .expect(Locator.attr('data-activity-detail', ''))
        .toHaveText('step 3 failed: model timeout')
        .expect(Locator.attr('data-activity-inspect', ''))
        .toHaveText('mao runs inspect r1')
        .click(chip('data-activity-toggle', 'run:r1700000200000'))
        .expect(Locator.attr('data-activity-detail', ''))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a kind the caller may not read is one line with its message, and no empty state claims there is none', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ActivityNoDeps, {})
      s.resolve(LoadActivity, loaded([run(1_700_000_200_000)], [runReport, healthReport]))
        .expect(Locator.attr('data-kind-report', 'health'))
        .toHaveAttribute('data-kind-state', 'withheld')
        .expect(Locator.attr('data-kind-report', 'health'))
        .toHaveText('health: withheld — Ask an admin, or run `mao activity` on the host.')
        // The one kind that answered ok is not restated: only the kinds that could not be read print.
        .expect(Locator.attr('data-kind-report', 'run'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a failed read shows why as an alert, and no empty state claims there is none', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ActivityNoDeps, {})
      s.resolve(LoadActivity, ActivityMessage.Failed({ message: 'OperationDenied: activity.list is not exposed by this server' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('OperationDenied: activity.list is not exposed by this server')
        .expect(Locator.attr('id', 'activity-empty'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: the window, level and kind chips ask again with exactly this panel’s filters', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ActivityNoDeps, {})
      s.resolve(LoadActivity, loaded([run(1_700_000_200_000)], [runReport, { kind: 'plugin', state: 'ok', count: 0, message: null }]))
        .expect(chip('data-filter-level', ''))
        .toHaveAttribute('aria-pressed', 'true')
        // Every kind this installation fans out over is a chip, from the first unfiltered read.
        .expect(Locator.attr('data-filter-kind', 'plugin'))
        .toExist()
        .click(chip('data-filter-since', '2h'))
        .expectExact(LoadActivity.make({ since: '2h', level: '', kinds: [] }))
        .resolve(LoadActivity, loaded([run(1_700_000_200_000)], [runReport]))
        .click(chip('data-filter-level', 'error'))
        .expectExact(LoadActivity.make({ since: '2h', level: 'error', kinds: [] }))
        .resolve(LoadActivity, loaded([], [runReport]))
        .expect(Locator.attr('id', 'activity-empty'))
        .toExist()
        .click(chip('data-filter-kind', 'run'))
        .expectExact(LoadActivity.make({ since: '2h', level: 'error', kinds: ['run'] }))
        .resolve(LoadActivity, loaded([], [runReport]))
        // Pressing the same kind again clears it: an empty set asks for every configured kind.
        .click(chip('data-filter-kind', 'run'))
        .expectExact(LoadActivity.make({ since: '2h', level: 'error', kinds: [] }))
        .resolve(LoadActivity, loaded([run(1_700_000_200_000)], [runReport]))
    }),
  )

  it.effect('two panels keep their own filters: changing one leaves the other’s alone', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(ActivityNoDeps, {})
      const second = yield* HtmlScene.make(ActivityNoDeps, {})
      for (const scene of [first, second]) scene.resolve(LoadActivity, loaded([run(1_700_000_200_000)], [runReport]))

      // The first panel narrows its own window and level.
      first
        .click(chip('data-filter-since', '30m'))
        .expectExact(LoadActivity.make({ since: '30m', level: '', kinds: [] }))
        .resolve(LoadActivity, loaded([run(1_700_000_200_000)], [runReport]))
        .click(chip('data-filter-level', 'warn'))
        .expectExact(LoadActivity.make({ since: '30m', level: 'warn', kinds: [] }))
        .resolve(LoadActivity, loaded([], [runReport]))
        .expect(chip('data-filter-level', 'warn'))
        .toHaveAttribute('aria-pressed', 'true')

      // The second panel never saw either change: it still asks for everything, from its own model.
      second
        .expect(chip('data-filter-since', ''))
        .toHaveAttribute('aria-pressed', 'true')
        .expect(chip('data-filter-level', ''))
        .toHaveAttribute('aria-pressed', 'true')
        .expect(chip('data-filter-since', '30m'))
        .toHaveAttribute('aria-pressed', 'false')
        .click(chip('data-filter-level', 'error'))
        .expectExact(LoadActivity.make({ since: '', level: 'error', kinds: [] }))
        .resolve(LoadActivity, loaded([run(1_700_000_200_000, { level: 'error' })], [runReport]))
      // Each panel kept its own filters: the first one's level chip is still the one it chose, not this panel's.
      first.expect(chip('data-filter-level', 'warn')).toHaveAttribute('aria-pressed', 'true')
      first.expect(chip('data-filter-level', 'error')).toHaveAttribute('aria-pressed', 'false')
      second.expect(chip('data-filter-level', 'error')).toHaveAttribute('aria-pressed', 'true')
      second.expect(chip('data-filter-level', 'warn')).toHaveAttribute('aria-pressed', 'false')
      assert.lengthOf(first.all(Locator.attr('data-activity', 'run:r1700000200000')), 0, 'the first panel shows what its own level filter answered')
      assert.lengthOf(second.all(Locator.attr('data-activity', 'run:r1700000200000')), 1)
    }),
  )

  it.effect('scene: a link naming an entry folded into a row opens that row, not nothing', () =>
    Effect.gen(function* () {
      // The address bar names the second of two identical sessions: the fold draws them as one row, and that row is
      // the one the link opens — a newer entry arriving in front of it must not lose the entry a reload names.
      globalThis.history.replaceState(null, '', '/?p.activity.entry=session%3As4')
      const s = yield* HtmlScene.make(ActivityNoDeps, {})
      const session = (at: number) => run(at, { id: `session:s${at}`, kind: 'session', title: 'local connected via websocket', inspect: null })
      s.resolve(LoadActivity, loaded([session(5), session(4), run(2), session(1)], [runReport]))
        .expect(Locator.attr('data-activity-repeat', '2'))
        .toExist()
        .expect(chip('data-activity-toggle', 'session:s4'))
        .toHaveAttribute('aria-expanded', 'true')
        // The row it folded into is still one row, and pressing it closes what the link opened.
        .click(chip('data-activity-toggle', 'session:s4'))
        .expect(chip('data-activity-toggle', 'session:s5'))
        .toHaveAttribute('aria-expanded', 'false')
    }),
  )
})
