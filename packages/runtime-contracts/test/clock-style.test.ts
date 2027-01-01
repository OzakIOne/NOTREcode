import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { ClockStyle, TextKit } from '../src/text.ts'

/** Nine in the morning and twenty to ten at night, in the host's zone: the two hours a leading zero changes (`9` and `21`). */
const nineOhFive = new Date(2026, 11, 4, 9, 5).getTime()
const nineteenForty = new Date(2026, 11, 4, 21, 40).getTime()

describe('the clock style (web.clockStyle)', () => {
  it.each([
    // `none` is today's form: the hour without its leading zero, in whatever 12- or 24-hour form the locale writes.
    ['none' as const, /(^|\s)9:05(\s|$)/u, /(^|\s)09:05/u],
    ['leading-zero' as const, /(^|\s)09:05(\s|$)/u, /(^|\s)9:05/u],
  ])('writes the morning hour in the %s style', (style, wanted, unwanted) => {
    TextKit.setClockStyle(style)
    try {
      const time = TextKit.time({ at: nineOhFive })
      assert.match(time, wanted, `${style}: ${time}`)
      // Leading-zero only ever appears in the leading-zero style; `none` must not write `09:05`.
      assert.notMatch(time, unwanted, `${style}: ${time}`)
      // Every formatter reads the one style: the message time and the list's clock agree with the time alone.
      assert.strictEqual(TextKit.clock({ at: nineOhFive, now: nineOhFive }), time)
      assert.strictEqual(TextKit.moment({ at: nineOhFive, now: nineOhFive }), `today ${time}`)
    } finally {
      TextKit.setClockStyle('none')
    }
  })

  it('keeps an evening hour the same in both styles: 21:40, or 9:40 PM in a 12-hour locale', () => {
    for (const style of ClockStyle.literals) {
      TextKit.setClockStyle(style)
      try {
        assert.match(TextKit.time({ at: nineteenForty }), /(21|9):40/u, style)
      } finally {
        TextKit.setClockStyle('none')
      }
    }
  })

  it('reads the setting value: leading-zero is the one value that changes the form, anything else is none', () => {
    assert.strictEqual(TextKit.clockStyleOf('leading-zero'), 'leading-zero')
    assert.strictEqual(TextKit.clockStyleOf('none'), 'none')
    assert.strictEqual(TextKit.clockStyleOf(undefined), 'none')
    assert.strictEqual(TextKit.clockStyleOf('bogus'), 'none')
    assert.strictEqual(Schema.is(ClockStyle)('leading-zero'), true)
    assert.strictEqual(Schema.is(ClockStyle)('09'), false)
  })
})
