import { HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { IslandEvents } from '@notrecode/web-plugin'
import { Effect, Schema } from 'effect'
import type { BoardSummary } from '../src/contracts.ts'
import { whiteboardPlugin } from '../src/index.ts'
import BoardsIsland, {
  AskEdit,
  AskRemove,
  BoardCanvas,
  Boards,
  BoardsEvents,
  BoardsMessage,
  BoardsNoDeps,
  CreateBoard,
  LoadBoards,
  RemoveBoard,
} from '../src/ui/boards.ts'
import { boardsPanel } from '../src/ui-metadata.ts'
import { database } from './harness.ts'

/** The layout package's seam as a fixture: `ui.contributions` with no contribution of its own. */
const uiContributions = defineOperation({
  id: 'ui.contributions',
  kind: 'query',
  input: Schema.Struct({ slot: Schema.optionalKey(Schema.String) }),
  output: Schema.Array(Schema.Unknown),
})

const uiSeam = definePlugin({
  id: 'ui-seam-fixture',
  version: '1.0.0',
  operations: [uiContributions],
  setup: Effect.succeed([contribute(uiContributions).impl({ name: 'empty', strength: 'default', run: () => Effect.succeed([]) })]),
})

const PanelKind = Schema.Struct({
  _tag: Schema.Literal('PanelKind'),
  plugin: Schema.String,
  id: Schema.String,
  multiple: Schema.optionalKey(Schema.Boolean),
  source: Schema.Struct({ _tag: Schema.String, module: Schema.optionalKey(Schema.String) }),
})

const board = (over: Partial<BoardSummary> = {}): BoardSummary => ({
  id: '11111111-1111-4111-8111-111111111111',
  title: 'Auth flow',
  project: null,
  thread: 't1',
  revision: 1,
  elementCount: 3,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
  deletedAt: null,
  ...over,
})
const architecture = board({ id: '22222222-2222-4222-8222-222222222222', title: 'Architecture', project: 'p1', thread: null })
const auth = board()

const openOf = (summary: BoardSummary) => Locator.inside(Locator.attr('data-board', summary.id), Locator.attr('data-board-action', 'open'))

type BoardsScene = Effect.Success<ReturnType<typeof HtmlScene.make<typeof BoardsNoDeps>>>
const listed = (s: BoardsScene, boards: ReadonlyArray<BoardSummary>) => s.resolve(LoadBoards, BoardsMessage.Loaded({ boards }))

describe('Whiteboards panel', () => {
  it.effect('the plugin contributes one multi-instance panel kind drawn by its own island', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([whiteboardPlugin(), uiSeam])
      const entries = yield* kernel.invoke(uiContributions, {})
      const panels = entries.flatMap(entry => {
        const decoded = Schema.decodeUnknownOption(PanelKind)(entry)
        return decoded._tag === 'Some' && decoded.value.plugin === 'whiteboard' ? [decoded.value] : []
      })
      assert.deepStrictEqual(
        panels.map(panel => [panel.id, panel.multiple, panel.source.module]),
        [['whiteboard', true, '@notrecode/whiteboard/ui/boards']],
      )
      assert.strictEqual(BoardsIsland.component, Boards)
      assert.strictEqual(BoardsIsland.events, BoardsEvents)
      assert.deepStrictEqual(boardsPanel.source, { _tag: 'Island', module: '@notrecode/whiteboard/ui/boards' })
    }).pipe(Effect.provide(database)),
  )

  it.effect('scene: lists boards with their scope, creates one and opens it, deletes after asking', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BoardsNoDeps, {})
      const created = board({ id: '33333333-3333-4333-8333-333333333333', title: 'Sequence' })
      listed(s, [auth, architecture])
        .expect(Locator.attr('data-board'))
        .toHaveCount(2)
        .expect(Locator.attr('data-board', architecture.id))
        .toHaveText(/Architecture[\s\S]*project/u)
        .type(Locator.attr('data-board-title'), ' Sequence ')
        .click(Locator.attr('data-board-action', 'create'))
        .expectExact(CreateBoard.make({ title: 'Sequence' }))
        .resolve(CreateBoard, BoardsMessage.Created({ board: created }))
        .emitted(IslandEvents.TitleChanged({ title: 'Sequence' }))
        .expectMount(BoardCanvas({ boardId: created.id }))
        .expect(Locator.attr('data-board-open', created.id))
        .toExist()
        .expect(Locator.attr('data-board-status'))
        .toHaveText('Opening…')
        .click(Locator.attr('data-board-action', 'back'))
        .emitted(IslandEvents.TitleChanged({ title: '' }))
        .resolve(LoadBoards, BoardsMessage.Loaded({ boards: [created, auth, architecture] }))
        .expect(Locator.attr('data-board'))
        .toHaveCount(3)
        .expect(Locator.attr('data-board-title'))
        .toHaveValue('')
        .click(Locator.inside(Locator.attr('data-board', architecture.id), Locator.attr('data-board-action', 'remove')))
        .expectExact(AskRemove.make({ id: architecture.id, title: 'Architecture' }))
        .resolve(AskRemove, BoardsMessage.ClickedRemoveConfirmed({ id: architecture.id }))
        .expectExact(RemoveBoard.make({ id: architecture.id }))
        .resolve(RemoveBoard, BoardsMessage.Removed({ id: architecture.id }))
        .expect(Locator.attr('data-board', architecture.id))
        .toBeAbsent()
        .expect(Locator.attr('data-board'))
        .toHaveCount(2)
    }),
  )

  it.effect('scene: a conflict offers the newer version, and loading it remounts the canvas', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BoardsNoDeps, {})
      listed(s, [auth])
        .click(Locator.attr('data-board-action', 'open'))
        .emitted(IslandEvents.TitleChanged({ title: 'Auth flow' }))
        .mounted(BoardCanvas, { _tag: 'Loaded', title: 'Auth flow', revision: 1 })
        .expect(Locator.attr('data-board-status'))
        .toHaveText('Saved')
        .mounted(BoardCanvas, { _tag: 'Conflict', revision: 2 })
        .expect(Locator.attr('data-board-status'))
        .toHaveText('Changed elsewhere')
        .click(Locator.attr('data-board-action', 'reload'))
        .expectMount(BoardCanvas({ boardId: auth.id }))
        .expect(Locator.attr('data-board-status'))
        .toHaveText('Opening…')
        .expect(Locator.attr('data-board-action', 'reload'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a board you may only look at says so as a warning, with Look only in the corner, never as an error', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BoardsNoDeps, {})
      listed(s, [auth])
        .click(Locator.attr('data-board-action', 'open'))
        .emitted(IslandEvents.TitleChanged({ title: 'Auth flow' }))
        .mounted(BoardCanvas, { _tag: 'Loaded', title: 'Auth flow', revision: 1 })
        .mounted(BoardCanvas, { _tag: 'LookOnly', message: 'You may look at this board, not draw on it.' })
        .expect(Locator.attr('data-board-status'))
        .toHaveText('Look only')
        .expect(Locator.attr('data-notice-tone', 'warning'))
        .toHaveText(/^You may look at this board, not draw on it\.Ask to edit$/u)
        .expect(Locator.attr('data-boards-error'))
        .toBeAbsent()
        .expect(Locator.attr('role', 'alert'))
        .toBeAbsent()
        .click(Locator.attr('data-board-action', 'back'))
        .emitted(IslandEvents.TitleChanged({ title: '' }))
        .resolve(LoadBoards, BoardsMessage.Loaded({ boards: [auth] }))
        .expect(Locator.attr('data-notice-tone'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: Ask to edit on a look-only thread board asks its thread for write and then says it was asked', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BoardsNoDeps, {})
      listed(s, [auth])
        .click(Locator.attr('data-board-action', 'open'))
        .emitted(IslandEvents.TitleChanged({ title: 'Auth flow' }))
        .mounted(BoardCanvas, { _tag: 'Loaded', title: 'Auth flow', revision: 1 })
        .mounted(BoardCanvas, { _tag: 'LookOnly', message: 'You may look at this board, not draw on it.' })
        .click(Locator.attr('data-notice-action', 'Ask to edit'))
        .expectExact(AskEdit.make({ thread: 't1' }))
        .expect(Locator.attr('data-notice-action', 'Ask to edit'))
        .toHaveText('Asking…')
        .resolve(AskEdit, BoardsMessage.AskedEdit())
        .expect(Locator.attr('data-notice-tone', 'warning'))
        .toHaveText('Asked to edit. Those who may share this thread are told.')
        .expect(Locator.attr('data-notice-action', 'Ask to edit'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a failed ask shows its message and the Ask to edit button again', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BoardsNoDeps, {})
      listed(s, [auth])
        .click(Locator.attr('data-board-action', 'open'))
        .emitted(IslandEvents.TitleChanged({ title: 'Auth flow' }))
        .mounted(BoardCanvas, { _tag: 'Loaded', title: 'Auth flow', revision: 1 })
        .mounted(BoardCanvas, { _tag: 'LookOnly', message: 'You may look at this board, not draw on it.' })
        .click(Locator.attr('data-notice-action', 'Ask to edit'))
        .expectExact(AskEdit.make({ thread: 't1' }))
        .resolve(AskEdit, BoardsMessage.AskEditFailed({ message: 'members is not installed — run notre plugins enable members' }))
        .expect(Locator.attr('data-board-ask-error'))
        .toHaveText(/members is not installed/u)
        .expect(Locator.attr('data-notice-action', 'Ask to edit'))
        .toHaveText('Ask to edit')
        .expect(Locator.attr('data-notice-tone', 'warning'))
        .toHaveText(/^You may look at this board, not draw on it\.Ask to edit$/u)
    }),
  )

  it.effect('story: following somebody onto another board shows it here and names it in the tab; the same board again changes nothing', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(BoardsNoDeps, {})
      s.resolve(LoadBoards, BoardsMessage.Loaded({ boards: [auth, architecture] }))
      s.send(BoardsMessage.FollowedToBoard({ id: architecture.id })).emitted(IslandEvents.TitleChanged({ title: 'Architecture' }))
      assert.strictEqual(s.model.openId, architecture.id)
      assert.strictEqual(s.model.openTitle, 'Architecture')
      const model = s.model
      s.send(BoardsMessage.FollowedToBoard({ id: architecture.id }))
      assert.strictEqual(s.model, model, 'the board already shown is kept as it is')
    }),
  )

  it.effect('scene: two panels keep their own open board and half-typed title', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(BoardsNoDeps, {})
      const second = yield* HtmlScene.make(BoardsNoDeps, {})
      listed(first, [auth, architecture])
        .click(openOf(auth))
        .emitted(IslandEvents.TitleChanged({ title: 'Auth flow' }))
        .expectMount(BoardCanvas({ boardId: auth.id }))
        .expect(Locator.attr('data-board-open', auth.id))
        .toExist()
      listed(second, [auth, architecture]).type(Locator.attr('data-board-title'), 'Half typed')
      first.expect(Locator.attr('data-board-open', auth.id)).toExist()
      second.expect(Locator.attr('data-board-open')).toBeAbsent().expect(Locator.attr('data-board-title')).toHaveValue('Half typed')
    }),
  )
})
