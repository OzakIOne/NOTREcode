import { assert, describe, it } from '@effect/vitest'
import { Lookers } from '../src/ui/lookers.ts'

const ana = { person: 'a1b2c3d4e5f60718', participant: 'ana', name: 'Ana', session: 'ana-laptop', at: null, mine: false }
const ben = {
  person: '0f1e2d3c4b5a6978',
  participant: 'ben',
  name: null,
  session: 'ben-phone-1',
  at: { point: { x: 40, y: -12 }, selection: ['box-1', 'arrow-2'], view: { x: 0, y: 0, width: 800, height: 600 } },
  mine: false,
}

/** A view of Ana that points somewhere on the board. */
const at = (session: string, x: number, y: number) => ({ ...ana, session, at: { point: { x, y } } })

/**
 * WCAG 2 contrast of two colours, as `packages/design/src/theme.ts` measures its own: the ratio of their relative
 * luminances, from a `#rrggbb` hex.
 */
const contrast = (one: string, other: string) => {
  const luminance = (hex: string) => {
    const channel = (index: number) => {
      const value = Number.parseInt(hex.slice(1 + index, 3 + index), 16) / 255
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4)
  }
  const [high, low] = [luminance(one), luminance(other)].sort((left, right) => right - left)
  return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05)
}

describe('the others on a board', () => {
  it('each person is a face in the editor’s list, with what they selected; somebody without a name still gets one', () => {
    const drawn = Lookers.collaboratorsOf([ana, ben])
    assert.deepStrictEqual([...drawn.keys()], [ana.person, ben.person])
    assert.strictEqual(drawn.get(ana.person)?.username, 'Ana')
    assert.deepStrictEqual(drawn.get(ben.person)?.selectedElementIds, { 'box-1': true, 'arrow-2': true })
    assert.strictEqual(drawn.get(ben.person)?.username, Lookers.nameless)
    // No pointer: the pale pill the editor draws by a cursor is what this change takes away.
    assert.deepStrictEqual(Object.keys(drawn.get(ben.person) ?? {}).sort(), ['color', 'id', 'selectedElementIds', 'socketId', 'username'])
  })

  it('draws a cursor where each person’s newest pointing view points, once for two views, and never one of this page’s own', () => {
    assert.deepStrictEqual(Lookers.cursorsOf([ana]), [], 'nowhere to draw somebody who told no point')
    const both = Lookers.cursorsOf([at('ana-laptop', 10, 10), ben, at('ana-phone-1', 20, 30)])
    assert.deepStrictEqual(
      both.map(cursor => [cursor.session, cursor.point]),
      [
        ['ana-phone-1', { x: 20, y: 30 }],
        ['ben-phone-1', { x: 40, y: -12 }],
      ],
      'two people, two cursors, each at the newest view that points',
    )
    assert.strictEqual(both[0]?.username, 'Ana')
    assert.strictEqual(Lookers.cursorsOf([{ ...at('ana-phone-1', 5, 6), mine: true }, ben]).length, 1, 'a phone never draws its own desktop cursor')
  })

  it('keeps the newest view that points when a newer one does not, and draws nobody while none does', () => {
    const silent = { ...ana, session: 'ana-tablet-1', at: null }
    assert.strictEqual(Lookers.cursorsOf([at('ana-laptop', 10, 10), silent])[0]?.session, 'ana-laptop')
    assert.deepStrictEqual(Lookers.cursorsOf([silent]), [])
  })
})

describe('a person’s colour on a board', () => {
  it('is one colour per person, on every view of every screen', () => {
    const laptop = Lookers.toneOf(ana.person)
    assert.deepStrictEqual(Lookers.collaboratorsOf([ana]).get(ana.person)?.color, { background: laptop.fill, stroke: laptop.ink })
    assert.deepStrictEqual(Lookers.cursorsOf([{ ...ana, session: 'ana-phone-1', at: { point: { x: 1, y: 2 } } }])[0]?.tone, laptop)
    assert.deepStrictEqual(Lookers.cursorsOf([{ ...ana, session: 'ana-tablet-2', at: { point: { x: 3, y: 4 } } }])[0]?.tone, laptop)
  })

  it('is another colour for another person', () => {
    assert.notStrictEqual(Lookers.toneOf(ana.person).fill, Lookers.toneOf(ben.person).fill)
  })

  it('reads on white, and its name on it: 3:1 for the cursor and the pill, 4.5:1 for the words', () => {
    for (const tone of Lookers.tones) {
      assert.isAtLeast(contrast(tone.fill, '#ffffff'), 4.5, `${tone.fill} on white`)
      assert.isAtLeast(contrast(tone.ink, tone.fill), 4.5, `${tone.ink} on ${tone.fill}`)
      // A board in a dark theme is near black, and the same fill still reads there.
      assert.isAtLeast(contrast(tone.fill, '#121212'), 3, `${tone.fill} on a dark board`)
    }
  })
})

describe('where a point of the board is on this screen', () => {
  it('follows the canvas’s own transform: its scroll and its zoom, measured from its corner', () => {
    assert.deepStrictEqual(Lookers.onScreen({ scrollX: -100, scrollY: 50, zoom: { value: 2 } }, { x: 300, y: 20 }), { x: 400, y: 140 })
    // Nothing told, or a zoom of none: the point's own place.
    assert.deepStrictEqual(Lookers.onScreen({}, { x: 12, y: -3 }), { x: 12, y: -3 })
    assert.deepStrictEqual(Lookers.onScreen({ zoom: { value: 0 } }, { x: 12, y: -3 }), { x: 12, y: -3 })
  })
})

describe('where this person is', () => {
  const state = { scrollX: -100, scrollY: 50, zoom: { value: 2 }, width: 1280, height: 720, selectedElementIds: { 'box-1': true, gone: false } }

  it('is told in board coordinates: the part shown, the pointer and what is selected', () => {
    assert.deepStrictEqual(Lookers.placeOf(state, { x: 300, y: 20 }), {
      point: { x: 300, y: 20 },
      view: { x: 100, y: -50, width: 640, height: 360 },
      selection: ['box-1'],
    })
  })

  it('leaves out what the editor does not know yet, and keeps coordinates in bounds', () => {
    assert.deepStrictEqual(Lookers.placeOf({}, undefined), {})
    assert.deepStrictEqual(Lookers.placeOf({ width: 10, height: 10, scrollX: -5e12 }, { x: 9e12, y: 0 }), {
      point: { x: 1e9, y: 0 },
      view: { x: 1e9, y: 0, width: 10, height: 10 },
    })
  })
})

describe('following a view', () => {
  it('shows the part it sees, waits while it told none, and ends once it left or hid', () => {
    assert.deepStrictEqual(Lookers.followedView([ana, ben], 'ben-phone-1'), { _tag: 'View', view: ben.at.view })
    assert.deepStrictEqual(Lookers.followedView([ana, ben], 'ana-laptop'), { _tag: 'Wait' })
    assert.deepStrictEqual(Lookers.followedView([ana], 'ben-phone-1'), { _tag: 'Gone' })
  })

  it('following somebody onto the board follows their view that says where it is, else their newest, and nobody once they left', () => {
    const anaPhone = { ...ana, session: 'ana-phone-1', at: { view: { x: 10, y: 20, width: 390, height: 700 } } }
    assert.strictEqual(Lookers.viewOf([ana, anaPhone, ben], 'ana')?.session, 'ana-phone-1', 'the view that tells where it is')
    assert.strictEqual(Lookers.viewOf([ben, ana], 'ana')?.session, 'ana-laptop', 'with none telling, their newest')
    assert.isUndefined(Lookers.viewOf([ben], 'ana'), 'not on this board')
  })
})
