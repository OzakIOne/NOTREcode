import * as NodeServices from '@effect/platform-node/NodeServices'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import type { BoardRow, BoardView } from '@notrecode/workstream/contracts'
import { workstreamBoard } from '@notrecode/workstream/contracts'
import { workstreamPlugin } from '@notrecode/workstream'
import { DragRows } from '@notrecode/web-plugin/row-drag'
import { LoadBoard, LoadHistory, LoadSources, ReadOpening, WorkMessage, WorkNoDeps, workUrl } from '@notrecode/workstream/ui/work'
import { Effect, FileSystem, Path } from 'effect'
import { operations, sharedPreview, SharedWorkFailure } from '../src/contracts.ts'
import { sharedWorkPlugin } from '../src/plugin.ts'
import { sharedItem } from '../src/ui-metadata.ts'

const sharedIds = operations.map(operation => operation.id)

it.effect('with workstream alone, the board answers and no registered operation id contains shared', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped()
    const filename = path.join(yield* fs.makeTempDirectoryScoped(), 'workstream.db')
    yield* Effect.gen(function* () {
      const kernel = yield* makeKernel([workstreamPlugin()])
      const board = yield* kernel.invoke(workstreamBoard, { roots: [root] })
      assert.deepStrictEqual(board.rows, [])
      const ids = (yield* kernel.operations).map(operation => operation.id)
      assert.deepStrictEqual(
        ids.filter(id => /shared/iu.test(id)),
        [],
      )
    }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)

it.effect('with both on, every sharedWork operation is registered next to the board', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const filename = path.join(yield* fs.makeTempDirectoryScoped(), 'both.db')
    yield* Effect.gen(function* () {
      const kernel = yield* makeKernel([workstreamPlugin(), sharedWorkPlugin()])
      const ids = (yield* kernel.operations).map(operation => operation.id)
      assert.deepStrictEqual(ids.filter(id => id.startsWith('sharedWork.')).sort(), [...sharedIds].sort())
      assert.include(ids, workstreamBoard.id)
    }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)

it.effect('with workstream off, preview refuses with a typed error that names Workstreams', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const filename = path.join(yield* fs.makeTempDirectoryScoped(), 'shared-only.db')
    yield* Effect.gen(function* () {
      const kernel = yield* makeKernel([sharedWorkPlugin()])
      const error = yield* kernel.invoke(sharedPreview, { ids: ['aaaa0001'] }).pipe(Effect.flip)
      assert.instanceOf(error, SharedWorkFailure)
      assert.include(error.hint, 'Enable Workstreams')
    }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)

const now = Date.UTC(2026, 11, 7, 12, 0, 0)

/** One work file's item, as the board draws it, without our dependency: a title, a stage and its plan. */
const item: BoardRow = {
  key: '/dev/notrecode:tm000002',
  id: 'tm000002',
  mark: 'idle',
  label: null,
  note: 'Wrap long lines',
  title: 'Wrap long lines',
  stage: 'in-progress',
  stageText: 'In progress',
  project: '/dev/notrecode',
  kind: 'item',
  state: 'open',
  text: 'Wrap long lines',
  workstream: { id: 'ws000001', title: 'Files panel' },
  plan: { id: 'pn000001', title: 'Highlighting' },
  threads: [],
  commits: [],
  writtenAt: null,
  attention: null,
  questions: [],
  waitingQuestions: [],
  next: null,
  command: null,
  stalled: null,
  queue: null,
  path: 'plans/work/files.md',
  line: 3,
}

const board: BoardView = {
  projects: [{ root: '/dev/notrecode', name: 'NOTREcode', repository: 'acme/NOTREcode', error: null, commits: 'current' }],
  threads: [],
  rows: [item],
  groups: [],
  changelog: [],
  counts: { queued: 0, inProgress: 1, built: 0, landed: 0, closed: 0, needsYou: 0 },
  since: now - 30 * 24 * 3_600_000,
}

/** The work list's own drag (`DragRows`): the scene acknowledges it, as any panel that draws rows does. */
const dragRows = DragRows({ row: 'data-work-drag', grip: 'data-work-grip' })

// The sheet is the page's own: nothing of this plugin registered, so the slot it would fill holds no item at all.
// Planted fault: contribute an item that draws a box for a task it cannot share (an empty row, or a Share that refuses).
it.effect('scene: with shared work off the item sheet opens and works, with no empty row and no dead button', () =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(WorkNoDeps, {})
    s.resolve(LoadSources, WorkMessage.SourcesLoaded({ sources: [] }))
      .resolve(workUrl.reading, workUrl.defaults)
      .resolve(ReadOpening, WorkMessage.Opened({ thread: '', item: '', project: '', instance: '' }))
      .resolve(LoadBoard, WorkMessage.Loaded({ board, now }))
      .expectMount(dragRows)
      .click(Locator.attr('data-work-row', 'tm000002'))
      .resolve(workUrl.writing, undefined)
      // The sheet reads its Activity when it opens; this row is about the item slot, so its history is empty.
      .resolve(LoadHistory, WorkMessage.HistoryLoaded({ key: '', entries: [] }))
      .expect(Locator.attr('data-work-detail', 'tm000002'))
      .toExist()
      .expect(Locator.attr('data-work-section', 'threads'))
      .toExist()
      .expect(Locator.attr('data-work-item-slot'))
      .toBeAbsent()
      .expect(Locator.attr('data-slot-item', sharedItem.id))
      .toBeAbsent()
      .expect(Locator.attr('data-shared-item'))
      .toBeAbsent()
      .expect(Locator.attr('data-shared-item-share'))
      .toBeAbsent()
  }),
)

it.effect('the item this plugin adds is declared as data for Workstreams, and Workstreams names none of its operations', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    assert.strictEqual(sharedItem.slot, 'workstream.item')
    assert.strictEqual(sharedItem.source._tag, 'Island')
    assert.deepStrictEqual(sharedItem.requires, ['sharedWork.list', 'sharedWork.preview', 'sharedWork.share'])
    // Workstreams' own sources, found through its package name: no path climbs out of this plugin.
    const root = path.dirname(yield* path.fromFileUrl(new URL(import.meta.resolve('@notrecode/workstream'))))
    const files = yield* fs.readDirectory(root, { recursive: true })
    const named = yield* Effect.forEach(
      files.filter(file => file.endsWith('.ts')),
      file => fs.readFileString(path.join(root, file)).pipe(Effect.map(text => (text.includes('sharedWork.') ? [file] : []))),
      { concurrency: 8 },
    )
    assert.deepStrictEqual(named.flat(), [])
  }).pipe(Effect.provide(NodeServices.layer)),
)
