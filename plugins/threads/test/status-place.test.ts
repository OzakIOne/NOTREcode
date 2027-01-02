import { assert, describe, it } from '@effect/vitest'
import { StatusPlace } from '../src/ui/status-place.ts'

/** Where the open Status box ends over the composer (`status-place.ts`): on the thread's line while that is in sight. */
describe('the open Status box and the thread’s line', () => {
  const conversation = { top: 80, bottom: 780 }
  const column = { top: 600, bottom: 780 }
  /** The message box: the column's edge row, where the buttons float, stands above it. */
  const composer = { top: 632, bottom: 780 }

  it('sits on the line’s top edge, at rest and when a list under the line pushes it up', () => {
    assert.strictEqual(StatusPlace.over({ line: { top: 566, bottom: 598 }, composer, column, conversation }), 34)
    assert.strictEqual(StatusPlace.over({ line: { top: 480, bottom: 512 }, composer, column, conversation }), 120)
    // At the newest message the line stands in the composer's edge row, over the messages, and is still in sight.
    assert.strictEqual(StatusPlace.over({ line: { top: 590, bottom: 622 }, composer, column, conversation }), 10)
  })

  it('leaves the line that is scrolled under the composer or over the header', () => {
    assert.isNull(StatusPlace.over({ line: { top: 610, bottom: 642 }, composer, column, conversation }))
    assert.isNull(StatusPlace.over({ line: { top: 60, bottom: 92 }, composer, column, conversation }))
  })

  it('ends on the message box when the line has nothing to say, drawn empty, hidden or not drawn', () => {
    // The lane takes no room at all then (`timeline-component.ts`), and a silent line is not drawn: the box rides past the
    // column's edge row and lands on the message box, so the strip the row's buttons float over keeps no message of its own.
    assert.strictEqual(StatusPlace.over({ line: { top: 600, bottom: 600 }, composer, column, conversation }), -32)
    assert.strictEqual(StatusPlace.over({ line: { top: 632, bottom: 632 }, composer, column, conversation }), -32)
    assert.strictEqual(StatusPlace.over({ line: null, composer, column, conversation }), -32)
  })

  it('stops at half the conversation, so its rows keep room', () => {
    assert.strictEqual(StatusPlace.over({ line: { top: 120, bottom: 152 }, composer, column, conversation }), 350)
  })

  it('grows no taller than the room under the header, however far a card on the composer pushes it up', () => {
    assert.strictEqual(StatusPlace.room({ over: 38, column, conversation }), 478)
    // A phone with an approval card up: the column starts high, and 40 % of the window would run off its top.
    assert.strictEqual(StatusPlace.room({ over: null, column: { top: 364, bottom: 780 }, conversation: { top: 53, bottom: 780 } }), 307)
    assert.strictEqual(StatusPlace.room({ over: 38, column: { top: 120, bottom: 780 }, conversation }), 88, 'it still shows and scrolls')
  })
})
