import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { fill, openSession, platform, press, seeAttached, seeText, type Viewport } from '@notrecode/web-testing'

/**
 * DSH's sidebar (owner round 4, r4-img5): a 60 px labelled rail beside a 240 px thread column (owner round 12) with
 * no right edge but its own fill (owner round 11, r11-img5), under a head that hides and shows the sidebar
 * and goes Back, Forward, to a New thread and to the command palette. Folded, the head is the rail's Show and the
 * group opens the stage's strip (owner r-y3).
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const width = (page: Page, selector: string) => Effect.promise(async () => Math.round((await page.locator(selector).first().boundingBox())?.width ?? 0))
const threadOf = (page: Page) => new URL(page.url()).searchParams.get('thread') ?? ''

describe("web: DSH's sidebar head", () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws DSH widths, hides and shows the sidebar, and goes back and forward between threads',
      () =>
        Effect.gen(function* () {
          const { open, paths, pageErrors } = yield* openSession(JSON.stringify([{ text: ['First answer.'] }, { text: ['Second answer.'] }]))
          const page = yield* open(desktop)
          yield* seeAttached(page, '[data-sidebar-top]')
          assert.strictEqual(yield* width(page, '[data-wb-rail="left"]'), 60, "DSH's 60 px rail")
          assert.strictEqual(yield* width(page, '[data-wb-dock="left"]'), 240, 'a 240 px thread column (owner round 12)')
          const fills = yield* Effect.promise(() =>
            Promise.all(
              ['[data-wb-dock-splitter="left"]', '[data-wb-dock="left"]'].map(selector =>
                page
                  .locator(selector)
                  .first()
                  .evaluate(element => getComputedStyle(element).backgroundColor),
              ),
            ),
          )
          assert.strictEqual(fills[0], fills[1], 'the column has no right edge line: its grip wears the sidebar fill at rest')
          for (const id of ['sidebar-toggle', 'history-back', 'history-forward', 'sidebar-new-thread', 'sidebar-palette'])
            assert.isNotNull(yield* Effect.promise(() => page.locator(`#${id}`).getAttribute('data-tip')), `#${id} names itself in a tip`)

          // Two threads, then Back returns to the first and Forward to the second.
          yield* fill(page, '#message-draft', 'One')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'First answer.')
          const first = threadOf(page)
          yield* Effect.promise(() => page.locator('#sidebar-new-thread').click())
          yield* fill(page, '#message-draft', 'Two')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'Second answer.')
          const second = threadOf(page)
          assert.notStrictEqual(first, second)
          yield* paths.shoot(page, 'web-thread-ux/sidebar-top-desktop.png')
          yield* Effect.promise(() => page.locator('#history-back').click())
          yield* Effect.promise(() => page.waitForFunction(id => new URL(location.href).searchParams.get('thread') !== id, second, { timeout: 10_000 }))
          yield* Effect.promise(() => page.locator('#history-forward').click())
          yield* Effect.promise(() => page.waitForFunction(id => new URL(location.href).searchParams.get('thread') === id, second, { timeout: 10_000 }))

          // Hide: the thread column goes, the rail and the head's Show stay; Show brings the column back.
          yield* Effect.promise(() => page.locator('#sidebar-toggle').click())
          yield* Effect.promise(() => page.locator('[data-wb-dock="left"]').waitFor({ state: 'detached', timeout: 5_000 }))
          yield* seeAttached(page, '[data-wb-rail="left"]')
          yield* seeAttached(page, '[data-sidebar-lead]')
          assert.strictEqual(yield* Effect.promise(() => page.locator('#sidebar-toggle').getAttribute('aria-label')), 'Show the sidebar')
          // Folded, the rail keeps its Show and the compact group opens the stage's strip: the tabs start right after
          // it and take the width the open column used to reserve (owner r-y3).
          for (const id of ['history-back', 'history-forward', 'sidebar-new-thread', 'sidebar-palette'])
            assert.isTrue(yield* Effect.promise(() => page.locator(`#${id}`).isVisible()), `#${id} stays while folded`)
          const railCell = yield* Effect.promise(() => page.locator('[data-wb-dock-top="left"]').boundingBox())
          assert.strictEqual(Math.round(railCell?.width ?? 0), 60, 'the folded head is the rail’s cell, not the open column')
          const lead = yield* Effect.promise(() => page.locator('[data-sidebar-lead]').boundingBox())
          const palette = yield* Effect.promise(() => page.locator('#sidebar-palette').boundingBox())
          const firstTab = yield* Effect.promise(() => page.locator('[data-wb-center] [data-wb-tab]').first().boundingBox())
          assert.isAtMost(Math.abs((lead?.y ?? -1) - (firstTab?.y ?? -2)), 4, 'the compact group sits on the tab strip’s own row')
          assert.isAtLeast(firstTab?.x ?? 0, (palette?.x ?? 0) + (palette?.width ?? 0) - 1, 'the first tab starts right after the group')
          assert.isAtMost(firstTab?.x ?? 0, 320, 'the tabs take the width the open column used to push them past')
          yield* paths.shoot(page, 'web-thread-ux/sidebar-top-folded-desktop.png')
          yield* Effect.promise(() => page.locator('#sidebar-toggle').click())
          yield* seeAttached(page, '[data-wb-dock="left"]')
          // Open, the group ends at the sidebar’s own edge.
          const openPalette = yield* Effect.promise(() => page.locator('#sidebar-palette').boundingBox())
          assert.isAtMost((openPalette?.x ?? 0) + (openPalette?.width ?? 0), 300, 'the group aligns with the sidebar’s edge')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process, Chromium and two scripted turns.
      90_000,
    )
  })
})
