import { assert, describe, it } from '@effect/vitest'
import type { Looking } from '@notrecode/web-plugin/shared-panel'
import { followedPlace } from '../src/ui/page-port.ts'

/** Somebody who looks at the page: their views are named by their participant, and each view says where it is (`at`). */
const looking = (participant: string, session: string, at: Looking['at']): Looking => ({
  person: `person-${participant}`,
  participant,
  name: null,
  session,
  at,
  mine: false,
})

describe('where the followed person is inside a page', () => {
  it('is the newest of their views that tells a place, as the item and how far down it', () => {
    const people = [
      looking('lee', 'session-old', { item: 'pricing', offset: 0.1 }),
      looking('lee', 'session-new', { item: 'pricing', offset: 0.4 }),
      looking('lee', 'session-blank', { point: { x: 1, y: 2 } }),
      looking('bea', 'session-bea', { item: 'contact', offset: 0.9 }),
    ]
    assert.deepStrictEqual(followedPlace(people, 'lee'), { type: 'notre.state-place', item: 'pricing', offset: 0.4 })
  })

  it('is only an offset of the whole page when no item was told', () => {
    assert.deepStrictEqual(followedPlace([looking('lee', 'session-a', { offset: 0.25 })], 'lee'), { type: 'notre.state-place', offset: 0.25 })
  })

  it('is nothing while nobody followed is in the page or nobody told a place', () => {
    assert.isNull(followedPlace([], 'lee'))
    assert.isNull(followedPlace([looking('lee', 'session-a', null)], 'lee'), 'a view that has not told where it is')
    assert.isNull(followedPlace([looking('bea', 'session-b', { item: 'pricing', offset: 0.5 })], 'lee'), 'somebody else')
  })
})
