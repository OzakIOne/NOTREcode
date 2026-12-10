import { assert, describe, it } from '@effect/vitest'
import { TextKit } from '../src/text.ts'

const now = Date.UTC(2026, 11, 4, 12, 0, 0)
const minute = 60_000
const day = 24 * 60 * minute

describe('TextKit', () => {
  it('ages a stamp: short in rows, with ago in details, a date after 7 days, unknown when missing', () => {
    const cases: ReadonlyArray<readonly [number | null | undefined, string, string]> = [
      [null, 'unknown', 'unknown'],
      [undefined, 'unknown', 'unknown'],
      [Number.NaN, 'unknown', 'unknown'],
      [now + 5 * minute, 'now', 'just now'],
      [now - 59_000, 'now', 'just now'],
      [now - 5 * minute, '5m', '5m ago'],
      [now - 3 * 60 * minute, '3h', '3h ago'],
      [now - 6 * day, '6d', '6d ago'],
      [now - 7 * day, 'Nov 27', 'Nov 27'],
      [Date.UTC(2025, 10, 22), 'Nov 22, 2025', 'Nov 22, 2025'],
    ]
    for (const [at, row, detail] of cases) {
      assert.strictEqual(TextKit.age({ now, at, style: 'row' }), row, `row ${String(at)}`)
      assert.strictEqual(TextKit.age({ now, at, style: 'detail' }), detail, `detail ${String(at)}`)
    }
  })

  it('writes the absolute moment a tooltip shows', () => {
    assert.strictEqual(TextKit.timestamp({ at: Date.UTC(2026, 10, 22, 14, 5, 9) }), '2026-11-22 14:05 UTC')
    assert.strictEqual(TextKit.timestamp({ at: null }), 'unknown')
  })

  it('names a "new since" moment with its day: today, the weekday within six days, the bare date past them', () => {
    const now = new Date(2026, 11, 9, 14, 0).getTime()
    const time = (at: number) => new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(at)
    const today = new Date(2026, 11, 9, 12, 44).getTime()
    const monday = new Date(2026, 11, 7, 12, 44).getTime()
    const older = new Date(2026, 11, 1, 12, 44).getTime()
    assert.strictEqual(TextKit.moment({ at: today, now }), `today ${time(today)}`)
    assert.strictEqual(TextKit.moment({ at: monday, now }), `${new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(monday)} ${time(monday)}`)
    assert.strictEqual(TextKit.moment({ at: older, now }), TextKit.date({ at: older, now }))
  })

  it('counts a noun', () => {
    assert.strictEqual(TextKit.plural({ count: 1, one: 'file' }), '1 file')
    assert.strictEqual(TextKit.plural({ count: 0, one: 'file' }), '0 files')
    assert.strictEqual(TextKit.plural({ count: 2, one: 'process', many: 'processes' }), '2 processes')
  })

  it('writes a duration in one form', () => {
    const cases: ReadonlyArray<readonly [number, string]> = [
      [-5, '0ms'],
      [0.4, '0.4ms'],
      [3.24, '3.2ms'],
      [12.7, '12ms'],
      [850, '850ms'],
      [4_200, '4.2s'],
      [12_400, '12s'],
      [185_000, '3m 05s'],
      [7_800_000, '2h 10m'],
    ]
    for (const [millis, text] of cases) assert.strictEqual(TextKit.duration({ millis }), text, String(millis))
  })

  it('writes a live timer in whole seconds, so two views on the same tick agree', () => {
    assert.strictEqual(TextKit.elapsed({ since: 1_000, now: 1_400 }), '0s')
    assert.strictEqual(TextKit.elapsed({ since: 1_000, now: 6_999 }), '5s')
    assert.strictEqual(TextKit.elapsed({ since: 1_000, now: 66_000 }), '1m 05s')
    assert.strictEqual(TextKit.elapsed({ since: 9_000, now: 1_000 }), '0s')
  })

  it('clips to at most max characters, ending in an ellipsis', () => {
    assert.strictEqual(TextKit.clip({ text: 'hello', max: 5 }), 'hello')
    assert.strictEqual(TextKit.clip({ text: 'hello world', max: 6 }), 'hello…')
    assert.strictEqual(TextKit.clip({ text: 'hello', max: 1 }), '…')
    assert.strictEqual(TextKit.clip({ text: 'hello', max: 0 }), '')
  })

  it("reads a row's clock and its full date in the reader's locale, without building a locale formatter per row", () => {
    const at = new Date(2026, 1, 4, 21, 40).getTime()
    const time = new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    const expected = {
      today: time,
      yesterday: `Yesterday ${time}`,
      thisYear: `${new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`,
      before: `${new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}, ${time}`,
      full: new Date(at).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'medium' }),
    }
    // `Date#toLocale*String` with options builds an ICU formatter on every call: a timeline drawing 80 stamps paid for 80
    // (`bench/web-frame`). Counting the calls, forwarded unchanged, proves the clock reuses its formatters.
    const methods = ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'] as const
    const originals = methods.map(method => Date.prototype[method])
    let calls = 0
    methods.forEach((method, index) => {
      const original = originals[index]
      Date.prototype[method] = function (this: Date, ...args: Parameters<Date['toLocaleString']>) {
        calls++
        return original?.apply(this, args) ?? ''
      }
    })
    try {
      assert.strictEqual(TextKit.clock({ at, now: at + 5 * minute }), expected.today)
      assert.strictEqual(TextKit.clock({ at, now: at + day }), expected.yesterday)
      assert.strictEqual(TextKit.clock({ at, now: at + 30 * day }), expected.thisYear)
      assert.strictEqual(TextKit.clock({ at, now: at + 400 * day }), expected.before)
      assert.strictEqual(TextKit.fullDate({ at }), expected.full)
    } finally {
      methods.forEach((method, index) => {
        const original = originals[index]
        if (original !== undefined) Date.prototype[method] = original
      })
    }
    assert.strictEqual(calls, 0)
  })
})
