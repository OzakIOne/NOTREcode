import { Schema } from 'effect'
import type { ThemeCard } from './theme-cards.ts'

/**
 * The theme picker Settings › Appearance draws, as VS Code's theme quick pick and Raycast's appearance settings do: the
 * themes under two headings, a search once the list is longer than a glance, and one theme in a scoped preview pane.
 *
 * The decisions are here, away from the view, so the picker's groups, its search and what the pane previews are what a
 * test reads (owner round 41: the old picker was a "Theme · Graphite" row over a 5-column grid of large cards, which
 * nobody could scan).
 */

/** The frame caps a moving decoration can draw at, as `web.theme.fps` holds them; none picked, each decoration uses its own. */
export const FrameRate = Schema.Literals([15, 24, 30, 60])

/** A heading of the picker: `Still` for the themes whose picture stands, `Animated` for the ones that move. */
interface ThemeGroup {
  readonly id: 'still' | 'animated'
  readonly title: string
  readonly cards: ReadonlyArray<ThemeCard>
}

/** How many themes one glance holds; past that the picker offers a search. */
const glance = 12

const groupOrder = [
  { id: 'still', title: 'Still' },
  { id: 'animated', title: 'Animated' },
] as const

/** A card as a person types its name, its title and its id, so every word a person types is found. */
const words = (card: ThemeCard): ReadonlyArray<string> =>
  `${card.title} ${card.id}`
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter(word => word !== '')

class Picker {
  /** The themes under their two headings, still first, in the order the catalog lists them; a heading with no theme is left out. */
  static readonly groups = (cards: ReadonlyArray<ThemeCard>): ReadonlyArray<ThemeGroup> =>
    groupOrder.flatMap(group => {
      const held = cards.filter(card => (group.id === 'animated') === card.animated)
      return held.length === 0 ? [] : [{ ...group, cards: held }]
    })

  /** Whether the list is longer than a glance: from then on the picker offers a search. */
  static readonly searchable = (cards: ReadonlyArray<ThemeCard>): boolean => cards.length > glance

  /** The themes a query names, by a word of the theme's title or of its id; an empty query keeps every theme. */
  static readonly matching = (cards: ReadonlyArray<ThemeCard>, query: string): ReadonlyArray<ThemeCard> => {
    const typed = query
      .toLowerCase()
      .split(/[^a-z0-9]+/u)
      .filter(word => word !== '')
    if (typed.length === 0) return cards
    return cards.filter(card => {
      const named = words(card)
      return typed.every(word => named.some(each => each.startsWith(word)))
    })
  }

  /**
   * The theme the preview pane draws: the one the pointer (or the keyboard's focus) is over, the chosen one while it is
   * over none, and nothing when the picker lists no theme at all.
   */
  static readonly previewed = (cards: ReadonlyArray<ThemeCard>, hovered: string | null, chosen: string): ThemeCard | null =>
    (hovered === null ? undefined : cards.find(card => card.id === hovered)) ?? cards.find(card => card.id === chosen) ?? cards[0] ?? null
}

export class ThemePicker {
  static readonly groups = Picker.groups
  static readonly searchable = Picker.searchable
  static readonly matching = Picker.matching
  static readonly previewed = Picker.previewed
}
