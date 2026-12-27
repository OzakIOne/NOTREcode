import { assert, describe, it } from '@effect/vitest'
import type { Locator, Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, platform, type Viewport } from '@notrecode/web-testing'

/**
 * The rails are drop zones (owner round 21, item 3): a tab, a panel's header or a launcher tile dropped anywhere on the
 * left rail pins that panel there, and the right side offers the same rail, drawn as wide as the left one while
 * something is dragged, so any panel kind can live on either side. A phone draws no rail. `NOTRECODE_SCREENSHOTS=1` writes
 * `apps/web/artifacts/chrome-r21/rail-drop-*.png`.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

const ready = (page: Page) => Effect.promise(() => page.locator('#thread-view [data-wb-root]:not([data-wb-loading])').waitFor({ timeout: 30_000 }))
const wait = (locator: Locator) => Effect.promise(() => locator.first().waitFor({ state: 'visible', timeout: 15_000 }))
const count = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).count())

/** Presses `from`, moves past the drag threshold, then to `to`; `release` ends it there. */
const dragTo = (page: Page, from: Locator, to: { readonly x: number; readonly y: number }) =>
  Effect.promise(async () => {
    const box = await from.first().boundingBox()
    if (box === null) throw new Error('the dragged element is not drawn')
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + 12, box.y + box.height / 2 + 8, { steps: 4 })
    await page.mouse.move(to.x, to.y, { steps: 12 })
  })
const release = (page: Page) => Effect.promise(() => page.mouse.up())

/**
 * Waits until the rail under `selector` says it takes the drop: the page draws `data-target` a frame after the last move,
 * so a read straight after the drag caught the rail before it answered and called a taken drop a missed one.
 */
const takesDrop = (page: Page, selector: string) =>
  Effect.promise(() =>
    page.waitForFunction((scoped: string) => document.querySelector(scoped)?.getAttribute('data-target') === 'true', selector, { timeout: 15_000 }),
  )

const boxOf = (page: Page, selector: string) =>
  Effect.promise(async () => {
    const box = await page.locator(selector).first().boundingBox()
    if (box === null) throw new Error(`${selector} is not drawn`)
    return box
  })

/** The launcher in a new tab of the main area: its Discover tile is a panel source. */
const openLauncher = (page: Page) =>
  Effect.gen(function* () {
    yield* Effect.promise(() => page.locator('[data-wb-center] [data-wb-new-tab]').first().click())
    yield* wait(page.locator('[data-launcher-view="discover"]'))
  })

describe('web: the rails are drop zones', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a tab dropped on the left rail’s free space pins it there, and a launcher tile dropped on the right edge opens a right rail',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession('[]')
          const page = yield* open(desktop)
          yield* ready(page)
          yield* openLauncher(page)
          yield* Effect.promise(() => page.locator('[data-launcher-view="discover"]').click())
          yield* wait(page.locator('[data-wb-center] #discover'))

          // The Discover tab onto the left rail, past the middle band of a single view (the band folds a drop into a
          // folder; the rail itself keeps no free space once its views are as many as a laptop holds).
          const rail = yield* boxOf(page, '[data-wb-rail="left"]')
          const railItems = '[data-wb-rail="left"] [data-wb-rail-item]'
          const views = yield* count(page, railItems)
          const target = yield* boxOf(page, `${railItems}[data-tip="VCS"]`)
          yield* dragTo(page, page.locator('[data-wb-center] [data-wb-tab]', { hasText: 'Discover' }), {
            x: target.x + target.width / 2,
            y: target.y + target.height * 0.9,
          })
          yield* takesDrop(page, '[data-wb-rail="left"]')
          assert.strictEqual(
            yield* Effect.promise(() => page.locator('[data-wb-rail="left"]').getAttribute('data-target')),
            'true',
            'the rail shows it takes the drop',
          )
          yield* paths.shoot(page, 'chrome-r21/rail-drop-left-desktop.png')
          yield* release(page)
          yield* wait(page.locator(railItems, { hasText: 'Discover' }))
          assert.strictEqual(yield* Effect.promise(() => page.locator('[data-wb-center] #discover').count()), 0, 'the panel left the main area')
          const tips = yield* Effect.promise(() => page.locator(railItems).evaluateAll(items => items.map(item => item.getAttribute('data-tip') ?? '')))
          assert.strictEqual(yield* count(page, railItems), views + 1, `the tab is one more rail item: ${tips.join(' | ')}`)

          // A launcher tile onto the right edge: while it is dragged the right side offers a rail as wide as the left one.
          yield* openLauncher(page)
          const right = { x: desktop.width - 20, y: desktop.height / 2 }
          yield* dragTo(page, page.locator('[data-wb-center] [data-launcher-view]').first(), right)
          const strip = yield* boxOf(page, '[data-wb-dock-side="right"]')
          assert.isAtLeast(strip.width, rail.width - 1, 'the right drop rail is as wide as the left rail')
          yield* takesDrop(page, '[data-wb-dock-side="right"]')
          assert.strictEqual(
            yield* Effect.promise(() => page.locator('[data-wb-dock-side="right"]').first().getAttribute('data-target')),
            'true',
            'the right rail shows it takes the drop',
          )
          yield* paths.shoot(page, 'chrome-r21/rail-drop-right-desktop.png')
          yield* release(page)
          yield* wait(page.locator('[data-wb-rail="right"] [data-wb-rail-item]'))
          yield* paths.shoot(page, 'chrome-r21/rail-drop-right-pinned-desktop.png')

          // A phone draws no rails: its drawer and switch list stay the way between views.
          const small = yield* open({ name: 'phone', width: 390, height: 844, touch: true })
          yield* ready(small)
          yield* Effect.promise(() => small.locator('#message-draft').waitFor({ timeout: 10_000 }))
          assert.strictEqual(yield* Effect.promise(() => small.locator('[data-wb-rail]').count()), 0, 'a phone draws no rail')
          yield* paths.shoot(small, 'chrome-r21/rail-drop-phone.png')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: one dev process and three real pointer drags.
      120_000,
    )
  })
})
