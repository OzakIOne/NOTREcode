import { semanticColors, themeNames } from '@notrecode/design/tokens'
import type { UiContribution } from '@notrecode/runtime-contracts/ui'
import { Schema } from 'effect'

/**
 * The themes Settings › Appearance offers, as the cards its picker draws (DSH's Appearance presets, VS Code's and
 * GitHub's theme pickers): the built-in ones first, then every `Theme` a plugin contributes, each with the six colours
 * its preview paints per scheme it has (the page, the sidebar, two lines of text, a hairline and the accent).
 */
const Swatch = Schema.Struct({ bg: Schema.String, panel: Schema.String, text: Schema.String, muted: Schema.String, line: Schema.String, accent: Schema.String })
type Swatch = typeof Swatch.Type

/** The decoration a scheme draws: the module and the picture it names, which the card draws still (owner round 37). */
const Scene = Schema.Struct({ module: Schema.String, name: Schema.String })

export const ThemeCard = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  light: Schema.NullOr(Swatch),
  dark: Schema.NullOr(Swatch),
  /** It draws a picture behind the conversation (a scene, the koi pond, a night sky). */
  picture: Schema.Boolean,
  /** Each scheme's picture, so the card previews the theme's own scene rather than its swatches alone. */
  scenes: Schema.Struct({ light: Schema.NullOr(Scene), dark: Schema.NullOr(Scene) }),
  /** Its picture keeps moving (its decoration declares `animation.continuous`); a twinkle in place does not count. */
  animated: Schema.Boolean,
})
export type ThemeCard = typeof ThemeCard.Type

const builtInTitles = { default: 'Graphite', warm: 'Warm', contrast: 'High contrast' } satisfies Record<(typeof themeNames)[number], string>

const builtIn = (name: (typeof themeNames)[number]): ThemeCard => {
  const swatch = (scheme: 'light' | 'dark'): Swatch => {
    const painted = semanticColors.themes[name][scheme]
    return { bg: painted.bg, panel: painted['bg-sidebar'], text: painted.fg, muted: painted['fg-muted'], line: painted.border, accent: painted.accent }
  }
  return {
    id: name,
    title: builtInTitles[name],
    light: swatch('light'),
    dark: swatch('dark'),
    picture: false,
    scenes: { light: null, dark: null },
    animated: false,
  }
}

type ThemeEntry = Extract<UiContribution, { readonly _tag: 'Theme' }>

const contributed = (entry: ThemeEntry): ThemeCard => {
  const swatch = (scheme: ThemeEntry['light']): Swatch | null =>
    scheme === undefined
      ? null
      : {
          bg: scheme.colors.bg,
          panel: scheme.colors.panel,
          text: scheme.colors.text,
          muted: scheme.colors.muted,
          line: scheme.colors.line,
          accent: scheme.colors.accent,
        }
  const scene = (scheme: ThemeEntry['light']) => (scheme?.decoration === undefined ? null : { module: scheme.decoration.module, name: scheme.decoration.name })
  return {
    id: entry.id,
    title: entry.title,
    light: swatch(entry.light),
    dark: swatch(entry.dark),
    picture: entry.light?.decoration !== undefined || entry.dark?.decoration !== undefined,
    scenes: { light: scene(entry.light), dark: scene(entry.dark) },
    animated: entry.light?.decoration?.animation?.continuous === true || entry.dark?.decoration?.animation?.continuous === true,
  }
}

/** Every theme to offer: the built-in ones, then the contributed ones in `ui.contributions` order, one card per id. */
const cards = (entries: ReadonlyArray<UiContribution>): ReadonlyArray<ThemeCard> => {
  const builtIns = themeNames.map(builtIn)
  const taken = new Set<string>(themeNames)
  const added = entries.flatMap(entry => {
    if (entry._tag !== 'Theme' || taken.has(entry.id)) return []
    taken.add(entry.id)
    return [contributed(entry)]
  })
  return [...builtIns, ...added]
}

export class ThemeCards {
  static readonly of = cards
}
