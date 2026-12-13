import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { composerValue, openSession, platform, type Viewport } from '@notrecode/web-testing'

/**
 * A phone's menu drawer holds what a phone user looks for there: the threads and a new thread, not only the app's own
 * controls behind a tab in the top strip (QA 2026-11-28 item 5). Its rows also share one alignment: `Pair WebMCP` drew
 * its label centred while every sibling started at the same left edge, because it alone was drawn without an icon and
 * without the row's width class.
 *
 * Red-first: before the change the drawer held no `#drawer-new-thread` and no thread row at all, and `Pair WebMCP` had
 * no icon and measured narrower than the rows around it.
 */
const desktop: Viewport = { name: 'desktop-light', width: 1280, height: 800, colorScheme: 'light' }
const phone = { width: 390, height: 844 }
const title = 'Drawer thread'

const ready = (page: Page) => Effect.promise(() => page.locator('#thread-view [data-wb-root]:not([data-wb-loading])').waitFor({ timeout: 0 }))

const drawerOpen = (page: Page) => Effect.promise(() => page.locator('[data-sidebar="open"]').waitFor({ timeout: 5_000 }))

describe('the phone menu drawer', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'holds the threads and New thread beside the app controls, and every row is one row',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Done.'] }]))
          const page = yield* open(desktop)
          yield* ready(page)
          yield* Effect.promise(async () => {
            await page.locator('#message-draft').fill(title)
            await page.locator('#message-draft').press('Enter')
            await page.getByText('Done.').first().waitFor({ timeout: 30_000 })
          })
          // The app controls a wide screen shows in the rail foot, which the phone drawer mirrors.
          yield* paths.shoot(page, 'phone-drawer-00-desktop.png')
          yield* Effect.promise(async () => {
            await page.setViewportSize(phone)
            await page.locator('[data-wb-root][data-phone]').waitFor()
          })
          yield* paths.shoot(page, 'phone-drawer-01-thread.png')
          yield* Effect.promise(() => page.locator('#open-sidebar').first().click())
          yield* drawerOpen(page)
          yield* Effect.promise(() => page.locator('#drawer-new-thread').waitFor({ state: 'visible', timeout: 10_000 }))
          // The list the Threads panel shows, in the drawer: the thread the person just started leads it.
          const row = page.locator('[data-drawer-row]', { hasText: title }).first()
          yield* Effect.promise(() => row.waitFor({ state: 'visible', timeout: 10_000 }))
          // One alignment: the app's controls and the drawer's own rows start and end on the same lines.
          const rows = yield* Effect.promise(async () => {
            const found = await page
              .locator('[data-sidebar="open"] [data-drawer-row], [data-sidebar="open"] #open-settings, [data-sidebar="open"] #theme-switch')
              .evaluateAll(nodes =>
                nodes.map(node => ({
                  x: Math.round(node.getBoundingClientRect().x),
                  width: Math.round(node.getBoundingClientRect().width),
                  row: node.getAttribute('data-drawer-row') ?? '',
                })),
              )
            return found
          })
          assert.isAtLeast(rows.length, 4, 'New thread, the thread, Pair WebMCP and the app controls are all rows')
          const widths = new Set(rows.map(each => each.width))
          const lefts = new Set(rows.map(each => each.x))
          assert.strictEqual(widths.size, 1, `every drawer row is as wide as its neighbours: ${JSON.stringify(rows)}`)
          assert.strictEqual(lefts.size, 1, `every drawer row starts at the same edge: ${JSON.stringify(rows)}`)
          yield* paths.shoot(page, 'phone-drawer-02-menu.png')
          // Picking the thread opens it and puts the drawer away.
          yield* Effect.promise(() => row.click())
          yield* Effect.promise(() => page.locator('[data-sidebar="closed"]').waitFor({ timeout: 5_000 }))
          yield* Effect.promise(() => page.locator('#thread-title', { hasText: title }).first().waitFor({ timeout: 10_000 }))
          // New thread is a row of its own, and it also closes the drawer over the page it opens.
          yield* Effect.promise(() => page.locator('#open-sidebar').first().click())
          yield* drawerOpen(page)
          yield* Effect.promise(() => page.locator('#drawer-new-thread').click())
          yield* Effect.promise(() => page.locator('[data-sidebar="closed"]').waitFor({ timeout: 5_000 }))
          const draft = yield* Effect.promise(() => composerValue(page.locator('#message-draft')))
          assert.strictEqual(draft, '', 'the new-thread page is empty')
          yield* paths.shoot(page, 'phone-drawer-03-new-thread.png')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
          yield* Effect.promise(() => page.close())
        }).pipe(Effect.scoped),
      // One dev process, one Chromium page and one turn.
      60_000,
    )
  })
})
