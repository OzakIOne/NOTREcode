import { assert, describe, it } from '@effect/vitest'
import { Option, Schema } from 'effect'
import { PageActed, PagePlace } from '../src/sandboxed-page.ts'

describe('the messages a page sends about its reader (notre.place, notre.page-acted)', () => {
  it('decodes a place with an item and how far down it, and one with only an offset of the whole page', () => {
    const heard = Schema.decodeUnknownOption(PagePlace)
    assert.deepStrictEqual(heard({ type: 'notre.place', item: 'pricing', offset: 0.4 }), Option.some({ type: 'notre.place', item: 'pricing', offset: 0.4 }))
    assert.deepStrictEqual(heard({ type: 'notre.place', offset: 0 }), Option.some({ type: 'notre.place', offset: 0 }))
    assert.deepStrictEqual(heard({ type: 'notre.place', offset: 1 }), Option.some({ type: 'notre.place', offset: 1 }))
  })

  it('refuses a place whose offset is outside 0 to 1, whose item is empty or too long, or that has no offset', () => {
    const heard = Schema.decodeUnknownOption(PagePlace)
    for (const wrong of [
      { type: 'notre.place', offset: 1.5 },
      { type: 'notre.place', offset: -0.1 },
      { type: 'notre.place', offset: Number.NaN },
      { type: 'notre.place', offset: 'half' },
      { type: 'notre.place', item: '', offset: 0.2 },
      { type: 'notre.place', item: 'x'.repeat(201), offset: 0.2 },
      { type: 'notre.place', item: 'pricing' },
      { type: 'notre.state-values', offset: 0.2 },
    ]) {
      assert.isTrue(Option.isNone(heard(wrong)), `refused: ${JSON.stringify(wrong)}`)
    }
  })

  it('decodes an act inside the page, and nothing else as one', () => {
    const heard = Schema.decodeUnknownOption(PageActed)
    assert.isTrue(Option.isSome(heard({ type: 'notre.page-acted' })))
    assert.isTrue(Option.isNone(heard({ type: 'notre.page-scroll', path: '', x: 0, y: 0 })))
  })
})
