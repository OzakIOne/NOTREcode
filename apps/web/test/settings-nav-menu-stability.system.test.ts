import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem } from 'effect'
import { openSession, openSettings, platform, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * PP2 (owner round 14 image 3): opening a settings row's ⋯ moved the row a few px.
 *
 * The list draws the popup inside its scrolling box, so opening it also changed what the list scrolls and how far: the
 * menu's own height joined the list's scrollable area, a bar/anchoring shift moved every row a few px under the pointer, and
 * at the list's last rows the popup was cut off by the scroll box. A menu must not lay the list out. The check is geometry,
 * not a class name: the row's box and the list's scrollable height are the same before, while and after the menu opens, and
 * the popup itself is on screen (a point inside it hits it, not a row drawn over it).
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

/** The list's own island: the dialog's sections and a Settings tab's carry the same ids, and the island holds one. */
const panel = '#settings-sections-island'

/** A row and its ⋯ as drawn: the row's `tab` box and its wrapper's box, the list's scroll, the popup's box. */
interface Boxes {
  readonly tab: string
  readonly row: string
  readonly scrollTop: number
  readonly scrollHeight: number
  readonly menu: string
  /** A point inside the popup lands on the popup, not on something drawn over it (`false`: clipped or covered). */
  readonly menuOnScreen: boolean
}

const boxes = (page: Page, section: string) =>
  Effect.promise(() =>
    page.evaluate(
      ({ panel: root, value }) => {
        const box = (element: Element | null) => {
          if (element === null) return ''
          const rect = element.getBoundingClientRect()
          return [rect.x, rect.y, rect.width, rect.height].map(each => each.toFixed(1)).join(',')
        }
        const tab = document.querySelector(`${root} [data-settings-section="${value}"]`)
        const row = tab?.parentElement ?? null
        // The list's own scroll box: the nearest ancestor that scrolls.
        let scroller: Element | null = tab?.parentElement ?? null
        while (scroller !== null && !['auto', 'scroll'].includes(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement
        const menu = document.querySelector(`${root} [data-settings-menu="${value}"]`)
        const at = menu?.getBoundingClientRect()
        const hit = at === undefined ? null : document.elementFromPoint(at.left + 8, at.top + 8)
        const measured: Boxes = {
          tab: box(tab),
          row: box(row),
          scrollTop: scroller?.scrollTop ?? -1,
          scrollHeight: scroller?.scrollHeight ?? -1,
          menu: box(menu),
          menuOnScreen: hit !== null && menu !== null && (hit === menu || menu.contains(hit)),
        }
        return measured
      },
      { panel, value: section },
    ),
  )

/** Two frames: the list has laid out and painted the menu before the box is read again. */
const settle = (page: Page) => Effect.promise(() => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(0))))))

describe('Settings nav row and its ⋯ menu', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    for (const viewport of viewports)
      it.effect(
        `keeps the row's box and the list's scroll while its ⋯ menu opens and closes at ${viewport.width}px`,
        () =>
          Effect.gen(function* () {
            const { paths, open, pageErrors } = yield* openSession('[]')
            if (globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1')
              yield* (yield* FileSystem.FileSystem).makeDirectory(`${paths.artifacts}/polish/pp2-menu`, { recursive: true })
            const page = yield* open(viewport)
            yield* openSettings(page, viewport)
            yield* seeVisible(page, `${panel} [data-settings-section="general"]`, 30_000)

            // The list's last row: the menu has no room under it, where a popup in the list's flow is clipped and grows it.
            const section = yield* Effect.promise(() =>
              page.evaluate(root => {
                const rows = [...document.querySelectorAll(`${root} [data-settings-section]`)]
                return rows.at(-1)?.getAttribute('data-settings-section') ?? ''
              }, panel),
            )
            assert.notStrictEqual(section, '', 'the list draws its rows')
            const row = `${panel} [data-settings-section="${section}"]`
            const more = `${panel} [data-settings-more="${section}"]`
            const menu = `${panel} [data-settings-menu="${section}"]`
            yield* Effect.promise(() => page.locator(row).scrollIntoViewIfNeeded())
            yield* Effect.promise(() => page.locator(row).hover())
            yield* settle(page)
            const before = yield* boxes(page, section)

            yield* Effect.promise(() => page.locator(more).click())
            yield* seeVisible(page, menu)
            yield* settle(page)
            const opened = yield* boxes(page, section)
            yield* paths.shoot(page, `polish/pp2-menu/settings-row-menu-${viewport.name}.png`)

            // A press outside the menu closes it: the layer over the list takes the press, and the row stays under it.
            const pressed = yield* Effect.promise(() =>
              page.locator(row).evaluate(element => {
                const rect = element.getBoundingClientRect()
                return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
              }),
            )
            yield* Effect.promise(() => page.mouse.click(pressed.x, pressed.y))
            // The frame the menu lived in draws again: wait for the redrawn row, then read its box.
            yield* Effect.promise(async () => {
              await page.locator(menu).waitFor({ state: 'detached' })
              await page.locator(row).waitFor({ state: 'visible', timeout: 20_000 })
            })
            yield* settle(page)
            const after = yield* boxes(page, section)

            assert.notStrictEqual(opened.menu, '', 'the menu is drawn while it is open')
            assert.isTrue(opened.menuOnScreen, `the popup is drawn where a person sees it (${opened.menu})`)
            assert.strictEqual(opened.tab, before.tab, `the row stays put while its menu opens (${before.tab} → ${opened.tab})`)
            assert.strictEqual(opened.row, before.row, `the row's wrapper does not grow (${before.row} → ${opened.row})`)
            assert.strictEqual(
              opened.scrollHeight,
              before.scrollHeight,
              `the menu adds nothing to the list's scroll (${before.scrollHeight} → ${opened.scrollHeight})`,
            )
            assert.strictEqual(opened.scrollTop, before.scrollTop, 'opening the menu does not scroll the list')
            assert.strictEqual(after.tab, before.tab, `the row stays put after the menu closes (${before.tab} → ${after.tab})`)
            assert.strictEqual(after.row, before.row, `the row's wrapper keeps its box (${before.row} → ${after.row})`)
            assert.strictEqual(after.scrollHeight, before.scrollHeight, 'closing the menu leaves the list where it was')
            assert.deepStrictEqual(pageErrors, [])
          }).pipe(Effect.scoped),
        // Boots the dev server (Vite + the runtime) and Chromium, then opens the Settings dialog.
        180_000,
      )
  })
})
