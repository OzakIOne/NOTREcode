import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { openSession, platform, seeAttached, type Viewport } from '@notrecode/web-testing'

/**
 * The phone's tab switcher on first load (dogfood 2026-12-04 #12): the rail's views are tabs too, so the strip scrolls
 * to the shown one. It must not leave a sliver of the tab before it (`: Traces ×`) at its edge: every tab the strip
 * shows is whole, or not shown at all.
 */
const phone: Viewport = { name: 'phone', width: 390, height: 844, colorScheme: 'light', touch: true }

describe('phone switcher edges', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'shows whole tabs only, the shown one included, on first load',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession('[]')
          const page = yield* open(phone)
          yield* seeAttached(page, '#connection[data-status="connected"]')
          yield* seeAttached(page, '[data-wb-switch][aria-selected="true"]')
          // Snapping settles after the reveal: wait until the strip stops moving, then read where each tab sits.
          yield* Effect.promise(() =>
            page.waitForFunction(
              () =>
                new Promise<boolean>(resolve => {
                  const list = document.querySelector('[data-wb-switcher] [role="tablist"]')
                  const before = list?.scrollLeft
                  requestAnimationFrame(() => requestAnimationFrame(() => resolve(list?.scrollLeft === before)))
                }),
              undefined,
              { timeout: 10_000 },
            ),
          )
          const cut = yield* Effect.promise(() =>
            page.evaluate(() => {
              const list = document.querySelector('[data-wb-switcher] [role="tablist"]')
              if (list === null) return ['no switcher']
              const edge = list.getBoundingClientRect()
              return [...list.children].flatMap(item => {
                const box = item.getBoundingClientRect()
                const visible = box.right > edge.left + 1 && box.left < edge.right - 1
                const whole = box.left >= edge.left - 1 && box.right <= edge.right + 1
                return visible && !whole ? [item.textContent ?? ''] : []
              })
            }),
          )
          yield* paths.shoot(page, 'dogfood-fixes/12-phone-switcher-phone.png')
          assert.deepStrictEqual(cut, [], 'no tab is cut at the strip’s edge')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium.
      90_000,
    )
  })
})
