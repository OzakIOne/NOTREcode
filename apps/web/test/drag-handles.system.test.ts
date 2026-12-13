import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, platform, type Viewport } from '@notrecode/web-testing'

/**
 * Drag handles read as handles (owner round 21, item 8): one quiet 6-dot glyph (Linear's and Notion's) drawn as an icon,
 * never as text, on the sidebar's header and a panel's header; the pointer turns to a grab hand over every handle (the
 * sidebar header, a panel header's grip, a launcher tile) and to a closed hand for the whole drag, whatever it passes
 * over. `NOTRECODE_SCREENSHOTS=1` writes `apps/web/artifacts/chrome-r21/handles-*.png`.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

const cursorOf = (page: Page, selector: string) =>
  Effect.promise(() =>
    page
      .locator(selector)
      .first()
      .evaluate(node => getComputedStyle(node).cursor),
  )

/** The handle's glyph: an icon (a mask over `currentColor`), not characters. */
const glyphOf = (page: Page, selector: string) =>
  Effect.promise(() =>
    page
      .locator(selector)
      .first()
      .evaluate(node => ({ text: (node.textContent ?? '').trim(), mask: getComputedStyle(node).maskImage })),
  )

describe('web: drag handles', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draw one icon grip, show a grab hand over every handle and a closed hand for the whole drag',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession('[]')
          const page = yield* open(desktop)
          yield* Effect.promise(() => page.locator('#thread-view [data-wb-root]:not([data-wb-loading])').waitFor({ timeout: 30_000 }))

          // The sidebar's header: its grip is an icon and the whole header is the handle.
          const dockGrip = '[data-wb-dock="left"] [data-wb-dock-handle] [data-grip-glyph]'
          yield* Effect.promise(() => page.locator(dockGrip).first().waitFor({ state: 'attached', timeout: 10_000 }))
          const glyph = yield* glyphOf(page, dockGrip)
          assert.strictEqual(glyph.text, '', 'the grip is not drawn with characters')
          assert.match(glyph.mask, /^url\(/u, 'the grip is the shared icon')
          assert.strictEqual(yield* cursorOf(page, '[data-wb-dock="left"] [data-wb-dock-handle]'), 'grab', 'the sidebar header shows a grab hand')

          // A launcher tile is a panel source: a grab hand too.
          yield* Effect.promise(() => page.locator('[data-wb-center] [data-wb-new-tab]').first().click())
          yield* Effect.promise(() => page.locator('[data-launcher-view="discover"]').waitFor({ timeout: 10_000 }))
          assert.strictEqual(yield* cursorOf(page, '[data-launcher-view="discover"]'), 'grab', 'a launcher tile shows a grab hand')

          // A panel header's grip, on the panel the tile opens.
          yield* Effect.promise(() => page.locator('[data-launcher-view="discover"]').click())
          yield* Effect.promise(() => page.locator('[data-wb-center] [data-panel-header]').first().hover())
          const headerGrip = '[data-wb-center] [data-panel-header] [data-grip]'
          const header = yield* glyphOf(page, `${headerGrip} [data-grip-glyph]`)
          assert.strictEqual(header.text, '', 'the header grip is not drawn with characters')
          assert.match(header.mask, /^url\(/u, 'the header grip is the shared icon')
          assert.strictEqual(yield* cursorOf(page, headerGrip), 'grab', 'the header grip shows a grab hand')
          yield* paths.shoot(page, 'chrome-r21/handles-desktop.png')

          // While the drag runs, the hand stays closed over whatever the pointer crosses (a tab, the thread list).
          const box = yield* Effect.promise(() => page.locator(headerGrip).first().boundingBox())
          assert.isNotNull(box)
          if (box !== null) {
            yield* Effect.promise(async () => {
              await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
              await page.mouse.down()
              await page.mouse.move(box.x + 40, box.y + 30, { steps: 6 })
              await page.mouse.move(150, 200, { steps: 10 })
            })
            yield* Effect.promise(() => page.locator('[data-wb-root][data-gesture="dragging"]').waitFor({ state: 'attached', timeout: 5_000 }))
            const under = yield* Effect.promise(() => page.evaluate(() => getComputedStyle(document.elementFromPoint(150, 200) ?? document.body).cursor))
            assert.strictEqual(under, 'grabbing', 'a closed hand over what the drag crosses')
            yield* paths.shoot(page, 'chrome-r21/handles-dragging-desktop.png')
            yield* Effect.promise(() => page.keyboard.press('Escape'))
            yield* Effect.promise(() => page.mouse.up())
          }

          // A phone draws no sidebar and no header grip: a finger moves panels with the switch list.
          const small = yield* open(phone)
          yield* Effect.promise(() => small.locator('#thread-view [data-wb-root]:not([data-wb-loading])').waitFor({ timeout: 30_000 }))
          yield* Effect.promise(() => small.locator('#message-draft').waitFor({ timeout: 10_000 }))
          yield* paths.shoot(small, 'chrome-r21/handles-phone.png')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: one dev process, two viewports and a real pointer drag.
      120_000,
    )
  })
})
