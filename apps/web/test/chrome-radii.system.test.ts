import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import {
  fill,
  openSession,
  openSettings,
  openThreads,
  platform,
  press,
  pressKey,
  seeAttached,
  seeText,
  seeVisible,
  type Viewport,
} from '@notrecode/web-testing'

/**
 * Owner round 11: "border radius too big in many places vs dshfiles: looks AI-generated", then 2026-12-11: "that border
 * radius really looks cheap". The scale is flat (3 rows and chips, 4 controls, 6 popovers, menus and dialogs at most,
 * sections and lists square), so the six shared
 * surfaces below follow from the tokens. The test reads the radii the page computed and, with `NOTRECODE_SCREENSHOTS=1`,
 * keeps each surface under `artifacts/chrome/` (the `radii-before-*` files are the same surfaces before the change).
 */
const desktop: Viewport = { name: 'desktop', width: 1280, height: 800, colorScheme: 'light' }
const phone: Viewport = { name: 'phone', width: 390, height: 844, colorScheme: 'light', touch: true }
const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

/** Every visible element's top-left radius, but the round ones (dots, avatars, badges) a pill or circle draws. */
const squareishRadii = (page: Page) =>
  Effect.promise(() =>
    page.locator('body *:visible').evaluateAll(all =>
      all.flatMap(element => {
        const box = element.getBoundingClientRect()
        const radius = Number.parseFloat(getComputedStyle(element).borderTopLeftRadius)
        return radius > 0 && radius < Math.min(box.width, box.height) / 2 ? [{ radius, tag: element.tagName, id: element.id }] : []
      }),
    ),
  )

const paletteRow = (page: Page, query: string, value: string) =>
  Effect.gen(function* () {
    yield* pressKey(page, `${modKey}+k`)
    yield* seeVisible(page, '#palette-input', 20_000)
    yield* fill(page, '#palette-input', query)
    const row = page.locator(`#palette-list [data-value="${value}"]`).first()
    yield* Effect.promise(() => row.waitFor({ state: 'visible', timeout: 20_000 }))

    return row
  })

const noneRounderThanACard = (page: Page, surface: string) =>
  Effect.gen(function* () {
    const tooRound = (yield* squareishRadii(page)).filter(entry => entry.radius > 6)
    assert.deepStrictEqual(tooRound, [], `${surface}: nothing is drawn rounder than a popover`)
  })

describe('chrome: the radius scale', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws the thread, palette, settings, launcher, a menu and a panel on the small radius scale',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Noted.'] }, { text: ['Noted.'] }]))
          for (const viewport of [desktop, phone]) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `chrome/radii-${name}-${viewport.name}.png`)
            yield* seeAttached(page, '#connection[data-status="connected"]')
            yield* fill(page, '#message-draft', 'How round should a card be?')
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'Noted.')
            // The header's model chip is a plugin island: shoot once it drew, so the bar looks as a person sees it.
            yield* Effect.promise(() => page.locator('[data-route-chip]:visible, [data-route-sheet-trigger]:visible').first().waitFor({ timeout: 20_000 }))
            yield* shoot('1-thread')
            yield* noneRounderThanACard(page, 'thread')

            const row = yield* paletteRow(page, 'Open New tab', 'action:panel.open:launcher')
            yield* shoot('2-palette')
            yield* noneRounderThanACard(page, 'palette')
            yield* Effect.promise(() => row.click())
            yield* Effect.promise(() => page.locator('[data-launcher-view]:visible').first().waitFor({ state: 'visible', timeout: 60_000 }))
            yield* shoot('3-launcher')
            yield* noneRounderThanACard(page, 'launcher')

            const accounts = yield* paletteRow(page, 'AI accounts', 'action:panel.open:ai-accounts')
            yield* Effect.promise(() => accounts.click())
            yield* Effect.promise(() => page.locator('#palette-input').waitFor({ state: 'detached', timeout: 10_000 }))
            yield* shoot('4-panel')

            yield* openThreads(page, viewport)
            yield* Effect.promise(() => page.locator('#thread-filters:visible').click())
            yield* seeVisible(page, '#thread-filters-menu')
            yield* shoot('5-menu')
            yield* noneRounderThanACard(page, 'menu')
            yield* pressKey(page, 'Escape')

            yield* openSettings(page, viewport)
            yield* Effect.promise(() => page.getByRole('dialog').getByRole('tab').first().waitFor({ state: 'visible', timeout: 30_000 }))
            yield* shoot('6-settings')
            yield* noneRounderThanACard(page, 'settings')
            yield* pressKey(page, 'Escape')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // Justified: one dev process, one Chromium, two viewports each opening six surfaces.
      240_000,
    )
  })
})
