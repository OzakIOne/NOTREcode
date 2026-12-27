import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem } from 'effect'
import { openSession, platform, seeVisible, type Viewport } from '@notrecode/web-testing'

const phoneDark: Viewport = { name: 'phone-native-dark', width: 390, height: 844, colorScheme: 'dark', touch: true }
const phoneLight: Viewport = { name: 'phone-native-light', width: 390, height: 844, colorScheme: 'light', touch: true }
const captureDir = 'apps/web/artifacts/phone-zen-native'

const captureIfRequested = (page: { screenshot: (options: { path: string }) => Promise<Uint8Array> }, file: string) =>
  process.env['NOTRECODE_SCREENSHOTS'] === '1'
    ? Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        yield* fs.makeDirectory(captureDir, { recursive: true })
        yield* Effect.promise(() => page.screenshot({ path: `${captureDir}/${file}` }))
      })
    : Effect.void

const assertNoOverflowAndTouchTargets = (
  page: {
    evaluate: <T>(fn: () => T) => Promise<T>
  },
  where: string,
) =>
  Effect.gen(function* () {
    const measured = yield* Effect.promise(() =>
      page.evaluate(() => {
        const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth
        const horizontalScrollers: Array<{ tag: string; id: string; part: string; diff: number }> = []
        for (const el of document.querySelectorAll('*')) {
          const style = getComputedStyle(el)
          if (style.display === 'none' || style.visibility === 'hidden') continue
          if (style.overflowX !== 'auto' && style.overflowX !== 'scroll') continue
          // The list's filter chips scroll sideways by design (`threads.listDisplay.filterRow`).
          if (el.id.endsWith('thread-filter-row')) continue
          const diff = el.scrollWidth - el.clientWidth
          if (diff > 2) {
            horizontalScrollers.push({
              tag: el.tagName.toLowerCase(),
              id: el.id,
              part: el.getAttribute('data-part') ?? '',
              diff,
            })
          }
        }
        const navButtons = [...document.querySelectorAll('#phone-nav button')]
          .filter(node => {
            const style = getComputedStyle(node)
            return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity || '1') > 0
          })
          .map(node => {
            const rect = node.getBoundingClientRect()
            return {
              id: node.id,
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            }
          })
        return { overflow, horizontalScrollers, navButtons }
      }),
    )
    assert.isAtMost(measured.overflow, 0, `${where}: horizontal overflow (${measured.overflow} px)`)
    assert.deepStrictEqual(measured.horizontalScrollers, [], `${where}: unexpected horizontal scrollers`)
    for (const button of measured.navButtons) {
      if (button.width === 0 && button.height === 0) continue
      assert.isAtLeast(button.width, 44, `${where}: #${button.id} width ${button.width} < 44`)
      assert.isAtLeast(button.height, 44, `${where}: #${button.id} height ${button.height} < 44`)
    }
  })

describe('Native mobile Zen polish', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'renders the floating bottom dock, detached compose button, clean thread header/composer, and model picker sheet on 390x844',
      () =>
        Effect.gen(function* () {
          const { openAt, pageErrors } = yield* openSession(
            JSON.stringify([
              {
                text: [
                  'Cart tax summary\n\nEach line already included its tax, so the subtotal was taxed twice.\n\n- Updated `cartTotal` to sum net prices before calling `taxOf(net)`.\n- Verified 14 unit tests pass.',
                ],
              },
            ]),
          )

          const page = yield* openAt(phoneDark, '/')
          yield* seeVisible(page, '#phone-nav', 20_000)
          yield* seeVisible(page, '#message-draft', 20_000)
          yield* assertNoOverflowAndTouchTargets(page, 'new thread dark')
          yield* captureIfRequested(page, '02-phone-new-thread-dark.png')

          // Project picker drawer: tapping a button outside the drawer closes it first without activating
          // that underlying button, and swiping down on the drawer also closes it cleanly.
          const folderChip = page.locator('[data-project-chip]').first()
          if ((yield* Effect.promise(() => folderChip.count())) > 0) {
            const projectPopup = page.locator('[data-project-picker="choose"]').first()
            yield* Effect.promise(async () => {
              await folderChip.tap()
              await projectPopup.waitFor({ state: 'visible', timeout: 10_000 })
              // Tap directly over the header's ⋯ button above the drawer: must close the drawer
              // without opening the ⋯ menu underneath.
              const headerMore = page.locator('button[aria-haspopup="menu"]').first()
              const headerMoreBox = await headerMore.boundingBox()
              if (headerMoreBox === null) throw new Error('header ⋯ button has no bounding box')
              await page.touchscreen.tap(Math.round(headerMoreBox.x + headerMoreBox.width / 2), Math.round(headerMoreBox.y + headerMoreBox.height / 2))
              await projectPopup.waitFor({ state: 'hidden', timeout: 10_000 })
              const menuExpanded = await headerMore.getAttribute('aria-expanded')
              assert.notStrictEqual(menuExpanded, 'true', 'tapping outside a drawer must close it without triggering the button underneath')
              // Re-open and swipe down on the drawer to dismiss it.
              await folderChip.tap()
              await projectPopup.waitFor({ state: 'visible', timeout: 10_000 })
              const box = await projectPopup.boundingBox()
              if (box === null) throw new Error('project picker popup has no bounding box')
              const cdp = await page.context().newCDPSession(page)
              const startX = Math.round(box.x + box.width / 2)
              const startY = Math.round(box.y + 12)
              await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: startX, y: startY }] })
              for (const dy of [20, 50, 90, 130]) {
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: startX, y: startY + dy }] })
              }
              await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
              await projectPopup.waitFor({ state: 'hidden', timeout: 10_000 })
            })
          }

          yield* Effect.promise(async () => {
            await page.locator('#message-draft').fill('The cart total is too high, I think tax is added twice, can you check?')
            await page.locator('#message-draft').press('Enter')
            await page.getByText('Cart tax summary').filter({ visible: true }).first().waitFor({ timeout: 30_000 })
            await page.locator('#message-draft').blur()
          })
          yield* assertNoOverflowAndTouchTargets(page, 'thread chat dark')
          yield* captureIfRequested(page, '03-phone-chat-dark.png')

          // Open model picker bottom sheet from the composer chip if present.
          const pickerBtn = page.locator('[aria-controls="model-picker"]').first()
          if ((yield* Effect.promise(() => pickerBtn.count())) > 0) {
            yield* Effect.promise(async () => {
              await pickerBtn.tap()
              await page.locator('#model-picker').waitFor({ state: 'visible', timeout: 10_000 })
            })
            yield* captureIfRequested(page, '05-phone-model-picker-dark.png')
            yield* Effect.promise(async () => {
              await page.keyboard.press('Escape')
              await page.locator('#model-picker').waitFor({ state: 'hidden', timeout: 10_000 })
            })
          }

          // Switch to Threads list view to capture the floating dock + detached compose button.
          yield* Effect.promise(async () => {
            await page.locator('#phone-nav-threads').tap()
            await page.locator('#phone-nav-threads[aria-current="page"]').waitFor({ timeout: 10_000 })
            await page.locator('#phone-nav-new').waitFor({ state: 'visible', timeout: 10_000 })
            await page.getByText('The cart total is too high').first().waitFor({ state: 'visible', timeout: 10_000 })
          })
          yield* assertNoOverflowAndTouchTargets(page, 'threads list dark')
          yield* captureIfRequested(page, '01-phone-threads-dark.png')

          // Open a second main-area panel (Terminal via Search) so the More sheet renders the Open section above Pinned,
          // then verify Open rows (with close buttons) align with chevron menu rows.
          yield* Effect.promise(async () => {
            await page.locator('#phone-nav-search').tap()
            await page.locator('#palette-input').waitFor({ state: 'visible', timeout: 10_000 })
            await page.locator('#palette-input').fill('Open Terminal')
            await page.locator('#palette-list [data-active="true"]', { hasText: 'Terminal' }).waitFor({ state: 'visible', timeout: 5_000 })
            await page.locator('#palette-input').press('Enter')
            await page.locator('#palette-input').waitFor({ state: 'hidden', timeout: 10_000 })
            await page.locator('#open-sidebar').tap()
            await page.locator('#sidebar [data-wb-tab-list-item]').first().waitFor({ state: 'visible', timeout: 10_000 })
          })
          const moreAlignment = yield* Effect.promise(() =>
            page.evaluate(() => {
              const iconLeftOf = (selector: string) => {
                for (const el of document.querySelectorAll(`#sidebar ${selector} > span[aria-hidden="true"]:first-child`)) {
                  const rect = el.getBoundingClientRect()
                  if (rect.width > 0 && rect.height > 0) return Math.round(rect.left)
                }
                return null
              }
              return {
                openRow: iconLeftOf('[data-wb-tab-list-item]'),
                chevronRow: iconLeftOf('[role="menu"] > button:is([data-wb-rail-row], [data-wb-rail-add-kind])'),
              }
            }),
          )
          assert.isNotNull(moreAlignment.openRow, 'More sheet renders Open rows')
          assert.isNotNull(moreAlignment.chevronRow, 'More sheet renders chevron rows')
          assert.isAtMost(
            Math.abs((moreAlignment.openRow ?? 0) - (moreAlignment.chevronRow ?? 0)),
            1,
            `More sheet icon alignment mismatch: open=${moreAlignment.openRow}px vs chevron=${moreAlignment.chevronRow}px`,
          )
          yield* captureIfRequested(page, '06-phone-more-dark.png')
          yield* Effect.promise(async () => {
            await page.keyboard.press('Escape')
            await page.locator('#sidebar[role="dialog"]').waitFor({ state: 'hidden', timeout: 10_000 })
            await page.locator('#phone-nav-threads').tap()
            await page.locator('#phone-nav-threads[aria-current="page"]').waitFor({ timeout: 10_000 })
          })

          // Light scheme capture on the thread chat.
          yield* Effect.promise(async () => {
            await page.getByText('The cart total is too high').filter({ visible: true }).first().tap()
            await page.getByText('Cart tax summary').filter({ visible: true }).first().waitFor({ timeout: 15_000 })
          })
          const currentUrl = new URL(page.url())
          const lightPage = yield* openAt(phoneLight, `${currentUrl.pathname}${currentUrl.search}`)
          yield* seeVisible(lightPage, '#phone-nav', 20_000)
          yield* Effect.promise(() => lightPage.getByText('Cart tax summary').filter({ visible: true }).first().waitFor({ timeout: 15_000 }))
          yield* assertNoOverflowAndTouchTargets(lightPage, 'thread light')
          yield* captureIfRequested(lightPage, '04-phone-chat-light.png')

          assert.deepStrictEqual(pageErrors, [], 'no page errors')
          yield* Effect.promise(() => lightPage.close())
          yield* Effect.promise(() => page.close())
        }).pipe(Effect.scoped),
      90_000,
    )
  })
})
