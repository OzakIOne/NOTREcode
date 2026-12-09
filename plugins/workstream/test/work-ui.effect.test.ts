import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@maocode/web-plugin'
import { Effect } from 'effect'
import type { BoardRow, BoardView } from '../src/contracts.ts'
import { workCard, workPanel } from '../src/ui-metadata.ts'
import workIsland, { CopyValue, LoadBoard, ReadOpening, ResolveAsk, WorkMessage, WorkNoDeps, WorkRows, workUrl } from '../src/ui/work.ts'

/**
 * The Work panel (docs/research/work-panel-2026-12-07.md): Linear's list grouped by stage, a desktop board over the same
 * rows, the landed changelog by week, "Needs you" as a preset, a detail pane where the person closes or declines an ask,
 * and every filter in the panel's own URL state.
 */

const now = Date.UTC(2026, 11, 7, 12, 0, 0)
const hour = 3_600_000

const row = (over: Partial<BoardRow> & Pick<BoardRow, 'id' | 'text' | 'stage'>): BoardRow => ({
  key: `${over.project ?? '/dev/maocode'}:${over.id}`,
  mark: 'idle',
  stageText: over.stage === 'in-progress' ? 'In progress' : `${over.stage.slice(0, 1).toUpperCase()}${over.stage.slice(1)}`,
  project: '/dev/maocode',
  kind: 'item',
  title: over.title ?? over.text,
  state: 'open',
  workstream: { id: 'ws000001', title: 'Files panel' },
  plan: { id: 'pn000001', title: 'Highlighting' },
  threads: [],
  commits: [],
  attention: null,
  questions: [],
  next: null,
  command: null,
  stalled: null,
  queue: null,
  path: 'plans/work/files.md',
  line: 3,
  ...over,
})

const rows: ReadonlyArray<BoardRow> = [
  row({ id: 'tm000001', text: 'Highlighted lines stay lit', stage: 'landed', state: 'done', commits: [{ id: 'aaaaaaaa1111', onTrunk: true }] }),
  row({ id: 'tm000002', text: 'Wrap long lines', stage: 'in-progress', threads: [{ id: 't-1', title: 'Wrap lines' }] }),
  row({ id: 'tm000003', text: 'Minimap', stage: 'queued' }),
  row({
    id: 'ak000001',
    kind: 'ask',
    text: 'Reveal in Finder',
    stage: 'landed',
    state: 'landed',
    workstream: { id: 'ws000002', title: 'Asks' },
    plan: null,
    commits: [{ id: 'cccccccc', onTrunk: true }],
    attention: { action: 'close', since: now - 50 * hour },
    stalled: { kind: 'landed-not-closed', since: now - 50 * hour },
  }),
  row({
    id: 'ak000002',
    kind: 'ask',
    text: 'Diff tree or flat list',
    stage: 'built',
    state: 'built',
    project: '/dev/other',
    key: '/dev/other:ak000002',
    queue: { position: 2, status: 'queued' },
    threads: [{ id: 't-2', title: 'Diff tree' }],
  }),
]

const board: BoardView = {
  projects: [
    { root: '/dev/maocode', name: 'maocode', error: null },
    { root: '/dev/other', name: 'other', error: null },
  ],
  rows,
  groups: [],
  changelog: [
    { project: '/dev/maocode', commit: 'aaaaaaaa1111', title: 'feat: highlight', at: now - 30 * hour, lines: ['Highlighted lines stay lit'] },
    { project: '/dev/maocode', commit: 'cccccccc1111', title: 'feat: reveal', at: now - 10 * 24 * hour, lines: ['Reveal a file in Finder', 'Copy its path'] },
  ],
  counts: { queued: 1, inProgress: 1, built: 1, landed: 2, closed: 0, needsYou: 1 },
  since: now - 30 * 24 * hour,
}

const opened = (url: Partial<typeof workUrl.defaults> = {}, opening = WorkMessage.Opened({ thread: '', item: '' })) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(WorkNoDeps, {})
    return s
      .resolve(workUrl.reading, { ...workUrl.defaults, ...url })
      .resolve(ReadOpening, opening)
      .resolve(LoadBoard, WorkMessage.Loaded({ board, now }))
  })

describe('Work panel', () => {
  it.effect('is a panel kind any number of times, drawn by its own island, opened by the thread card on a thread and a row', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(workPanel.source, { _tag: 'Island', module: '@maocode/workstream/ui/work' })
      assert.strictEqual(workPanel.multiple, true)
      assert.deepStrictEqual(workPanel.params, ['thread', 'item'])
      assert.strictEqual(workIsland.component !== undefined, true)
      assert.deepStrictEqual(workCard.query, { operation: 'workstream.board', input: { threadId: '{threadId}' } })
      assert.deepStrictEqual(workCard.rows.open.input, { kind: 'workstream.work', params: { thread: '{threadId}', item: '{key}' } })
    }),
  )

  it.effect('the filters keep a stage, a project, a kind, the rows that need the person, a thread and the query', () =>
    Effect.sync(() => {
      const base = { q: '', stage: 'all', project: '', kind: 'all', needs: '', thread: '' } as const
      assert.deepStrictEqual(
        WorkRows.visible(rows, { ...base, needs: 'yes' }).map(each => each.id),
        ['ak000001'],
      )
      assert.deepStrictEqual(
        WorkRows.visible(rows, { ...base, kind: 'ask', project: '/dev/other' }).map(each => each.id),
        ['ak000002'],
      )
      assert.deepStrictEqual(
        WorkRows.visible(rows, { ...base, stage: 'landed' }).map(each => each.id),
        ['tm000001', 'ak000001'],
      )
      assert.deepStrictEqual(
        WorkRows.visible(rows, { ...base, thread: 't-1' }).map(each => each.id),
        ['tm000002'],
      )
      assert.deepStrictEqual(
        WorkRows.visible(rows, { ...base, q: 'LONG' }).map(each => each.id),
        ['tm000002'],
        'the query matches the title',
      )
      assert.deepStrictEqual(
        WorkRows.visible(rows, { ...base, q: 'asks' }).map(each => each.id),
        ['ak000001'],
        'and the workstream',
      )
    }),
  )

  it.effect('the changelog groups landed lines by day then project, and Copy writes them as Markdown', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        WorkRows.changelogDays(board.changelog, '').map(week => week.projects.map(group => group.entries.map(entry => entry.commit))),
        [[['aaaaaaaa1111']], [['cccccccc1111']]],
      )
      assert.strictEqual(
        WorkRows.changelogMarkdown(board.changelog, ''),
        '## Sun, Dec 6\n\n### maocode\n- Highlighted lines stay lit\n\n## Fri, Nov 27\n\n### maocode\n- Reveal a file in Finder\n- Copy its path',
      )
    }),
  )

  it.effect('scene: the list groups rows by stage with a count, and says what the person owes and where a row waits', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.expect(Locator.attr('data-work-group', 'landed'))
        .toHaveText(/Landed\s*2/u)
        .expect(Locator.attr('data-work-group', 'queued'))
        .toHaveText(/Queued\s*1.*Minimap/u)
        .expect(Locator.attr('data-work-needs', 'close'))
        .toHaveText('Needs your close')
        .expect(Locator.attr('data-work-stalled', 'landed-not-closed'))
        .toExist()
        .expect(Locator.attr('data-work-queue', '2'))
        .toHaveText('#2 to land')
        .expect(Locator.attr('data-work-board'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: Needs you narrows to the rows the person owes, and writes the preset to the panel URL', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('data-work-needs-filter'))
        .expectHas(workUrl.save({ ...workUrl.defaults, needs: 'yes' }))
        .resolve(workUrl.writing, undefined)
        .expect(Locator.attr('data-work-row', 'ak000001'))
        .toExist()
        .expect(Locator.attr('data-work-row', 'tm000003'))
        .toBeAbsent()
        .expect(Locator.attr('data-work-needs-filter'))
        .toHaveAttribute('aria-pressed', 'true')
    }),
  )

  it.effect('scene: the board draws one column per stage, and the changelog view reads the window it names', () =>
    Effect.gen(function* () {
      const s = yield* opened({ view: 'board' })
      s.expect(Locator.attr('data-work-column', 'built'))
        .toHaveText(/Built\s*1.*Diff tree or flat list/u)
        .expect(Locator.attr('data-work-column', 'closed'))
        .toHaveText(/Closed\s*0/u)
      const c = yield* opened({ view: 'changelog' })
      c.expect(Locator.attr('data-work-entry', 'aaaaaaaa1111'))
        .toHaveText(/Highlighted lines stay lit/u)
        .click(Locator.attr('data-work-window', '30d'))
        .expectHas(LoadBoard.make({ window: '30d' }))
        .resolve(workUrl.writing, undefined)
        .resolve(LoadBoard, WorkMessage.Loaded({ board, now }))
        .click(Locator.attr('data-work-action', 'copy-changelog'))
        .expectHas(CopyValue.make({ text: WorkRows.changelogMarkdown(board.changelog, ''), what: 'changelog' }))
        .resolve(CopyValue, WorkMessage.Copied({ what: 'changelog', ok: true }))
        .expect(Locator.attr('data-work-notice'))
        .toHaveText('Copied the changelog.')
    }),
  )

  it.effect('scene: a row opens its detail; the person closes a landed ask in their own words, then the board reads again', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('data-work-row', 'ak000001'))
        .resolve(workUrl.writing, undefined)
        .expect(Locator.attr('data-work-detail-stage', 'landed'))
        .toHaveText(/^Landed/u)
        .expect(Locator.attr('data-work-on-trunk', 'true'))
        .toHaveText('on trunk')
        .click(Locator.attr('data-work-action', 'close-ask'))
        .type(Locator.attr('data-work-words'), 'Works in Finder now')
        .click(Locator.attr('data-work-action', 'confirm-resolve'))
        .expectHas(ResolveAsk.make({ root: '/dev/maocode', id: 'ak000001', state: 'closed-by-owner', words: 'Works in Finder now' }))
        .resolve(ResolveAsk, WorkMessage.Resolved({ id: 'ak000001', state: 'closed-by-owner' }))
        .expectHas(LoadBoard.make({ window: '7d' }))
        .resolve(LoadBoard, WorkMessage.Loaded({ board, now }))
        .expect(Locator.attr('data-work-notice'))
        .toHaveText('Closed the ask.')
    }),
  )

  it.effect('scene: a thread in the detail opens in a new tab, as a palette row would', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('data-work-row', 'tm000002'))
        .resolve(workUrl.writing, undefined)
        .click(Locator.attr('data-work-thread', 't-1'))
        .emitted(IslandEvents.RunCommand({ command: 'thread.open', input: { threadId: 't-1', newTab: true } }))
    }),
  )

  it.effect('scene: opened from a thread card, the panel shows that thread and the pressed row', () =>
    Effect.gen(function* () {
      const s = yield* opened({}, WorkMessage.Opened({ thread: 't-2', item: '/dev/other:ak000002' }))
      s.resolve(workUrl.writing, undefined)
        .expect(Locator.attr('data-work-thread-filter', 't-2'))
        .toHaveText(/Diff tree/u)
        .expect(Locator.attr('data-work-row', 'tm000001'))
        .toBeAbsent()
        .expect(Locator.attr('data-work-detail', 'ak000002'))
        .toExist()
    }),
  )

  it.effect('scene: two Work panels keep their own filters, in the URL and on screen (writing plugins, rule 7)', () =>
    Effect.gen(function* () {
      const one = yield* opened()
      const two = yield* opened()
      one.click(Locator.attr('data-work-needs-filter')).resolve(workUrl.writing, undefined)
      one.expect(Locator.attr('data-work-row', 'tm000003')).toBeAbsent()
      two.expect(Locator.attr('data-work-row', 'tm000003')).toExist()
      two.expect(Locator.attr('data-work-needs-filter')).toHaveAttribute('aria-pressed', 'false')
      const search = '?p.workstream.p1.needs=yes&p.workstream.p2.view=board'
      assert.deepStrictEqual(workUrl.decode({ instance: 'p1', search }), { ...workUrl.defaults, needs: 'yes' })
      assert.deepStrictEqual(workUrl.decode({ instance: 'p2', search }), { ...workUrl.defaults, view: 'board' })
    }),
  )
})
