import { assert, describe, it } from '@effect/vitest'
import type { Item } from '../src/contracts.ts'
import { ThreadItems } from '../src/ui/thread-item-chip.ts'

/**
 * Owner 2026-12-12: the thread header names what the thread works on, the backlog item and the tracker issue it mirrors,
 * as Linear's and GitHub's headers show `ENG-42` and `#412`.
 */
const person = { kind: 'human', id: 'owner' } as const
const item = (fields: { id: string; title: string } & Partial<Item>): Item => ({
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
  createdBy: person,
  createdAt: 1,
  updatedAt: 1,
  ...fields,
})

describe('the backlog item a thread header names', () => {
  it('names the item the thread is an attempt at first, with the tracker issue it mirrors', () => {
    const items = [
      item({ id: 'mention', title: 'Discussed here', links: [{ type: 'thread', target: 't1', relation: 'discussed-in', at: 9 }] }),
      item({
        id: 'attempt',
        title: 'Fix login',
        links: [{ type: 'thread', target: 't1', relation: 'attempt', at: 2 }],
        external: { source: 'linear', key: 'ENG-42', url: 'https://linear.app/x/issue/ENG-42', state: 'open', version: '1', syncedAt: 1 },
      }),
      item({ id: 'other', title: 'Elsewhere', links: [{ type: 'thread', target: 't2', relation: 'attempt', at: 5 }] }),
    ]
    assert.deepStrictEqual(ThreadItems.of(items, 't1'), [
      { id: 'attempt', title: 'Fix login', external: { key: 'ENG-42', url: 'https://linear.app/x/issue/ENG-42', source: 'linear' } },
      { id: 'mention', title: 'Discussed here', external: null },
    ])
  })

  it('is nothing for a thread no item links to', () => {
    assert.deepStrictEqual(ThreadItems.of([item({ id: 'a', title: 'A' })], 't1'), [])
  })
})
