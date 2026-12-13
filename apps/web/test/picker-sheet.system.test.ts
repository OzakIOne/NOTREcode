import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { Page } from '@playwright/test'
import { openSession, platform, seeAttached, seeGone, type Viewport } from '@notrecode/web-testing'

/**
 * DSH's phone picker: on a 390 px touch screen the composer's agent, model and effort picker is a bottom sheet over a
 * dimmed page — the whole width, on the bottom edge, every row and the Close a 44 px target, and no keyboard raised over
 * it on open. A desktop keeps the popover on the composer card, its search focused. Screenshots under
 * `apps/web/artifacts/web-thread-ux/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }
const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

const box = (page: Page, selector: string) =>
  Effect.promise(() => page.locator(selector).first().boundingBox()).pipe(
    Effect.flatMap(found => (found === null ? Effect.die(new Error(`${selector} is not drawn`)) : Effect.succeed(found))),
  )

const focused = (page: Page) => Effect.promise(() => page.evaluate(() => document.activeElement?.id ?? ''))

describe('web: the composer picker as a phone sheet', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'is a bottom sheet with 44 px rows and a Close on a phone, and the card popover with its search focused on a desktop',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors, paths } = yield* openSession(JSON.stringify([{ text: ['Done.'] }]))

          const small = yield* open(phone)
          yield* Effect.promise(() => small.locator('#model-chip').click())
          yield* seeAttached(small, '#model-picker')
          yield* Effect.promise(() => small.locator('#picker-list [data-value]').first().waitFor({ state: 'visible', timeout: 15_000 }))
          const sheet = yield* box(small, '#model-picker')
          // The whole width, flush with the bottom edge.
          assert.strictEqual(Math.round(sheet.x), 0, 'the sheet starts at the left edge')
          assert.strictEqual(Math.round(sheet.width), phone.width, 'the sheet spans the width')
          assert.isAtMost(Math.abs(sheet.y + sheet.height - phone.height), 1, `the sheet sits on the bottom edge (${sheet.y + sheet.height})`)
          // A thumb's targets: every row, every effort and the Close.
          for (const selector of ['#picker-close', '#picker-efforts [data-effort]', '#picker-list [data-value]']) {
            const heights = yield* Effect.promise(() => small.locator(selector).evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height)))
            assert.isAbove(heights.length, 0, `${selector} is drawn`)
            for (const height of heights) assert.isAtLeast(height, 44, `${selector} is a 44 px target (${height})`)
          }
          // No keyboard raised over the rows: the search waits for a tap.
          assert.notStrictEqual(yield* focused(small), 'picker-search', 'a touch screen does not focus the search on open')
          yield* paths.shoot(small, 'web-thread-ux/picker-sheet-phone.png')
          // Close, a thumb's way out, is the same close Escape is.
          yield* Effect.promise(() => small.locator('#picker-close').click())
          yield* seeGone(small, '#model-picker')

          const large = yield* open(desktop)
          yield* Effect.promise(() => large.locator('#model-chip').click())
          yield* seeAttached(large, '#model-picker')
          yield* Effect.promise(() => large.locator('#picker-search').waitFor({ state: 'visible', timeout: 15_000 }))
          const popover = yield* box(large, '#model-picker')
          // DSH's two panes, the list and the model's details, side by side and inside the window.
          assert.isAtMost(popover.width, 722, `a desktop draws the two-pane popover (${popover.width} px)`)
          assert.isAtLeast(popover.x, 0, 'the popover starts inside the window')
          yield* seeAttached(large, '#picker-details #picker-efforts')
          assert.isFalse(yield* Effect.promise(() => large.locator('#picker-close').isVisible()), 'a desktop draws no sheet head')
          assert.strictEqual(yield* focused(large), 'picker-search', 'a desktop focuses the search')
          yield* paths.shoot(large, 'web-thread-ux/picker-sheet-desktop.png')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, two viewports.
      90_000,
    )
  })
})
