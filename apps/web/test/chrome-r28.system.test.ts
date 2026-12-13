import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, openSettings, platform, pressKey, seeVisible, type Viewport, waitStep } from '@notrecode/web-testing'

/**
 * Owner round 28 on the running page, at 1280 and 390 px:
 *
 * 1. #2 Settings › Plugins' filter bar: the two segmented switches drew as tall grey slabs, stretched to the height of
 *    the tag chips wrapping beside them. They keep their own height now, with the chips on a row under them.
 * 2. #4 a rail item's menu renames its panel kind: the rail draws the person's name.
 * 3. #8 the palette's This thread rows need the query's words: "settings" lists Open settings first.
 *
 * Red-first: before the change `#plugin-segments` did not exist and the origin switch measured 160 px high next to the
 * chips (r28-img2); the rail menu offered no Rename; "settings" put "This thread" first (r28-img7).
 */
const desktop: Viewport = { name: 'desktop-light', width: 1280, height: 800, colorScheme: 'light' }
const phone: Viewport = { name: 'phone-light', width: 390, height: 844, colorScheme: 'light', touch: true }

const ready = (page: Page) => Effect.promise(() => page.locator('#thread-view [data-wb-root]:not([data-wb-loading])').waitFor({ timeout: 0 }))

const box = (page: Page, selector: string) =>
  Effect.promise(async () => {
    const found = await page.locator(selector).first().boundingBox()
    assert.isNotNull(found, selector)
    return found ?? { x: 0, y: 0, width: 0, height: 0 }
  })

/** Settings › Plugins with its filters drawn; asserts the bar's shape. */
const pluginFilters = (page: Page, viewport: Viewport) =>
  Effect.gen(function* () {
    yield* openSettings(page, viewport)
    yield* Effect.promise(() => page.getByRole('tab', { name: 'Plugins', exact: true }).click())
    yield* waitStep({ page, step: 'see the plugin tags', locator: page.locator('#plugin-tags button').first() })
    const origin = yield* box(page, '#plugin-segments [aria-label="Where plugins come from"]')
    const status = yield* box(page, '#plugin-segments [aria-label="Plugin status"]')
    const tags = yield* box(page, '#plugin-tags')
    const limit = viewport.touch === true ? 52 : 40
    assert.isAtMost(Math.round(origin.height), limit, 'the origin switch keeps its own height')
    assert.isAtMost(Math.round(status.height), limit, 'the status switch keeps its own height')
    assert.isAtLeast(Math.round(tags.y), Math.round(Math.max(origin.y + origin.height, status.y + status.height)), 'the tags sit under the switches')
  })

/** ⌘K, then "settings": the first row is Open settings, and no This thread row is listed for it. */
const paletteFor = (page: Page) =>
  Effect.gen(function* () {
    yield* pressKey(page, 'Escape')
    yield* pressKey(page, 'ControlOrMeta+k')
    yield* seeVisible(page, '#palette-input', 10_000)
    yield* Effect.promise(() => page.locator('#palette-input').fill('settings'))
    yield* waitStep({ page, step: 'see Open settings', locator: page.getByRole('option').filter({ hasText: 'Open settings' }).first() })
    const first = yield* Effect.promise(() => page.getByRole('option').first().innerText())
    assert.include(first, 'Open settings')
    assert.strictEqual(yield* Effect.promise(() => page.getByText('This thread', { exact: true }).count()), 0)
  })

describe('owner round 28 chrome', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the plugins filter bar keeps compact switches over a chip row, a rail item renames its panel, and the palette matches its query',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([]))
          const wide = yield* open(desktop)
          yield* ready(wide)

          const usage = wide.locator('[data-wb-rail-item]', { hasText: 'Usage' }).first()
          yield* waitStep({ page: wide, step: 'see the Usage rail item', locator: usage })
          yield* Effect.promise(() => usage.click({ button: 'right' }))
          yield* waitStep({ page: wide, step: 'see Rename', locator: wide.locator('[data-tab-menu-item="rename"]') })
          yield* Effect.promise(() => wide.locator('[data-tab-menu-item="rename"]').click())
          const field = wide.locator('[data-tab-title-input]')
          yield* waitStep({ page: wide, step: 'see the title field', locator: field })
          yield* Effect.promise(() => field.fill('Spend'))
          yield* Effect.promise(() => field.press('Enter'))
          yield* waitStep({ page: wide, step: 'see the rail draw the new name', locator: wide.locator('[data-wb-rail-item]', { hasText: 'Spend' }).first() })
          yield* paths.shoot(wide, 'chrome-r28-01-rail-desktop.png')

          yield* pluginFilters(wide, desktop)
          yield* paths.shoot(wide, 'chrome-r28-02-plugins-desktop.png')
          yield* paletteFor(wide)
          yield* paths.shoot(wide, 'chrome-r28-03-palette-desktop.png')
          yield* Effect.promise(() => wide.close())

          const narrow = yield* open(phone)
          yield* ready(narrow)
          yield* pluginFilters(narrow, phone)
          yield* paths.shoot(narrow, 'chrome-r28-04-plugins-phone.png')
          yield* paletteFor(narrow)
          yield* paths.shoot(narrow, 'chrome-r28-05-palette-phone.png')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
          yield* Effect.promise(() => narrow.close())
        }),
      // Justified: one dev process and Chromium, two viewports, Settings and the palette on each.
      120_000,
    )
  })
})
