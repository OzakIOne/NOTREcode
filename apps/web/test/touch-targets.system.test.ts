import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, platform, type Viewport } from '@notrecode/web-testing'

/**
 * Icon targets on a touch screen (QA 2026-11-28 item 8): the shell's icon-sized controls were pointer density only —
 * a tab's close, all tabs, split and group buttons at 24 px, the header's Commands at 30, the model chip at 28, the
 * rail's foot at 24 — all under the 44 px target a finger needs. Under `(hover: none)` they are 44 px now, and a
 * hovering pointer keeps the dense layout it had.
 *
 * Red-first: on main every selector below measured 24–30 px on the touch page.
 */
const touch = { name: 'touch-desktop', width: 1280, height: 800, touch: true } as const
const pointer: Viewport = { name: 'pointer-desktop', width: 1280, height: 800 }

const ready = (page: Page) => Effect.promise(() => page.locator('#thread-view [data-wb-root]:not([data-wb-loading])').waitFor({ timeout: 0 }))

/** The chrome the first page draws: the tab strip's own controls, the header's, and the rail's foot. */
const targets = ['[data-wb-close]', '[data-wb-tabs-menu]', '[data-wb-split]', '[data-wb-menu]', '#attach', '#model-chip', '[data-rail-foot] button'] as const

const sizes = (page: Page, selector: string) =>
  Effect.promise(async () => {
    const box = await page.locator(selector).first().boundingBox()
    assert.isNotNull(box, `${selector} is drawn`)
    return box ?? { width: 0, height: 0 }
  })

describe('touch targets in the shell chrome', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'grows the icon controls to 44 px where the pointer cannot hover, and leaves a hovering pointer dense',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([]))
          const touchPage = yield* open(touch)
          yield* ready(touchPage)
          const small: Array<{ selector: string; width: number; height: number }> = []
          for (const selector of targets) {
            const box = yield* sizes(touchPage, selector)
            if (box.width < 44 || box.height < 44) small.push({ selector, width: Math.round(box.width), height: Math.round(box.height) })
          }
          assert.deepStrictEqual(small, [], 'every icon control is a 44 px target on touch')
          yield* paths.shoot(touchPage, 'touch-targets-01-touch.png')

          // The same chrome under a hovering pointer keeps the density it has today.
          const pointerPage = yield* open(pointer)
          yield* ready(pointerPage)
          const dense = yield* sizes(pointerPage, '#attach')
          assert.strictEqual(Math.round(dense.width), 32, 'a hovering pointer keeps the 32 px attach button')
          yield* paths.shoot(pointerPage, 'touch-targets-02-pointer.png')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
          yield* Effect.promise(() => touchPage.close())
          yield* Effect.promise(() => pointerPage.close())
        }).pipe(Effect.scoped),
      // One dev process and two pages.
      60_000,
    )
  })
})
