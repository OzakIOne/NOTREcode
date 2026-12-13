import { assert, describe, it } from '@effect/vitest'
import { themeCatalog } from '@notrecode/themes'
import { ThemeCards } from '../src/ui/theme-cards.ts'

/**
 * Owner round 37: Koi Mosaic and Koi Pond read the same as swatches. A card now names the theme's own scene per scheme,
 * so the picker draws the theme's still picture in it, and marks the themes that move.
 */
describe('theme cards', () => {
  const cards = ThemeCards.of(themeCatalog)
  const card = (id: string) => cards.find(each => each.id === id)

  it('a pictured theme names its scene per scheme, so the card draws the theme’s own still picture', () => {
    assert.deepStrictEqual(card('koi-mosaic')?.scenes, {
      light: { module: '@notrecode/themes/theme/koi-mosaic', name: 'koi-mosaic' },
      dark: { module: '@notrecode/themes/theme/koi-mosaic', name: 'koi-mosaic-night' },
    })
    assert.deepStrictEqual(card('koi-pond')?.scenes.dark, { module: '@notrecode/themes/theme/koi-pond', name: 'koi-pond' })
    assert.notDeepEqual(card('koi-mosaic')?.scenes, card('koi-pond')?.scenes, 'the two koi themes draw two different pictures')
  })

  it('marks the themes that move, and only those', () => {
    assert.isTrue(card('koi-pond')?.animated)
    assert.isFalse(card('neutral')?.animated)
    assert.deepStrictEqual(card('neutral')?.scenes, { light: null, dark: null })
    assert.isFalse(card('default')?.animated, 'a built-in theme draws no picture')
  })

  // Lead decision 2026-12-06: the mark is declared (`animation.continuous`), never inferred from an animation existing.
  it('marks only a scene that moves continuously, as its decoration declares', () => {
    assert.isTrue(card('dither-dunes')?.animated)
    assert.isTrue(card('glyph-reef')?.animated)
    assert.isTrue(card('dracula')?.picture)
    assert.isFalse(card('dracula')?.animated, 'stars twinkling in place are not a scene that moves')
    const declared = themeCatalog.flatMap(entry =>
      entry._tag !== 'Theme'
        ? []
        : [entry.light, entry.dark].flatMap(scheme => (scheme?.decoration?.animation === undefined ? [] : [scheme.decoration.animation])),
    )
    assert.isTrue(declared.length > 0)
    assert.deepStrictEqual(
      declared.filter(animation => typeof animation.continuous !== 'boolean'),
      [],
    )
  })
})
