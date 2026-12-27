import { assert, describe, it } from '@effect/vitest'
import { BoardRules } from '../src/board.ts'
import type { Item, Link, LinkRelation, LinkType } from '../src/contracts.ts'
import { defaultColumns } from '../src/settings.ts'

const now = 1_700_000_000_000
const alice = { id: 'agent:alice', kind: 'agent' }

const item = (id: string, patch: Partial<Item> = {}): Item => ({
  id,
  title: id,
  body: '',
  status: 'todo',
  priority: 'none',
  tags: [],
  assignee: null,
  parent: null,
  project: null,
  attention: 'none',
  attentionNote: null,
  links: [],
  claim: null,
  external: null,
  budgetMicros: null,
  estimate: null,
  dueOn: null,
  rank: 0,
  revision: 0,
  createdBy: alice,
  createdAt: now,
  updatedAt: now,
  ...patch,
})

const link = (relation: LinkRelation, target: string, type: LinkType = 'item'): Link => ({ type, target, relation, at: now })

const board = BoardRules.make(defaultColumns)
const reasonsOf = (items: ReadonlyArray<Item>, id: string) => {
  const at = board.index(items)
  return board.readiness(
    items.find(each => each.id === id)!,
    at,
    now,
  )
}

describe('readiness', () => {
  it('a blocks link held on another item keeps this one from being ready until that item is done', () => {
    const blocked = item('aaaa')
    const blocker = item('bbbb', { links: [link('blocks', 'aaaa')] })
    assert.deepStrictEqual(reasonsOf([blocked, blocker], 'aaaa'), [{ _tag: 'BlockedBy', item: 'bbbb', status: 'todo' }])
    assert.deepStrictEqual(reasonsOf([blocked, { ...blocker, status: 'done' }], 'aaaa'), [])
  })

  it('a depends-on link blocks the same way, and a dangling target does not block', () => {
    const dependent = item('aaaa', { links: [link('depends-on', 'bbbb')] })
    assert.deepStrictEqual(reasonsOf([dependent, item('bbbb')], 'aaaa'), [{ _tag: 'BlockedBy', item: 'bbbb', status: 'todo' }])
    assert.deepStrictEqual(reasonsOf([dependent], 'aaaa'), [], 'a blocker that no longer exists is not a blocker')
    assert.deepStrictEqual(
      reasonsOf([item('aaaa', { links: [link('depends-on', 'bbbb'), link('depends-on', 'cccc')] }), item('cccc'), item('bbbb')], 'aaaa'),
      [
        { _tag: 'BlockedBy', item: 'bbbb', status: 'todo' },
        { _tag: 'BlockedBy', item: 'cccc', status: 'todo' },
      ],
      'blockers are reported in id order',
    )
  })

  it('a parent with an open child is not ready until every child is closed', () => {
    const parent = item('pppp')
    const child = item('cccc', { parent: 'pppp' })
    assert.deepStrictEqual(reasonsOf([parent, child], 'pppp'), [{ _tag: 'OpenChildren', items: ['cccc'] }])
    assert.deepStrictEqual(reasonsOf([parent, { ...child, status: 'dropped' }], 'pppp'), [])
  })

  it('reports a claim, work in progress and finished items', () => {
    const claimed = item('aaaa', { claim: { holder: alice, at: now, until: now + 1_000 } })
    assert.deepStrictEqual(reasonsOf([claimed], 'aaaa'), [{ _tag: 'Claimed', holder: alice, until: now + 1_000 }])
    assert.deepStrictEqual(reasonsOf([item('aaaa', { claim: { holder: alice, at: now, until: now - 1 } })], 'aaaa'), [], 'an expired claim holds nothing')
    assert.deepStrictEqual(reasonsOf([item('aaaa', { status: 'doing' })], 'aaaa'), [{ _tag: 'InProgress', status: 'doing' }])
    assert.deepStrictEqual(reasonsOf([item('aaaa', { status: 'review' })], 'aaaa'), [{ _tag: 'InProgress', status: 'review' }])
    assert.deepStrictEqual(reasonsOf([item('aaaa', { status: 'done' })], 'aaaa'), [{ _tag: 'Closed', status: 'done' }])
    assert.deepStrictEqual(reasonsOf([item('aaaa', { status: 'dropped' })], 'aaaa'), [{ _tag: 'Closed', status: 'dropped' }])
  })
})

describe('dependency cycles', () => {
  it('returns the loop when two items wait on each other', () => {
    const items = [item('aaaa', { links: [link('depends-on', 'bbbb')] }), item('bbbb', { links: [link('depends-on', 'aaaa')] })]
    assert.deepStrictEqual(BoardRules.cycle(items), ['aaaa', 'bbbb', 'aaaa'], 'the path starts and ends on the same id')
  })

  it('sees a blocks link and a depends-on link between the same pair as a cycle', () => {
    const items = [item('aaaa', { links: [link('blocks', 'bbbb'), link('depends-on', 'bbbb')] }), item('bbbb')]
    assert.isDefined(BoardRules.cycle(items))
  })

  it('sees a child depending on its parent as a cycle', () => {
    const items = [item('cccc', { parent: 'pppp', links: [link('depends-on', 'pppp')] }), item('pppp')]
    const cycle = BoardRules.cycle(items)
    assert.isDefined(cycle)
    assert.includeMembers([...(cycle ?? [])], ['cccc', 'pppp'])
  })

  it('returns undefined for a chain', () => {
    const items = [item('aaaa', { links: [link('depends-on', 'bbbb')] }), item('bbbb', { links: [link('depends-on', 'cccc')] }), item('cccc')]
    assert.isUndefined(BoardRules.cycle(items))
  })

  it('ignores links that are not item links', () => {
    const items = [item('aaaa', { links: [link('depends-on', 'bbbb', 'thread')] }), item('bbbb', { links: [link('depends-on', 'aaaa', 'thread')] })]
    assert.isUndefined(BoardRules.cycle(items))
  })
})

describe('one link per target', () => {
  const thread = (relation: LinkRelation, at = now) => ({ type: 'thread' as const, target: 't1', relation, at })
  const other = (relation: LinkRelation, at = now) => ({ type: 'item' as const, target: 'b', relation, at })

  it('a stated relation replaces a noticed one', () => {
    const attempt = BoardRules.withLink(item('a', { links: [thread('discussed-in')] }), thread('attempt', now + 1))
    assert.deepStrictEqual(attempt.links, [thread('attempt', now + 1)])
    const waits = BoardRules.withLink(item('a', { links: [other('related')] }), other('depends-on', now + 1))
    assert.deepStrictEqual(waits.links, [other('depends-on', now + 1)])
  })

  it('a noticed relation never replaces a link that is there, nor does a stated one another stated one', () => {
    const attempt = item('a', { links: [thread('attempt')] })
    assert.strictEqual(BoardRules.withLink(attempt, thread('discussed-in', now + 1)), attempt)
    const waits = item('a', { links: [other('depends-on')] })
    assert.strictEqual(BoardRules.withLink(waits, other('related', now + 1)), waits)
    assert.strictEqual(BoardRules.withLink(waits, other('blocks', now + 1)), waits)
  })
})
