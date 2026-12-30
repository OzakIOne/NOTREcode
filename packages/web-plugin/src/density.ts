import { densityNames, densitySizes, sizeTokens, type DensityName } from '@notrecode/design/tokens'
import { Effect, Option, Schema } from 'effect'
import { deviceStore } from './device-store.ts'

/**
 * The page's density (`web.density`): `data-density` on the root, which the preset's `densityCompact` condition reads, and
 * the `--notre-size-*` variables the density sets over the tokens, so every control and touch seat follows at once. A
 * plugin may set the same variables itself; this switch only writes the ones its density names.
 */
const PageDensity = Schema.Literals(densityNames)

const decodeDensity = Schema.decodeUnknownOption(PageDensity)

/** The density this browser drew last: it is worn before the first settings read, so the page does not jump. */
const densityStore = deviceStore('notrecode.density', PageDensity, 'comfortable')

const wear = (density: DensityName) =>
  Effect.sync(() => {
    const root = document.documentElement
    root.setAttribute('data-density', density)
    for (const name of Object.keys(sizeTokens)) root.style.removeProperty(`--notre-size-${name}`)
    for (const [name, value] of Object.entries(densitySizes[density])) root.style.setProperty(`--notre-size-${name}`, value)
    densityStore.write(density)
    return density
  })

export const Density = {
  /** What this browser wore last. */
  remembered: densityStore.read,
  /** A setting's value as a density; anything but a known density, unset included, is none, which the page wears as `comfortable`. */
  decode: decodeDensity,
  /** Wears the density a setting names, `comfortable` when it names none. */
  follow: (density: Option.Option<DensityName>) => wear(Option.getOrElse(density, () => 'comfortable' as const)),
  /** Wears a density on the open page. */
  set: wear,
}
