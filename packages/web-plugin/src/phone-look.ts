import { Effect, Schema } from 'effect'
import { loadChunk } from './chunk-load.ts'
import { deviceStore } from './device-store.ts'

/**
 * The floating phone look (`web.floatingPhoneLook`, off by default): this module is the switch, and the look itself, its
 * rules and its sheet parts, is one chunk (`phone-look-parts.ts`) that loads the first time the look is on. The page's one
 * stylesheet holds none of it, so a page without it draws, and downloads, what it did before.
 *
 * This module stays in the first load: as a chunk of its own, the preload lists that name it cost 0.4 KB more.
 * The rules find their elements by an attribute or by a `look-…` class (`phoneLookHooks`), which paint nothing alone.
 */
type PhoneLookParts = (typeof import('./phone-look-parts.ts'))['phoneLookParts']

/** Whether this browser drew the look last: its chunk then loads with the page, not after the first settings read. */
export const phoneLookStore = deviceStore('notrecode.floatingPhoneLook', Schema.Boolean, false)

const load = loadChunk(() => import('./phone-look-parts.ts'))

let parts: PhoneLookParts | undefined

/** The classes a rule of the look finds shared styles by, where no attribute names the element. */
export const phoneLookHooks = {
  panelHeader: 'look-panel-header',
  panelHeading: 'look-panel-heading',
  groupHead: 'look-group-head',
} as const

export class PhoneLook {
  /** Whether this browser drew the look last. */
  static readonly remembered = phoneLookStore.read
  /**
   * Turns the look on or off on the open page and answers what the page wears now: the chunk is there before anything
   * changes, and one that did not load keeps today's look.
   */
  static readonly set = (on: boolean): Effect.Effect<boolean> =>
    on
      ? load.pipe(
          Effect.map(module => {
            parts = module.phoneLookParts
            parts.wear(true)
            return true
          }),
          Effect.catch(() => Effect.succeed(false)),
        )
      : Effect.sync(() => {
          parts?.wear(false)
          parts = undefined
          return false
        })
  /** True while the viewport is phone-sized (`<= 767 px`). */
  static readonly isPhone = (): boolean => globalThis.matchMedia?.('(max-width: 767px)').matches ?? false
  /** What a sheet adds while the look is on: its handle, the pull that closes it, and the backdrop. `undefined` otherwise. */
  static readonly sheet = () => parts?.sheet()
}
