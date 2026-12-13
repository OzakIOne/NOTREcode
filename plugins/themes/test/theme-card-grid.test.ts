// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { ThemeCardView } from '../src/ui/theme-card-view.ts'

/**
 * Owner r70 council: at the default Settings width the theme picker drew 7 cards and a lone 8th under them. For each
 * number of cards a row can fit, the grid takes the column count that spreads the cards evenly over the same rows.
 */
describe('theme card grid', () => {
  it('never leaves a lone card on the last row while two or more cards fit a row', () => {
    const eight = ThemeCardView.columns(8)
    assert.strictEqual(eight['--theme-cols-7'], '4', '7 fit: two rows of 4, not 7 and 1')
    assert.strictEqual(eight['--theme-cols-8'], '8')
    assert.strictEqual(eight['--theme-cols-12'], '8', 'a row never holds more columns than cards')
    assert.strictEqual(eight['--theme-cols-3'], '3', '3 fit: 3, 3 and 2')
    assert.strictEqual(ThemeCardView.columns(9)['--theme-cols-8'], '5', '8 fit: 5 and 4, not 8 and 1')
    for (const count of [2, 5, 7, 8, 9, 11, 13, 17])
      for (let fit = 2; fit <= 12; fit++) {
        const cols = Number(ThemeCardView.columns(count)[`--theme-cols-${fit}`])
        // Never more columns than fit, and never more rows than filling each row would take.
        assert.isAtMost(cols, fit, `${count} cards, ${fit} fit`)
        assert.strictEqual(Math.ceil(count / cols), Math.ceil(count / fit), `${count} cards, ${fit} fit: same rows`)
      }
  })
})
