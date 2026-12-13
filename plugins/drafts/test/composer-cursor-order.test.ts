import { assert, describe, it } from '@effect/vitest'
import { foldCursors, type CursorState } from '../src/ui/composer-cursors.ts'

/**
 * The expiry rule of the shared cursor fold (VISION §6.21, plan invite-collab C7): a caret nobody has moved for 30 s is
 * gone, whether it came in a live `drafts.watch` event or the fold is only redrawing what it stored. A stream replayed
 * out of order, or a tab whose blur arrives late, must not bring back a caret the fold already dropped, and must not
 * erase the newer caret of the session it names.
 */

const stale = 30_000

const cursor = (at: number, options: { readonly participant?: string; readonly session: string; readonly anchor: string | null }) => ({
  _tag: 'Cursor' as const,
  participant: { id: options.participant ?? 'bob', kind: 'human' },
  session: options.session,
  anchor: options.anchor,
  head: options.anchor,
  at,
})

const sessions = (state: CursorState) => state.map(entry => entry.session)

describe('the shared cursor fold applies the expiry to the events it hears', () => {
  it('never draws an event that is already 30 s old', () => {
    const late = cursor(1_000, { session: 'tab-1', anchor: 'YQ==' })
    assert.deepStrictEqual(foldCursors([], late, 1_000 + stale), [], 'an event heard 30 s after it moved is not a caret')
    assert.deepStrictEqual(sessions(foldCursors([], late, 1_000 + stale + 60_000)), [], 'nor one from a stale replay')
    assert.strictEqual(foldCursors([], late, 1_000 + stale - 1).length, 1, 'and it is a caret until then')
  })

  it('does not let an older blur erase the newer cursor of that session', () => {
    const live = foldCursors([], cursor(1_000, { session: 'tab-1', anchor: 'YQ==' }), 1_000)
    const blurred = foldCursors(live, cursor(500, { session: 'tab-1', anchor: null }), 1_500)
    assert.deepStrictEqual(
      blurred.map(entry => entry.anchor),
      ['YQ=='],
      'a blur announced before the caret it names is out of order, so the caret stays',
    )
    // The same guard for the state, not just the DOM: a later redraw still shows the caret.
    assert.deepStrictEqual(sessions(foldCursors(blurred, undefined, 1_600)), ['tab-1'])
  })

  it('keeps another tab’s caret, and its own newer one, when an event arrives out of order', () => {
    const twoTabs = foldCursors(foldCursors([], cursor(900, { session: 'tab-1', anchor: 'YQ==' }), 900), cursor(950, { session: 'tab-2', anchor: 'Yw==' }), 950)
    const reordered = foldCursors(twoTabs, cursor(800, { session: 'tab-2', anchor: 'Yg==' }), 1_000)
    assert.deepStrictEqual(sessions(reordered), ['tab-1', 'tab-2'], 'each tab keeps its own caret')
    assert.deepStrictEqual(
      reordered.map(entry => entry.anchor),
      ['YQ==', 'Yw=='],
      'the older announcement for tab-2 does not move it backwards',
    )
  })

  it('keeps applying events that share the stored timestamp, in arrival order', () => {
    const first = foldCursors([], cursor(1_000, { session: 'tab-1', anchor: 'YQ==' }), 1_000)
    const sameInstant = foldCursors(first, cursor(1_000, { session: 'tab-1', anchor: null }), 1_000)
    assert.deepStrictEqual(sameInstant, [], 'a blur in the same millisecond still blurs')
    const bothTabs = foldCursors(first, cursor(1_000, { session: 'tab-2', anchor: 'Yg==' }), 1_000)
    assert.deepStrictEqual(sessions(bothTabs), ['tab-1', 'tab-2'], 'same-timestamp events keep the order they arrived in')
  })

  it('tolerates a timestamp ahead of this page’s clock', () => {
    const ahead = foldCursors([], cursor(1_200, { session: 'tab-1', anchor: 'YQ==' }), 1_000)
    assert.deepStrictEqual(sessions(ahead), ['tab-1'], 'clock skew is not age: a caret from the future is still live')
  })
})
