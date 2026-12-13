// @vitest-environment happy-dom
import { Menu, MenuEvents } from '@effect/ui-kit'
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { ActivityEntry, KindReport } from '../src/contracts.ts'
import { Effect } from 'effect'
import { ActivityEvents, ActivityMessage, ActivityNoDeps, activityUrl, LoadActivity } from '../src/ui/activity.ts'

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
  inspect: 'notre runs inspect r1',
  ...over,
})

const healthReport: KindReport = { kind: 'health', state: 'withheld', count: 0, message: 'Ask an admin, or run `notre activity` on the host.' }
const runReport: KindReport = { kind: 'run', state: 'ok', count: 1, message: null }

/** When every read in this file answered: 2023-11-16 22:13 UTC, two days after the rows' fixed moments. */
const readAt = 1_700_172_800_000

const loaded = (entries: ReadonlyArray<ActivityEntry>, kinds: ReadonlyArray<KindReport>) =>
  ActivityMessage.Loaded({ entries: [...entries], kinds: [...kinds], now: readAt })

const chip = (attribute: string, value: string) => Locator.attr(attribute, value)

/** The filter menus as ui-kit's `Menu` reports them: the wide row has one per filter, the narrow pane one for all three. */
type FilterMenu = 'since' | 'level' | 'kinds' | 'all'
const opened = (menu: FilterMenu) => MenuEvents.RequestedOpen({ reason: 'trigger-press', triggerId: `activity-filter-${menu}-trigger` })
const picked = (value: string, checked?: boolean) => MenuEvents.Picked(checked === undefined ? { value } : { value, checked })
const menuOf = (menu: FilterMenu) => `activity-filter-${menu}`
const trigger = (menu: FilterMenu) => Locator.attr('data-filter-menu', menu)

/** A panel opened on a URL that names no filter: the read of its URL state answers the defaults. */
const fresh = () => Effect.map(HtmlScene.make(ActivityNoDeps, {}), s => s.resolve(activityUrl.reading, activityUrl.defaults))

describe('Activity on Effect UI', () => {
  it.effect('scene: identical entries in a row fold into one row with their count; a different one between them breaks the run', () =>
    Effect.gen(function* () {
      const s = yield* fresh()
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

  it.effect('scene: rows group by day under a day heading, a run never folds across two days, and each row carries its kind twice: a badge and a dot', () =>
    Effect.gen(function* () {
      const s = yield* fresh()
      const day = 86_400_000
      // 2023-11-14 22:13 and 21:13 UTC, then the same title on 2023-11-13: three rows under two days.
      const late = 1_700_000_000_000
      const session = (at: number) => run(at, { id: `session:s${at}`, kind: 'session', title: 'local connected via websocket', inspect: null })
      s.resolve(
        LoadActivity,
        loaded(
          [session(late), session(late - 3_600_000), session(late - day), run(readAt, { id: 'run:now' })].toSorted((a, b) => b.at - a.at),
          [runReport],
        ),
      )
        // DSH's Activity feed: a quiet day heading, Today for today, then the date.
        .expect(Locator.attr('data-activity-day'))
        .toHaveCount(3)
        .expect(Locator.inside(Locator.attr('data-activity-day', 'today'), Locator.attr('data-activity-day-label')))
        .toHaveText('Today')
        .expect(Locator.inside(Locator.attr('data-activity-day', '2023-11-14'), Locator.attr('data-activity-day-label')))
        .toHaveText('Tue, Nov 14, 2023')
        .expect(Locator.inside(Locator.attr('data-activity-day', '2023-11-14'), Locator.attr('data-activity-repeat', '2')))
        .toHaveText('×2')
        .expect(Locator.inside(Locator.attr('data-activity-day', '2023-11-13'), Locator.attr('data-activity')))
        .toHaveCount(1)
        // Under its day a row says the time only; the full moment is its tooltip.
        .expect(Locator.inside(Locator.attr('data-activity', `session:s${late}`), Locator.attr('data-activity-at')))
        .toHaveText('22:13')
        .expect(Locator.inside(Locator.attr('data-activity', `session:s${late}`), Locator.attr('data-activity-at')))
        .toHaveAttribute('data-tip', '2023-11-14 22:13 UTC')
        // A narrow pane shows the kind as a dot, named for a screen reader and a hover.
        .expect(Locator.inside(Locator.attr('data-activity', `session:s${late}`), Locator.attr('data-activity-dot')))
        .toHaveAttribute('data-tip', 'session')
    }),
  )

  it.effect('scene: a failed read offers one Retry that asks again with the same window, level and kinds', () =>
    Effect.gen(function* () {
      const s = yield* fresh()
      s.resolve(LoadActivity, ActivityMessage.Failed({ message: 'ActivityStoreError: database is locked' }))
        .expect(Locator.attr('id', 'activity-retry'))
        .toHaveCount(1)
        .click(Locator.attr('id', 'activity-retry'))
        .expectExact(LoadActivity.make({ since: '', level: '', kinds: [] }))
        .expect(HtmlLocator.role('alert'))
        .toBeAbsent()
        .resolve(LoadActivity, loaded([], [runReport]))
    }),
  )

  it.effect('scene: a failed kind offers Retry too', () =>
    Effect.gen(function* () {
      const s = yield* fresh()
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
      const s = yield* fresh()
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
        .resolve(activityUrl.writing, undefined)
        .expect(Locator.attr('data-activity-detail', ''))
        .toHaveText('step 3 failed: model timeout')
        .expect(Locator.attr('data-activity-inspect', ''))
        .toHaveText('notre runs inspect r1')
        .click(chip('data-activity-toggle', 'run:r1700000200000'))
        .resolve(activityUrl.writing, undefined)
        .expect(Locator.attr('data-activity-detail', ''))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a kind the caller may not read is one line with its message, and no empty state claims there is none', () =>
    Effect.gen(function* () {
      const s = yield* fresh()
      s.resolve(LoadActivity, loaded([run(1_700_000_200_000)], [runReport, healthReport]))
        .expect(Locator.attr('data-kind-report', 'health'))
        .toHaveAttribute('data-kind-state', 'withheld')
        .expect(Locator.attr('data-kind-report', 'health'))
        .toHaveText('Health activity is hidden from you. Ask an admin, or run `notre activity` on the host.')
        // The one kind that answered ok is not restated: only the kinds that could not be read print.
        .expect(Locator.attr('data-kind-report', 'run'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a kind no plugin records is a quiet note, never a config key, with one action that opens the plugins', () =>
    Effect.gen(function* () {
      const s = yield* fresh()
      const trace: KindReport = {
        kind: 'trace',
        state: 'unavailable',
        count: 0,
        message: 'Enable the plugin that owns trace activity, or drop it from activity.kinds.',
      }
      s.resolve(LoadActivity, loaded([run(1_700_000_200_000)], [runReport, trace]))
        .expect(Locator.attr('data-kind-report', 'trace'))
        .toHaveAttribute('role', 'note')
        .expect(Locator.inside(Locator.attr('data-kind-report', 'trace'), Locator.attr('data-kind-text')))
        .toHaveText('Trace activity is not recorded: no enabled plugin records it.')
        .expect(Locator.attr('data-kind-action', 'trace'))
        .toHaveText('Plugins')
        .click(Locator.attr('data-kind-action', 'trace'))
        .emitted(ActivityEvents.RunCommand({ command: 'settings.section', input: { section: 'plugin:plugins' } }))
    }),
  )

  it.effect('scene: a failed read shows why as an alert, and no empty state claims there is none', () =>
    Effect.gen(function* () {
      const s = yield* fresh()
      s.resolve(LoadActivity, ActivityMessage.Failed({ message: 'OperationDenied: activity.list is not exposed by this server' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('OperationDenied: activity.list is not exposed by this server')
        .expect(Locator.attr('id', 'activity-empty'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: the wide filter row is one menu per filter, each naming its choice; a pick asks again with this panel’s filters', () =>
    Effect.gen(function* () {
      const s = yield* fresh()
      s.resolve(LoadActivity, loaded([run(1_700_000_200_000)], [runReport, { kind: 'plugin', state: 'ok', count: 0, message: null }, healthReport]))
        // Linear's filter bar / Vercel's log filters: one compact trigger per filter, its current choice in it.
        .expect(trigger('since'))
        .toHaveAttribute('data-filter-value', 'All')
        .expect(trigger('level'))
        .toHaveAttribute('data-filter-value', 'All')
        .expect(trigger('kinds'))
        .toHaveAttribute('data-filter-value', 'All')
        // Closed: the row is three triggers, not three rows of chips.
        .expect(trigger('kinds'))
        .toHaveAttribute('aria-expanded', 'false')
        .childEmit(Menu, menuOf('kinds'), opened('kinds'))
        .expect(trigger('kinds'))
        .toHaveAttribute('aria-expanded', 'true')
        // Every kind this installation fans out over is a choice, from the first unfiltered read, with its count.
        .expect(Locator.inside(Locator.attr('id', menuOf('kinds')), Locator.inside(chip('data-filter-kind', 'run'), Locator.attr('data-filter-count'))))
        .toHaveText('1')
        .expect(Locator.inside(Locator.attr('id', menuOf('kinds')), Locator.inside(chip('data-filter-kind', 'plugin'), Locator.attr('data-filter-count'))))
        .toHaveText('0')
        // A kind with no count says why in words, never its raw state.
        .expect(Locator.inside(Locator.attr('id', menuOf('kinds')), Locator.inside(chip('data-filter-kind', 'health'), Locator.attr('data-filter-count'))))
        .toHaveText('hidden')
        .childEmit(Menu, menuOf('since'), picked('since:2h'))
        .resolve(activityUrl.writing, undefined)
        .expectExact(LoadActivity.make({ since: '2h', level: '', kinds: [] }))
        .resolve(LoadActivity, loaded([run(1_700_000_200_000)], [runReport]))
        .expect(trigger('since'))
        .toHaveAttribute('data-filter-value', '2h')
        .childEmit(Menu, menuOf('level'), picked('level:error'))
        .resolve(activityUrl.writing, undefined)
        .expectExact(LoadActivity.make({ since: '2h', level: 'error', kinds: [] }))
        .resolve(LoadActivity, loaded([], [runReport]))
        .expect(Locator.attr('id', 'activity-empty'))
        .toExist()
        .childEmit(Menu, menuOf('kinds'), picked('kind:run', true))
        .resolve(activityUrl.writing, undefined)
        .expectExact(LoadActivity.make({ since: '2h', level: 'error', kinds: ['run'] }))
        .resolve(LoadActivity, loaded([], [runReport]))
        .expect(trigger('kinds'))
        .toHaveAttribute('data-filter-value', 'run')
        // Picking the same kind again clears it: an empty set asks for every configured kind.
        .childEmit(Menu, menuOf('kinds'), picked('kind:run', false))
        .resolve(activityUrl.writing, undefined)
        .expectExact(LoadActivity.make({ since: '2h', level: 'error', kinds: [] }))
        .resolve(LoadActivity, loaded([run(1_700_000_200_000)], [runReport]))
    }),
  )

  it.effect('scene: a narrow pane has one Filter menu holding the three filters, and counts the ones set', () =>
    Effect.gen(function* () {
      const s = yield* fresh()
      s.resolve(LoadActivity, loaded([run(1_700_000_200_000)], [runReport]))
        .expect(trigger('all'))
        .toHaveAttribute('data-filter-active', '0')
        .childEmit(Menu, menuOf('all'), opened('all'))
        .expect(Locator.inside(Locator.attr('id', menuOf('all')), chip('data-filter-since', '7d')))
        .toExist()
        .expect(Locator.inside(Locator.attr('id', menuOf('all')), chip('data-filter-level', 'warn')))
        .toExist()
        .expect(Locator.inside(Locator.attr('id', menuOf('all')), chip('data-filter-kind', 'run')))
        .toExist()
        .childEmit(Menu, menuOf('all'), picked('since:7d'))
        .resolve(activityUrl.writing, undefined)
        .expectExact(LoadActivity.make({ since: '7d', level: '', kinds: [] }))
        .resolve(LoadActivity, loaded([run(1_700_000_200_000)], [runReport]))
        // The menu stays open after a pick, so a person sets the window and the level in one visit.
        .expect(trigger('all'))
        .toHaveAttribute('aria-expanded', 'true')
        .childEmit(Menu, menuOf('all'), picked('level:warn'))
        .resolve(activityUrl.writing, undefined)
        .expectExact(LoadActivity.make({ since: '7d', level: 'warn', kinds: [] }))
        .resolve(LoadActivity, loaded([], [runReport]))
        .expect(trigger('all'))
        .toHaveAttribute('data-filter-active', '2')
    }),
  )

  it.effect('scene: Clear shows once a filter is set and asks for everything again', () =>
    Effect.gen(function* () {
      const s = yield* fresh()
      s.resolve(LoadActivity, loaded([run(1_700_000_200_000)], [runReport]))
        .expect(Locator.attr('data-filter-clear'))
        .toBeAbsent()
        .childEmit(Menu, menuOf('level'), picked('level:error'))
        .resolve(activityUrl.writing, undefined)
        .expectExact(LoadActivity.make({ since: '', level: 'error', kinds: [] }))
        .resolve(LoadActivity, loaded([], [runReport]))
        .click(Locator.attr('data-filter-clear'))
        .resolve(activityUrl.writing, undefined)
        .expectExact(LoadActivity.make({ since: '', level: '', kinds: [] }))
        .resolve(LoadActivity, loaded([run(1_700_000_200_000)], [runReport]))
        .expect(Locator.attr('data-filter-clear'))
        .toBeAbsent()
    }),
  )

  it.effect('two panels keep their own filters: changing one leaves the other’s alone', () =>
    Effect.gen(function* () {
      const first = yield* fresh()
      const second = yield* fresh()
      for (const scene of [first, second]) scene.resolve(LoadActivity, loaded([run(1_700_000_200_000)], [runReport]))

      // The first panel narrows its own window and level.
      first
        .childEmit(Menu, menuOf('since'), picked('since:30m'))
        .resolve(activityUrl.writing, undefined)
        .expectExact(LoadActivity.make({ since: '30m', level: '', kinds: [] }))
        .resolve(LoadActivity, loaded([run(1_700_000_200_000)], [runReport]))
        .childEmit(Menu, menuOf('level'), picked('level:warn'))
        .resolve(activityUrl.writing, undefined)
        .expectExact(LoadActivity.make({ since: '30m', level: 'warn', kinds: [] }))
        .resolve(LoadActivity, loaded([], [runReport]))
        .expect(trigger('level'))
        .toHaveAttribute('data-filter-value', 'Warn')

      // The second panel never saw either change: it still asks for everything, from its own model.
      second
        .expect(trigger('since'))
        .toHaveAttribute('data-filter-value', 'All')
        .expect(trigger('level'))
        .toHaveAttribute('data-filter-value', 'All')
        .childEmit(Menu, menuOf('level'), picked('level:error'))
        .resolve(activityUrl.writing, undefined)
        .expectExact(LoadActivity.make({ since: '', level: 'error', kinds: [] }))
        .resolve(LoadActivity, loaded([run(1_700_000_200_000, { level: 'error' })], [runReport]))
      // Each panel kept its own filters: the first one's level is still the one it chose, not this panel's.
      first.expect(trigger('level')).toHaveAttribute('data-filter-value', 'Warn')
      first.expect(trigger('since')).toHaveAttribute('data-filter-value', '30m')
      second.expect(trigger('level')).toHaveAttribute('data-filter-value', 'Error')
      second.expect(trigger('since')).toHaveAttribute('data-filter-value', 'All')
      assert.lengthOf(first.all(Locator.attr('data-activity', 'run:r1700000200000')), 0, 'the first panel shows what its own level filter answered')
      assert.lengthOf(second.all(Locator.attr('data-activity', 'run:r1700000200000')), 1)
    }),
  )

  it.effect('scene: a link opens the panel on its window, level, kinds and open entry, and asks for exactly those', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ActivityNoDeps, {})
      s.resolve(activityUrl.reading, { since: '2h', level: 'warn', kinds: ['run'], entry: 'run:r1700000200000' })
        .expectExact(LoadActivity.make({ since: '2h', level: 'warn', kinds: ['run'] }))
        .resolve(LoadActivity, loaded([run(1_700_000_200_000, { level: 'warn', detail: 'step 3 failed' })], [runReport]))
        .expect(trigger('since'))
        .toHaveAttribute('data-filter-value', '2h')
        .expect(Locator.attr('data-activity-detail', ''))
        .toExist()
    }),
  )

  it.effect('scene: a link naming an entry folded into a row opens that row, not nothing', () =>
    Effect.gen(function* () {
      // The address bar names the second of two identical sessions: the fold draws them as one row, and that row is
      // the one the link opens — a newer entry arriving in front of it must not lose the entry a reload names.
      const s = yield* HtmlScene.make(ActivityNoDeps, {})
      const session = (at: number) => run(at, { id: `session:s${at}`, kind: 'session', title: 'local connected via websocket', inspect: null })
      s.resolve(activityUrl.reading, { ...activityUrl.defaults, entry: 'session:s4' })
        .expectExact(LoadActivity.make({ since: '', level: '', kinds: [] }))
        .resolve(LoadActivity, loaded([session(5), session(4), run(2), session(1)], [runReport]))
        .expect(Locator.attr('data-activity-repeat', '2'))
        .toExist()
        .expect(chip('data-activity-toggle', 'session:s4'))
        .toHaveAttribute('aria-expanded', 'true')
        // The row it folded into is still one row, and pressing it closes what the link opened.
        .click(chip('data-activity-toggle', 'session:s4'))
        .resolve(activityUrl.writing, undefined)
        .expect(chip('data-activity-toggle', 'session:s5'))
        .toHaveAttribute('aria-expanded', 'false')
    }),
  )
})
