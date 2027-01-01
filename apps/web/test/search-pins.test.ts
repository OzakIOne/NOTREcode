// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { createRegistry } from '@notrecode/docklayout/ui/body'
import type { SearchPin } from '@notrecode/runtime-contracts/search-pin'
import type { PaletteScope } from '@notrecode/runtime-contracts/ui'
import { makeDialogHost } from '@notrecode/ui-control/dialog'
import { Effect } from 'effect'
import type { ShellBodyRequirements } from '../src/web/shell/shell-layout.ts'
import { ShellMessage } from '../src/web/shell/shell-model.ts'
import { makeShellActions, makeShellUpdate } from '../src/web/shell/shell-update.ts'
import { pageActions, shellActions, type PaletteQuery } from '../src/web/shell-actions.ts'
import { objectPage, PaletteRows, rowActionsPage } from '../src/web/views/palette-rows.ts'
import { SearchPins } from '../src/web/views/search-pins.ts'
import { bootModel } from './fixtures/shell-root.ts'

/** The results pinned to the top of Search (`web.searchPins`): what the resting list leads with, and what the shell keeps. */

const context: PaletteQuery = {
  query: '',
  threadId: '',
  followedThreadId: '',
  runId: '',
  busy: false,
  runFailed: false,
  pendingApproval: null,
  composerOpen: false,
  canSend: false,
  canAttach: false,
  enabledPlugins: [],
  pluginsLoaded: false,
}

const threads: PaletteScope = {
  _tag: 'PaletteScope',
  plugin: 'threads',
  id: 'threads.threads',
  title: 'Threads',
  rank: 10,
  search: { operation: 'threads.search', input: { query: '{query}' }, list: 'hits', target: 'thread.id', label: ['{thread.title}'] },
  open: { command: 'page.thread.open', input: { threadId: '{target}' } },
}

const pinOf = (key: string, label: string, id: string, input: SearchPin['command']['input'] = {}): SearchPin => ({ key, label, command: { id, input } })
const newThread = pinOf('action:thread.new', 'An older name', 'page.thread.new')
const oldThread = pinOf('scope:threads.threads:th-9', 'Release plan', 'page.thread.open', { threadId: 'th-9' })

const resting = (pins: ReadonlyArray<SearchPin>, scopes: ReadonlyArray<PaletteScope> = [threads], query = '') =>
  PaletteRows.rows({
    query,
    context: { ...context, searchPins: pins },
    actions: pageActions(),
    scoped: { scopes, rows: { [threads.id]: [{ target: 'th-1', label: 'Lead roadmap', detail: '', state: '' }] }, failures: {} },
  })
const pinnedOf = (rows: ReturnType<typeof resting>) => rows.filter(row => row.group === 'Pinned')

describe('the results pinned to the top of Search', () => {
  it('lead the resting list in the order they were pinned, each listed once', () => {
    const rows = resting([oldThread, newThread])
    assert.deepStrictEqual(
      rows.slice(0, 2).map(row => row.pin),
      [oldThread.key, newThread.key],
    )
    assert.lengthOf(
      rows.filter(row => row.pin === newThread.key),
      1,
    )
    // The live row wins over the name it was pinned under; a thread the page has not read keeps what the pin remembers.
    assert.notStrictEqual(rows[1]?.label, newThread.label)
    assert.strictEqual(rows[0]?.label, 'Release plan')
    assert.deepStrictEqual(rows[0]?.action, { _tag: 'Page', name: 'thread.open', input: { threadId: 'th-9' } })
  })

  it('leave typed results in their ranking', () => {
    assert.deepStrictEqual(
      resting([newThread], [threads], 'new thread').map(row => row.key),
      resting([], [threads], 'new thread').map(row => row.key),
    )
  })

  it('leave out a command that is not on offer now, and a scope no plugin declares', () => {
    assert.deepStrictEqual(pinnedOf(resting([pinOf('action:gone.plugin', 'Gone', 'page.gone.plugin')])), [])
    assert.deepStrictEqual(pinnedOf(resting([oldThread], [])), [])
  })

  it('pin a row without a key of its own by its label, never by its position', () => {
    const rows = PaletteRows.rows({ query: '', context, actions: pageActions() })
    for (const row of rows) assert.notMatch(row.pin ?? '', /:\d+$/u, row.label)
    const pins = rows.flatMap(row => (row.pin === undefined ? [] : [row.pin]))
    assert.strictEqual(new Set(pins).size, pins.length, 'two rows never share a pin')
  })

  it('offer Pin on the actions pages, above the action that takes something away', () => {
    const pinAction = PaletteRows.pinAction(newThread, false)
    const page = PaletteRows.rows({ query: '', context, scope: rowActionsPage, rowActions: [], pinAction })
    assert.deepStrictEqual(
      page.map(row => [row.key, row.label]),
      [[PaletteRows.pinActionKey, 'Pin to the top']],
    )
    assert.strictEqual(PaletteRows.pinAction(newThread, true).label, 'Unpin')
    assert.deepStrictEqual(
      PaletteRows.rows({ query: '', context, scope: objectPage, pinAction }).map(row => row.key),
      [PaletteRows.pinActionKey],
    )
  })

  it('read a stored list without the entries that are no pin, and each one once', () => {
    assert.deepStrictEqual(SearchPins.of([newThread, { key: 'x' }, newThread, oldThread]), [newThread, oldThread])
    assert.deepStrictEqual(SearchPins.of(undefined), [])
  })

  it('moves a pin across hidden results and ignores stale, self and unchanged drops', () => {
    const hidden = pinOf('action:gone.plugin', 'Gone', 'page.gone.plugin')
    const pins = [oldThread, hidden, newThread]
    const move = { key: oldThread.key, target: newThread.key, after: true }
    const moved = SearchPins.move(pins, move)
    assert.deepStrictEqual(moved, [hidden, newThread, oldThread])
    assert.deepStrictEqual(
      pinnedOf(resting(moved)).map(row => row.pin),
      [newThread.key, oldThread.key],
    )
    assert.deepStrictEqual(SearchPins.move(moved, { ...move, after: false }), [hidden, oldThread, newThread])
    assert.strictEqual(SearchPins.move(moved, move), moved)
    assert.strictEqual(SearchPins.move(pins, { ...move, target: oldThread.key }), pins)
    assert.strictEqual(SearchPins.move(pins, { ...move, key: 'missing' }), pins)
    assert.strictEqual(SearchPins.move(pins, { ...move, target: 'missing' }), pins)
  })

  it('page.palette.reorder saves the changed order once and leaves the original command intact', () => {
    const shell = makeShellUpdate({
      registry: createRegistry<ShellBodyRequirements>(),
      shellActions: makeShellActions(Effect.succeed(pageActions)),
      dialogs: makeDialogHost(),
    })
    const model = { ...bootModel(), searchPins: [newThread, oldThread] }
    const move = { key: oldThread.key, target: newThread.key, after: false }
    const message = ShellMessage.MovedSearchPin({ move })
    const reorder = shellActions.find(action => action.name === 'palette.reorder')
    assert.deepStrictEqual(reorder?.run({ m: ShellMessage, model, correlationId: '', input: move }), [message])
    const moved = shell.update(model, message)
    assert.deepStrictEqual(moved.model.searchPins, [oldThread, newThread])
    assert.strictEqual(moved.commands[0]?.name, 'shell/SaveSearchPins')
    assert.isEmpty(shell.update(moved.model, message).commands)
  })

  it('page.palette.pin pins at once and saves, and `pinned: false` takes it out', () => {
    const shell = makeShellUpdate({
      registry: createRegistry<ShellBodyRequirements>(),
      shellActions: makeShellActions(Effect.succeed(pageActions)),
      dialogs: makeDialogHost(),
    })
    const pin = shellActions.find(action => action.name === 'palette.pin')
    const model = bootModel()
    assert.deepStrictEqual(pin?.run({ m: ShellMessage, model, correlationId: '', input: newThread }), [
      ShellMessage.PinnedSearchResult({ pin: newThread, pinned: true }),
    ])
    const pinned = shell.update(model, ShellMessage.PinnedSearchResult({ pin: newThread, pinned: true }))
    assert.deepStrictEqual(pinned.model.searchPins, [newThread])
    assert.strictEqual(pinned.commands[0]?.name, 'shell/SaveSearchPins')
    const again = shell.update(pinned.model, ShellMessage.PinnedSearchResult({ pin: newThread, pinned: true }))
    assert.deepStrictEqual(again.model.searchPins, [newThread])
    const out = shell.update(pinned.model, ShellMessage.PinnedSearchResult({ pin: newThread, pinned: false }))
    assert.deepStrictEqual(out.model.searchPins, [])
  })
})
