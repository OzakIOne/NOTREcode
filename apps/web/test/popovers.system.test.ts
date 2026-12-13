import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, platform, seeAttached, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * Owner round 17 (items 3, 5, 7): every popover on the composer keeps one contract, Radix's and DSH's. It hangs from its
 * trigger, its search (if any) has the focus, a press on the trigger closes it again, a press outside or Escape closes
 * it and gives the focus back to the trigger, opening it moves nothing on the page, and a menu shrinks and scrolls when
 * the window leaves little room. Screenshots under `apps/web/artifacts/popovers-r17/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
/** A laptop window with little room above the composer. */
const short: Viewport = { name: 'desktop', width: 1040, height: 568 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

const box = (page: Page, selector: string) =>
  Effect.promise(() => page.locator(selector).first().boundingBox()).pipe(
    Effect.flatMap(found => (found === null ? Effect.die(new Error(`${selector} is not drawn`)) : Effect.succeed(found))),
  )

/** The focus is back on `selector`, the trigger a closed popover returns it to. */
const seeFocusOn = (page: Page, selector: string, step: string) =>
  Effect.tryPromise(() => page.waitForFunction(found => document.activeElement?.matches(found) === true, selector, { timeout: 5_000 })).pipe(
    Effect.catch(() => Effect.die(new Error(`${step}: the focus is not on ${selector}`))),
  )
/** Closed: the kit keeps a closed popup drawn but hidden, an island leaves the page. */
const seeHidden = (page: Page, selector: string, step: string) =>
  Effect.tryPromise(() => page.locator(selector).waitFor({ state: 'hidden', timeout: 5_000 })).pipe(
    Effect.catch(() => Effect.die(new Error(`${step}: ${selector} stays open`))),
  )
/** A person's press where the control is drawn, whatever layer an open popover put over the page. */
const clickAt = (page: Page, selector: string) =>
  Effect.flatMap(box(page, selector), at => Effect.promise(() => page.mouse.click(at.x + at.width / 2, at.y + at.height / 2)))
/** The popup took the focus: its first row or its search, as a person tabbing in would land (WAI-ARIA menu button). */
const seeFocusIn = (page: Page, selector: string, step: string) =>
  Effect.tryPromise(() => page.waitForFunction(found => document.activeElement?.closest(found) != null, selector, { timeout: 5_000 })).pipe(
    Effect.catch(() => Effect.die(new Error(`${step}: the focus is not in ${selector}`))),
  )
/** A press on the empty page, away from every control. */
const pressOutside = (page: Page) => Effect.promise(() => page.mouse.click(page.viewportSize()!.width / 2, 120))

describe('web: one popover contract', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the machine menu hangs from its chip, takes the focus, and closes on the chip, Escape or a press outside',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors, paths } = yield* openSession(JSON.stringify([{ text: ['Done.'] }]))
          const page = yield* open(desktop)
          // This machine: the menu opens against its chip, not the window's corner (r17-img1).
          const host = '[data-part="start-bar-row"] button[data-start-host]'
          yield* seeVisible(page, host, 15_000)
          yield* clickAt(page, host)
          yield* seeVisible(page, '#thread-start-host-popup')
          yield* seeFocusIn(page, '#thread-start-host-popup', 'the menu opens')
          const chip = yield* box(page, host)
          const menu = yield* box(page, '#thread-start-host-popup')
          assert.isAtMost(Math.abs(menu.y + menu.height - chip.y), 12, `the menu sits on the chip (${menu.y + menu.height} vs ${chip.y})`)
          assert.isAtMost(Math.abs(menu.x - chip.x), 12, `the menu starts at the chip (${menu.x} vs ${chip.x})`)
          yield* paths.shoot(page, 'popovers-r17/desktop-01-host-menu.png')
          yield* clickAt(page, host)
          yield* seeHidden(page, '#thread-start-host-popup', 'the chip closes the menu')
          yield* clickAt(page, host)
          yield* seeFocusIn(page, '#thread-start-host-popup', 'the menu opens again')
          yield* Effect.promise(() => page.keyboard.press('Escape'))
          yield* seeHidden(page, '#thread-start-host-popup', 'Escape closes the menu')
          yield* seeFocusOn(page, host, 'Escape gives the focus back to the chip')
          yield* clickAt(page, host)
          yield* seeFocusIn(page, '#thread-start-host-popup', 'the menu opens a third time')
          yield* pressOutside(page)
          yield* seeHidden(page, '#thread-start-host-popup', 'a press outside closes the menu')

          // A phone's menu is a bottom sheet with 44 px rows.
          const small = yield* open(phone)
          yield* seeVisible(small, host, 15_000)
          yield* clickAt(small, host)
          yield* seeVisible(small, '#thread-start-host-popup')
          const sheet = yield* box(small, '#thread-start-host-popup')
          assert.isAtMost(Math.abs(sheet.y + sheet.height - phone.height), 1, `the sheet sits on the bottom edge (${sheet.y + sheet.height})`)
          assert.isAtLeast((yield* box(small, '[data-host-option]')).height, 44, 'a row is a touch target')
          yield* paths.shoot(small, 'popovers-r17/phone-01-host-menu.png')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium.
      90_000,
    )

    it.effect(
      'the model picker focuses its search, moves nothing, and closes on its chip, a press outside or Escape',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors, paths } = yield* openSession(JSON.stringify([{ text: ['Done.'] }]))
          const page = yield* open(desktop)
          // The chip and the card stay where they were (r17-img3, r17-img4); the page's own late loads may still move
          // the row down, so the check is across the row.
          // A fresh page settles on its composer: the onboarding card shows only while no account can run a turn, and
          // the scripted model this session runs is an account (since the offline demo model became test-only).
          yield* seeVisible(page, '#model-chip', 15_000)
          yield* seeVisible(page, '[data-part="composer-card"]')
          const chipBefore = yield* box(page, '#model-chip')
          const cardBefore = yield* box(page, '[data-part="composer-card"]')
          yield* clickAt(page, '#model-chip')
          yield* seeVisible(page, '#model-picker')
          yield* seeFocusOn(page, '#picker-search', 'the search has the focus')
          const chipAfter = yield* box(page, '#model-chip')
          assert.deepStrictEqual([chipAfter.x, chipAfter.width], [chipBefore.x, chipBefore.width], 'opening the picker moves no chip')
          const cardAfter = yield* box(page, '[data-part="composer-card"]')
          assert.deepStrictEqual(
            [cardAfter.x, cardAfter.width, cardAfter.height],
            [cardBefore.x, cardBefore.width, cardBefore.height],
            'opening the picker moves no card',
          )
          yield* paths.shoot(page, 'popovers-r17/desktop-02-picker.png')
          // A press on the chip closes it (r17-img5), as does one outside; Escape gives the focus back to the chip.
          yield* clickAt(page, '#model-chip')
          yield* seeHidden(page, '#model-picker', 'the chip closes the picker')
          yield* clickAt(page, '#model-chip')
          yield* seeFocusIn(page, '#model-picker', 'the picker opens again')
          yield* pressOutside(page)
          yield* seeHidden(page, '#model-picker', 'a press outside closes the picker')
          yield* clickAt(page, '#model-chip')
          yield* seeFocusIn(page, '#model-picker', 'the picker opens a third time')
          yield* Effect.promise(() => page.keyboard.press('Escape'))
          yield* seeHidden(page, '#model-picker', 'Escape closes the picker')
          yield* seeFocusOn(page, '#model-chip', 'Escape gives the focus back to the chip')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium.
      90_000,
    )

    it.effect(
      'the composer menu keeps the conversation in sight on a short window and scrolls its rows; a phone keeps it above the field',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors, paths } = yield* openSession(JSON.stringify([{ text: ['Done.'] }]))
          for (const viewport of [short, phone]) {
            const page = yield* open(viewport)
            const field = '[data-part="composer-card"] [contenteditable], [data-part="composer-card"] textarea'
            yield* seeVisible(page, field, 15_000)
            yield* clickAt(page, field)
            yield* Effect.promise(() => page.keyboard.type('/'))
            yield* seeAttached(page, '#mentions [data-mention] >> nth=0')
            const menu = yield* box(page, '#mentions')
            const card = yield* box(page, '[data-part="composer-card"]')
            assert.isAtMost(menu.y + menu.height, card.y + 1, 'the menu sits above the card')
            assert.isAtMost(menu.height, viewport.height / 2 + 1, `the menu takes at most half the window (${menu.height} of ${viewport.height})`)
            // However many rows (a home with its skills lists dozens), they scroll inside at most half the window.
            const cap = yield* Effect.promise(() =>
              page.evaluate(() => {
                const list = document.getElementById('mentions')
                return list === null ? Number.NaN : Number.parseFloat(globalThis.getComputedStyle(list).maxHeight)
              }),
            )
            assert.isAtMost(cap, viewport.height / 2 + 1, `the menu's rows scroll past half the window (${cap} of ${viewport.height})`)
            yield* paths.shoot(page, `popovers-r17/${viewport.name}-03-composer-menu.png`)
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, two viewports.
      90_000,
    )
  })
})
