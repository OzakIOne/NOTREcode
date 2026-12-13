import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { Page } from '@playwright/test'
import { openSession, openSettings, platform, seeAttached, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * Settings' header (`QA web 2026-11-29`, findings 1): the dialog's own close button is painted in the panel's corner by
 * the `Dialog` recipe (`position: absolute`), and the `Expand` / `Open as tab` row was right-aligned to the panel's
 * content edge underneath it. Measured on the running page at 1280 the close covered 14 px of `Open as tab`; at 390 it
 * covered 41 of its 44 px, so the control a person taps closed the dialog instead of moving Settings into the layout.
 *
 * The check is geometry, not a class name: the three controls must not overlap, and the one under the pointer must be the
 * one a person aimed at.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

interface Box {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

/** A control's box, and what a tap at its centre reaches: the topmost element there. */
const header = (page: Page, selector: string) =>
  Effect.promise(() =>
    page.evaluate((query: string) => {
      const box = (element: Element) => {
        const rect = element.getBoundingClientRect()
        return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
      }
      const target = document.querySelector(query)
      if (target === null) return null
      const own = box(target)
      const hit = document.elementFromPoint((own.left + own.right) / 2, (own.top + own.bottom) / 2)
      return { box: own, reached: hit !== null && target.contains(hit) }
    }, selector),
  )

const closeBox = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const close = [...document.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === 'Close settings')
      if (close === undefined) return null
      const rect = close.getBoundingClientRect()
      return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
    }),
  )

/** Waits for the section list's first row to be drawn: the list is a lazy child, so a shot taken on attach is blank. */
const seeSectionRow = (page: Page) =>
  Effect.promise(() => page.locator('#settings-sections-island [role="tab"]').first().waitFor({ state: 'visible', timeout: 30_000 }))

const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

/**
 * The dialog box a person and an assistive tool see: the `role="dialog"` popup's rectangle, and the rectangles of what it
 * must hold — its title and the section part the phone shows (the full-screen list, `#settings-sections-island`).
 */
const dialogBox = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const rect = (element: Element | null) => {
        if (element === null) return null
        const own = element.getBoundingClientRect()
        return { left: own.left, top: own.top, right: own.right, bottom: own.bottom, width: own.width, height: own.height }
      }
      return {
        dialog: rect(document.querySelector('[role="dialog"][aria-modal="true"]')),
        title: rect(document.querySelector('#settings-title')),
        shown: rect(document.querySelector('#settings-sections-island')),
      }
    }),
  )

/** Two frames of the page's own clock: the layout a tap caused is what the next measurement reads. */
const settle = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(
      () =>
        new Promise<void>(resolve => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        }),
    ),
  )

/** `inner` sits inside `outer`, allowing a pixel of rounding on each edge. */
const holds = (outer: Box, inner: Box) =>
  inner.left >= outer.left - 1 && inner.top >= outer.top - 1 && inner.right <= outer.right + 1 && inner.bottom <= outer.bottom + 1

describe('Settings’ header', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    for (const viewport of viewports)
      it.effect(
        `keeps Expand, Open as tab and Close apart at ${viewport.width}px, and reaches the one aimed at`,
        () =>
          Effect.gen(function* () {
            const { open, pageErrors, paths } = yield* openSession('[]')
            const page = yield* open(viewport)
            yield* openSettings(page, viewport)
            yield* seeAttached(page, '#settings-as-tab')
            yield* seeSectionRow(page)
            yield* paths.shoot(page, `settings-${viewport.name}-01-dialog.png`)

            const expand = yield* header(page, '#settings-expand')
            const tab = yield* header(page, '#settings-as-tab')
            const close = yield* closeBox(page)
            assert.isNotNull(expand, 'Expand is drawn')
            assert.isNotNull(tab, 'Open as tab is drawn')
            assert.isNotNull(close, 'Close settings is drawn')
            if (expand === null || tab === null || close === null) return

            assert.isFalse(overlaps(tab.box, close), `Open as tab (${JSON.stringify(tab.box)}) does not sit under Close (${JSON.stringify(close)})`)
            assert.isFalse(overlaps(expand.box, close), 'Expand does not sit under Close')
            assert.isFalse(overlaps(expand.box, tab.box), 'Expand and Open as tab are side by side')
            assert.isTrue(tab.reached, 'a tap at the middle of Open as tab lands on Open as tab')
            assert.isTrue(expand.reached, 'a tap at the middle of Expand lands on Expand')
            assert.deepEqual(pageErrors, [])
          }),
        { timeout: 120_000 },
      )
  })
})

/**
 * `QA web 2026-12-01`, finding 7: the phone sheet (`position: fixed`, `inset: 0`, `height: 100dvh`) was drawn from
 * the dialog's own padding box while the popup itself stayed a centred card, so the box a person and an assistive tool
 * read as the dialog measured 50 px tall at 390 and 1 270 px of content scrolled in a child. A dialog is the box that
 * holds its content: on a phone the popup is the full-screen sheet, and the sheet fills it.
 */
describe('Settings’ dialog box', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    for (const viewport of viewports)
      it.effect(
        `holds its title and the shown part of Settings at ${viewport.width}px, and covers a phone's screen`,
        () =>
          Effect.gen(function* () {
            const { open, pageErrors, paths } = yield* openSession('[]')
            const page = yield* open(viewport)
            yield* openSettings(page, viewport)
            yield* seeAttached(page, '#settings-sections-island')
            // The list arrives with its rows: measuring before them would pass on a zero-height host.
            yield* seeVisible(page, '#settings-sections-island [role="tab"] >> nth=0')
            yield* paths.shoot(page, `settings-dialog-${viewport.name}.png`)

            const box = yield* dialogBox(page)
            assert.isNotNull(box.dialog, 'the dialog is drawn')
            assert.isNotNull(box.title, 'the title is drawn')
            assert.isNotNull(box.shown, 'the shown part of Settings is drawn')
            if (box.dialog === null || box.title === null || box.shown === null) return

            assert.isTrue(holds(box.dialog, box.title), `the dialog (${JSON.stringify(box.dialog)}) holds its title (${JSON.stringify(box.title)})`)
            assert.isTrue(holds(box.dialog, box.shown), `the dialog (${JSON.stringify(box.dialog)}) holds the shown part (${JSON.stringify(box.shown)})`)
            if (viewport.width >= 768) return
            assert.isAtMost(Math.abs(box.dialog.top), 1, `the dialog starts at the top of the screen, not at ${box.dialog.top}`)
            assert.isAtLeast(box.dialog.height, 800, `the dialog is the whole screen tall, not ${box.dialog.height}`)

            // Expand has nothing left to grow into on a phone: it stays the sheet, so the control never shrinks the
            // dialog a person is reading.
            yield* Effect.promise(() => page.locator('#settings-expand').click())
            yield* seeAttached(page, '[data-settings-expanded="true"]')
            yield* settle(page)
            const expanded = yield* dialogBox(page)
            assert.isNotNull(expanded.dialog, 'the expanded dialog is drawn')
            if (expanded.dialog === null) return
            assert.isAtMost(Math.abs(expanded.dialog.top), 1, `the expanded dialog starts at the top, not at ${expanded.dialog.top}`)
            assert.isAtMost(
              Math.abs(expanded.dialog.height - box.dialog.height),
              1,
              `Expand leaves the phone dialog the sheet it was (${expanded.dialog.height} px, not ${box.dialog.height})`,
            )
            yield* paths.shoot(page, `settings-dialog-${viewport.name}-expanded.png`)
            assert.deepEqual(pageErrors, [])
          }),
        { timeout: 120_000 },
      )
  })
})
