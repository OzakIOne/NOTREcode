import { assert, describe, it } from '@effect/vitest'
import type { Layout, LayoutDocument } from '@notrecode/docklayout'
import { Layouts } from '@notrecode/runtime-contracts/layout'
import { applyThreadUrl } from '../src/web/layout-url.ts'
import { PageUrl } from '../src/web/url-state.ts'

const base: Layout = {
  root: { _tag: 'Leaf', group: 'g1' },
  groups: { g1: { id: 'g1', panels: ['p1', 'p2'], active: 'p1' } },
  panels: {
    p1: { id: 'p1', kind: 'thread', params: { threadId: '' } },
    p2: { id: 'p2', kind: 'usage', params: {} },
  },
  floating: [],
  active: 'g1',
  maximized: null,
  seq: 3,
}

const documentOf = (layout: Layout): LayoutDocument => ({ version: 2, layout, states: {} })

describe('the thread in the URL', () => {
  it('opens the thread a shared link names, or focuses the tab it is already in', () => {
    const opened = applyThreadUrl(documentOf(base), { ...PageUrl.initial, thread: 't1' })
    const panel = Object.values(opened.layout.panels).find(candidate => candidate.params['threadId'] === 't1')
    assert.isDefined(panel, 'a thread named by the URL is opened')
    assert.strictEqual(opened.layout.groups['g1']?.active, panel?.id, 'and shown in the focused group')
    assert.strictEqual(opened.layout.seq, 4, 'the minted id comes from the layout sequence')

    const elsewhere: Layout = {
      ...base,
      groups: { ...base.groups, g2: { id: 'g2', panels: ['p4'], active: 'p4' } },
      panels: { ...base.panels, p4: { id: 'p4', kind: 'thread', params: { threadId: 't9' } } },
      docks: { left: { group: 'g2', collapsed: false, width: 280 }, right: { group: null, collapsed: false, width: 320 } },
    }
    const focused = applyThreadUrl(documentOf(elsewhere), { ...PageUrl.initial, thread: 't9' })
    assert.strictEqual(focused.layout.active, 'g2', 'a thread already open in a dock is focused, not duplicated')
    assert.strictEqual(Object.keys(focused.layout.panels).length, Object.keys(elsewhere.panels).length)
  })

  // Multiplayer M8: a guest cannot start a thread, so its invitation's link takes the blank New thread tab instead of
  // opening beside one it could never use.
  it('a guest page opens the linked thread in the blank New thread tab', () => {
    const opened = applyThreadUrl(documentOf(base), { ...PageUrl.initial, thread: 't1' }, { reuseBlank: true })
    assert.deepStrictEqual(opened.layout.panels['p1']?.params, { threadId: 't1' })
    assert.strictEqual(Object.keys(opened.layout.panels).length, 2, 'no tab added')
    assert.strictEqual(opened.layout.groups['g1']?.active, 'p1')
    const owner = applyThreadUrl(documentOf(base), { ...PageUrl.initial, thread: 't1' })
    assert.deepStrictEqual(owner.layout.panels['p1']?.params, { threadId: '' }, 'an owner keeps the New thread tab')
  })

  // The browser copy may be a tab ahead of the store: the link then took p4 on screen, and p3 is what the store would mint.
  it('keeps the number the linked thread is drawn under, and never one the stored layout may have used', () => {
    const url = { ...PageUrl.initial, thread: 't1' }
    const ahead: Layout = {
      ...base,
      groups: { g1: { id: 'g1', panels: ['p1', 'p2', 'p3'], active: 'p3' } },
      panels: { ...base.panels, p3: { id: 'p3', kind: 'thread', params: { threadId: 't2' } } },
      seq: 4,
    }
    const drawn = applyThreadUrl(documentOf(ahead), url)
    const landed = applyThreadUrl(documentOf(base), url, { drawn }).layout
    assert.deepStrictEqual(landed.panels['p4']?.params, { threadId: 't1' })
    assert.strictEqual(landed.groups['g1']?.active, 'p4')
    assert.strictEqual(landed.seq, 5, 'the next tab gets a number of its own')

    // Here the store is the one ahead: its p4 shows another thread, so the drawn p4 is not taken over.
    const taken: Layout = {
      ...ahead,
      groups: { g1: { id: 'g1', panels: ['p1', 'p2', 'p3', 'p4'], active: 'p4' } },
      panels: { ...ahead.panels, p4: { id: 'p4', kind: 'thread', params: { threadId: 't9' } } },
      seq: 5,
    }
    const beside = applyThreadUrl(documentOf(taken), url, { drawn }).layout
    assert.deepStrictEqual(beside.panels['p4']?.params, { threadId: 't9' }, 'the stored tab keeps its number')
    assert.deepStrictEqual(beside.panels['p5']?.params, { threadId: 't1' })
    // A number the store gave out and closed since, or gave a group (they share one counter), is spent too.
    const spent = applyThreadUrl(documentOf({ ...base, seq: 5 }), url, { drawn }).layout
    assert.isUndefined(spent.panels['p4'])
    assert.deepStrictEqual(spent.panels['p5']?.params, { threadId: 't1' })
  })

  it('leaves a thread opened twice on purpose as two tabs, each under its own number', () => {
    const url = { ...PageUrl.initial, thread: 't1', panel: 'p4' }
    const twice: Layout = {
      ...base,
      groups: { g1: { id: 'g1', panels: ['p1', 'p2', 'p3', 'p4'], active: 'p3' } },
      panels: {
        ...base.panels,
        p3: { id: 'p3', kind: 'thread', params: { threadId: 't1' } },
        p4: { id: 'p4', kind: 'thread', params: { threadId: 't1' }, copy: true },
      },
      seq: 5,
    }
    const drawn = applyThreadUrl(documentOf(twice), url)
    const landed = applyThreadUrl({ ...documentOf(twice), states: { p3: { at: 1 }, p4: { at: 2 } } }, url, { drawn })
    assert.deepStrictEqual(landed.layout.panels, twice.panels)
    assert.strictEqual(landed.layout.groups['g1']?.active, 'p4')
    assert.deepStrictEqual(landed.states, { p3: { at: 1 }, p4: { at: 2 } })
    // And a second tab opened after the drawn number was kept is a new one.
    const linked = applyThreadUrl(documentOf(base), url, { drawn: applyThreadUrl(documentOf({ ...base, seq: 4 }), url) })
    const second = Layouts.openPanel(linked.layout, { kind: 'thread', params: { threadId: 't1' }, copy: true })
    assert.deepStrictEqual(
      Object.values(second.panels).flatMap(panel => (panel.params['threadId'] === 't1' ? [panel.id] : [])),
      ['p4', 'p5'],
    )
  })

  it('focuses the panel a link names and leaves the layout alone without a thread or panel', () => {
    const focused = applyThreadUrl(documentOf(base), { ...PageUrl.initial, panel: 'p2' })
    assert.strictEqual(focused.layout.groups['g1']?.active, 'p2')
    const untouched = documentOf(base)
    assert.strictEqual(applyThreadUrl(untouched, { thread: '', panel: '', view: '' }), untouched, 'a URL that names no thread or panel changes nothing')
    assert.strictEqual(applyThreadUrl(untouched, PageUrl.initial).layout.panels['p1']?.params['threadId'], '')
  })

  it('opens a view the link names in the main area when the focus sits in a side area', () => {
    const docked: Layout = {
      ...base,
      groups: { ...base.groups, g2: { id: 'g2', panels: ['p4'], active: 'p4' } },
      panels: { ...base.panels, p4: { id: 'p4', kind: 'threads', params: {} } },
      docks: { left: { group: 'g2', collapsed: false, width: 280 }, right: { group: null, collapsed: false, width: 320 } },
      active: 'g2',
      seq: 5,
    }
    const opened = applyThreadUrl(documentOf(docked), { ...PageUrl.initial, view: 'backlog.board' })
    assert.deepStrictEqual(opened.layout.groups['g1']?.panels, ['p1', 'p2', 'p5'], 'the board joins the main group, not the sidebar')
    assert.strictEqual(opened.layout.active, 'g1')
    const thread = documentOf(base)
    assert.strictEqual(applyThreadUrl(thread, { ...PageUrl.initial, view: 'thread' }), thread, 'a thread view without a thread opens nothing')
  })

  it('lands a link from another device on the kind of panel it names, since that device minted the panel id', () => {
    const foreign = applyThreadUrl(documentOf(base), { ...PageUrl.initial, panel: 'p9-elsewhere', view: 'usage' })
    assert.strictEqual(foreign.layout.groups['g1']?.active, 'p2', 'the panel of the kind the link names is focused')
    const opened = applyThreadUrl(documentOf(base), { ...PageUrl.initial, panel: 'p9-elsewhere', view: 'traces' })
    const traces = Object.values(opened.layout.panels).find(panel => panel.kind === 'traces')
    assert.isDefined(traces, 'a kind this layout has no tab of is opened, not dropped')
    assert.strictEqual(opened.layout.groups['g1']?.active, traces?.id, 'and shown in the main area')
    assert.strictEqual(traces?.id, 'p3', 'its id comes from the layout sequence, not the sender')
    const namedHere = applyThreadUrl(documentOf(base), { ...PageUrl.initial, panel: 'p1', view: 'usage' })
    assert.strictEqual(namedHere.layout.groups['g1']?.active, 'p1', 'the panel id wins over the kind when this device has it')
  })

  // Closing the last tab leaves no main group: a link opened then drew an empty page instead of what it names.
  it('opens what a link names when every tab of the main area was closed', () => {
    const empty: Layout = { ...base, root: null, groups: {}, panels: {}, active: null }
    const sidebar: Layout = {
      ...empty,
      groups: { g2: { id: 'g2', panels: ['p4'], active: 'p4' } },
      panels: { p4: { id: 'p4', kind: 'threads', params: {} } },
      docks: { left: { group: 'g2', collapsed: false, width: 280 }, right: { group: null, collapsed: false, width: 320 } },
      active: 'g2',
      seq: 5,
    }
    for (const layout of [empty, sidebar])
      for (const link of [
        { url: { thread: 't1', panel: '', view: '' }, kind: 'thread' },
        { url: { thread: '', panel: '', view: 'usage' }, kind: 'usage' },
      ]) {
        const opened = applyThreadUrl(documentOf(layout), link.url).layout
        const main = Layouts.mainGroups(opened)
        assert.strictEqual(main.length, 1, 'the main area has a group again')
        assert.strictEqual(opened.active, main[0], 'and the focus')
        const shown = opened.groups[main[0] ?? '']
        assert.strictEqual(opened.panels[shown?.active ?? '']?.kind, link.kind)
        assert.strictEqual(shown?.panels.length, 1, 'the sidebar keeps its own tabs')
        assert.deepStrictEqual(opened.groups['g2'], layout.groups['g2'])
      }
  })
})
