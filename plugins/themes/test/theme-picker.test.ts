import { assert, describe, it } from '@effect/vitest'
import { themeCatalog } from '@notrecode/themes'
import { Effect } from 'effect'
import { ThemeCards } from '../src/ui/theme-cards.ts'
import { ThemePicker } from '../src/ui/theme-picker.ts'

/**
 * Settings › Appearance's theme picker, as VS Code's theme quick pick and Raycast's appearance settings draw it: a
 * short list of small cards under two headings (the still themes first, the ones whose picture moves under Animated),
 * a search field once the list is longer than a glance, and one theme in a scoped preview pane — the theme the pointer
 * is over, the chosen one while it is over none (no page repaint until a click).
 */
describe('the theme picker', () => {
  const cards = ThemeCards.of(themeCatalog)

  it.effect('groups the themes Still and Animated, keeping each group in the catalog’s order', () =>
    Effect.sync(() => {
      const groups = ThemePicker.groups(cards)
      assert.deepStrictEqual(
        groups.map(group => group.title),
        ['Still', 'Animated'],
      )
      assert.deepStrictEqual(
        groups[0]?.cards.map(card => card.id),
        cards.filter(card => !card.animated).map(card => card.id),
      )
      assert.deepStrictEqual(
        groups[1]?.cards.map(card => card.id),
        cards.filter(card => card.animated).map(card => card.id),
      )
      assert.isTrue((groups[1]?.cards.length ?? 0) > 0, 'the catalog has moving themes')
      // A set with nothing moving draws one group: an empty heading is a heading with nothing under it.
      assert.deepStrictEqual(
        ThemePicker.groups(ThemeCards.of([])).map(group => group.id),
        ['still'],
      )
    }),
  )

  it.effect('offers a search field only once the list is longer than a glance (twelve themes)', () =>
    Effect.sync(() => {
      assert.isTrue(ThemePicker.searchable(cards), `${cards.length} themes hold more than a glance`)
      assert.isFalse(ThemePicker.searchable(ThemeCards.of([])), 'the three built-in themes fit without a search')
      assert.isFalse(ThemePicker.searchable(cards.slice(0, 12)))
      assert.isTrue(ThemePicker.searchable(cards.slice(0, 13)))
    }),
  )

  it.effect('finds a theme by a word of its name or of its id, however it is typed', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        ThemePicker.matching(cards, 'koi').map(card => card.id),
        ['koi-mosaic', 'koi-pond'],
      )
      assert.deepStrictEqual(
        ThemePicker.matching(cards, 'high contrast').map(card => card.id),
        ['contrast'],
      )
      assert.deepStrictEqual(
        ThemePicker.matching(cards, 'KOI POND').map(card => card.id),
        ['koi-pond'],
      )
      assert.deepStrictEqual(
        ThemePicker.matching(cards, '').map(card => card.id),
        cards.map(card => card.id),
        'an empty search keeps every theme',
      )
      assert.deepStrictEqual(ThemePicker.matching(cards, 'zzz'), [])
    }),
  )

  it.effect('previews the theme the pointer is over, and the chosen one while it is over none', () =>
    Effect.sync(() => {
      assert.strictEqual(ThemePicker.previewed(cards, 'koi-pond', 'warm')?.id, 'koi-pond')
      assert.strictEqual(ThemePicker.previewed(cards, null, 'warm')?.id, 'warm')
      // A theme the search kept out cannot be previewed: the pane falls back to the chosen one, then to the first match.
      assert.strictEqual(ThemePicker.previewed(ThemePicker.matching(cards, 'koi'), 'dracula', 'koi-pond')?.id, 'koi-pond')
      assert.strictEqual(ThemePicker.previewed(ThemePicker.matching(cards, 'koi'), 'dracula', 'warm')?.id, 'koi-mosaic')
      assert.isNull(ThemePicker.previewed([], 'koi-pond', 'warm'))
    }),
  )
})
