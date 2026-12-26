import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, platform, type Viewport, waitStep } from '@notrecode/web-testing'

/**
 * A phone's thread header keeps its title and its model chip readable, and a failed turn's line keeps its own space
 * above the composer card (QA 2026-11-28 item 4): the title truncated to a stub, the chip collapsed to a sliver.
 *
 * Red-first, measured on main at 390 px: the title was 96 px wide, the chip 44 px with a 6 px label inside it, and the
 * controls sat above the title rather than under it (chip y 57, title y 140). After the fix the title spans the first
 * row and the controls get the second. The failure-line gap is a guard rather than the reproduction: this scenario
 * measured 115 px on main, and the collision needs a long wrapped reason with nothing above it.
 */
const desktop: Viewport = { name: 'desktop-light', width: 1280, height: 800, colorScheme: 'light' }
const phone = { width: 390, height: 844 }

const ready = (page: Page) => waitStep({ page, step: 'the thread layout loaded', locator: page.locator('#thread-view [data-wb-root]:not([data-wb-loading])') })

const box = (page: Page, selector: string) =>
  Effect.promise(async () => {
    const found = await page.locator(selector).first().boundingBox()
    assert.isNotNull(found, `${selector} is drawn`)
    return found ?? { x: 0, y: 0, width: 0, height: 0 }
  })

interface ControlBox {
  readonly name: string
  readonly width: number
  readonly height: number
}

/** Every drawn control in a phone shell region, with its own box; filters what CSS hides (closed drawers, hidden slots). */
const measureControls = (page: Page, scope: string) =>
  Effect.promise(() =>
    page.evaluate(selector => {
      const root = document.querySelector(selector)
      const controls: Array<ControlBox> = []
      if (root === null) return { found: false, controls, overflow: 0 }
      const drawn = (element: Element) => {
        const bounds = element.getBoundingClientRect()
        const style = getComputedStyle(element)
        return bounds.width > 0 && bounds.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
      }
      for (const element of root.querySelectorAll('button, a[href], summary, input, select, [role="button"], [role="menuitem"], [role="menuitemcheckbox"]')) {
        if (!drawn(element)) continue
        const bounds = element.getBoundingClientRect()
        controls.push({
          name: (element.getAttribute('aria-label') ?? (element.textContent ?? '').trim().slice(0, 40)) || element.tagName,
          width: bounds.width,
          height: bounds.height,
        })
      }
      return { found: true, controls, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }
    }, scope),
  )

const assertTargets = (boxes: ReadonlyArray<ControlBox>, where: string) => {
  for (const control of boxes) {
    assert.isAtLeast(control.width, 44, `${where}: ${control.name} is ${control.width} px wide`)
    assert.isAtLeast(control.height, 44, `${where}: ${control.name} is ${control.height} px tall`)
  }
}

const headerMetrics = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const header = document.querySelector('header')
      const heading = header?.querySelector('#thread-title') ?? document.querySelector('#thread-title')
      const headingBox = heading?.getBoundingClientRect()
      const headerBox = header?.getBoundingClientRect()
      return {
        titleWidth: headingBox?.width ?? 0,
        headerHeight: headerBox?.height ?? 0,
        controls: [...(header?.querySelectorAll('button, a[href], [role="button"]') ?? [])].filter(element => {
          const bounds = element.getBoundingClientRect()
          return bounds.width > 0 && bounds.height > 0 && getComputedStyle(element).visibility !== 'hidden'
        }).length,
      }
    }),
  )

const sheetBox = (page: Page) =>
  Effect.promise(() =>
    page.locator('#sidebar').evaluate(node => {
      const bounds = node.getBoundingClientRect()
      return {
        top: bounds.top,
        height: bounds.height,
        width: bounds.width,
        scrollWidth: node.scrollWidth,
        clientWidth: node.clientWidth,
        overflowY: getComputedStyle(node).overflowY,
      }
    }),
  )

/** Every visible row of the More sheet by its label, and its visible group headings that have no rows under them. */
const sheetScan = (page: Page) =>
  Effect.promise(() =>
    page.locator('#sidebar').evaluate(node => {
      const drawn = (element: Element) => {
        const bounds = element.getBoundingClientRect()
        const style = getComputedStyle(element)
        return bounds.width > 0 && bounds.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
      }
      const rows = [...node.querySelectorAll('button, a[href], input, [role="menuitem"], [role="menuitemcheckbox"]')].filter(
        element => element.closest('[popover], [data-menu-popup]') === null && drawn(element),
      )
      const labels = rows.map(element => (element.getAttribute('aria-label') ?? element.textContent ?? '').trim()).filter(label => label !== '')
      const emptyHeadings: Array<string> = []
      for (const group of node.querySelectorAll('[data-sheet-group], [role="menu"]')) {
        if (!drawn(group)) continue
        const heading = group.querySelector(':scope > p')
        if (heading === null || !drawn(heading)) continue
        const groupRows = [...group.querySelectorAll('button, a[href], input, [role="menuitem"], [role="menuitemcheckbox"]')].filter(
          element => element.closest('[popover], [data-menu-popup]') === null && drawn(element),
        )
        if (groupRows.length === 0) emptyHeadings.push((heading.textContent ?? '').trim())
      }
      const head = node.firstElementChild
      const headStyle = head === null ? null : getComputedStyle(head)
      const headBounds = head?.getBoundingClientRect()
      const headColor = headStyle?.backgroundColor ?? ''
      const alphaOf = (color: string) => {
        if (color === 'transparent' || color === 'rgba(0, 0, 0, 0)') return 0
        const slash = /\/\s*([\d.]+%?)\s*\)$/.exec(color)?.[1]
        const comma = /^rgba\([^)]*,\s*([\d.]+%?)\s*\)$/.exec(color)?.[1]
        const raw = slash ?? comma
        if (raw === undefined) return 1
        return raw.endsWith('%') ? Number.parseFloat(raw) / 100 : Number.parseFloat(raw)
      }
      const alpha = alphaOf(headColor)
      return {
        labels,
        duplicates: labels.filter((label, index) => labels.indexOf(label) !== index),
        emptyHeadings,
        headSticky: headStyle?.position === 'sticky',
        headTop: headBounds?.top ?? 0,
        headOpaque: alpha === 1,
      }
    }),
  )

const type = (page: Page, text: string) =>
  Effect.promise(async () => {
    await page.locator('#message-draft').fill(text)
    await page.locator('#message-draft').press('Enter')
  })

describe('the thread header on a phone', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'keeps the title and the model chip readable, and gives a failed run its own row',
      () =>
        Effect.gen(function* () {
          // One scripted answer, then a provider failure: the second turn ends the run failed, with its reason drawn.
          const { paths, open, pageErrors, invoke } = yield* openSession(JSON.stringify([{ text: ['Done.'] }, { fail: 'server' }]))
          // Presence is off in the shipped profile (fdd717fa76f6); its chip is the action a phone header keeps pinned.
          yield* invoke('plugins.enable', { id: 'presence' })
          const page = yield* open(desktop)
          yield* ready(page)
          yield* type(page, 'A second thread with a title long enough to truncate')
          yield* Effect.promise(() => page.locator('[data-thread-panel]:not([data-thread-panel=""])').first().waitFor({ timeout: 30_000 }))
          yield* Effect.promise(() => page.getByText('Done.').filter({ visible: true }).first().waitFor({ timeout: 30_000 }))
          yield* paths.shoot(page, 'thread-header-01-desktop.png')
          yield* Effect.promise(async () => {
            await page.setViewportSize(phone)
            await page.locator('[data-wb-root][data-phone]').waitFor()
          })
          // A phone's header folds the plugins' actions into the thread's ⋯; only a pinned one (who is watching) stays.
          yield* waitStep({
            page,
            step: 'the thread header actions slot',
            locator: page.locator('header [data-wb-slot="thread.header.actions"]:not(:has([data-wb-body-loading]))').first(),
            state: 'attached',
          })
          // Settled: the account's mark drawn, and presence answered without the finished turn's agent (presence announces
          // the run's end, so the chip drops it within a second).
          for (const settled of ['header button[data-route-sheet-trigger]', 'header [data-presence="alone"]'])
            yield* waitStep({ page, step: `the header settled (${settled})`, locator: page.locator(settled), state: 'attached' })
          // Row one is the drawer button and the title: the title reads, and it is not a 90 px stub beside the controls.
          const title = yield* box(page, '#thread-title')
          // 160, not 200: Share and the account chip stay pinned on a phone (owner's call); the icon-only Share took it from 119 to 174 px.
          assert.isAtLeast(Math.round(title.width), 160, 'the phone title has the width to read')
          // Row two is the panel's controls: the model chip keeps a name in it instead of collapsing to a sliver.
          const chip = yield* box(page, '#model-chip')
          assert.isAtLeast(Math.round(chip.width), 88, 'the model chip keeps its label on a phone')
          const label = yield* box(page, '#model-chip [data-part="chip-label"]')
          assert.isAtLeast(Math.round(label.width), 40, 'the model name is drawn inside the chip')
          assert.isAtLeast(Math.round(chip.y), Math.round(title.y + title.height), 'the controls sit under the title, not beside it')
          yield* paths.shoot(page, 'thread-header-02-phone.png')

          // The usage ⓘ left the row (its 28 px are the name's): the composer's ⋯ carries the same toggle, and it turns the
          // meter line on over the card, so nothing a phone could do before is gone.
          yield* Effect.promise(() => page.locator('#composer-more').click())
          yield* Effect.promise(() => page.locator('[data-more-entry="page:usage"]').waitFor({ state: 'visible', timeout: 10_000 }))
          yield* Effect.promise(() => page.locator('[data-more-entry="page:usage"]').click())
          yield* Effect.promise(() => page.locator('[data-part="meter-line"]').waitFor({ state: 'visible', timeout: 10_000 }))
          yield* Effect.promise(() => page.locator('#composer-more').click())
          yield* Effect.promise(() => page.locator('[data-more-entry="page:usage"]').waitFor({ state: 'visible', timeout: 10_000 }))
          yield* Effect.promise(() => page.locator('[data-more-entry="page:usage"]').click())
          yield* Effect.promise(() => page.locator('[data-part="meter-line"]').waitFor({ state: 'hidden', timeout: 10_000 }))

          yield* type(page, 'A second message')
          yield* Effect.promise(() => page.locator('#run-reason').waitFor({ timeout: 30_000 }))
          const reason = yield* box(page, '#run-reason')
          const card = yield* box(page, '[data-part="composer-card"]')
          assert.isAtLeast(Math.round(card.y - (reason.y + reason.height)), 12, 'the failure line has its own row above the composer card')
          yield* paths.shoot(page, 'thread-header-03-phone-failed.png')

          // The Full phone shell: header title room and at most three controls, every header and bar control a 44 px
          // target, a full-height scrollable More sheet with the Zen row, and the thread kept across Zen and Full.
          const threadId = new URL(page.url()).searchParams.get('thread')
          assert.isNotNull(threadId, 'the open thread is in the address')
          const header = yield* headerMetrics(page)
          assert.isAtLeast(Math.round(header.titleWidth), 160, 'the phone title has room to read')
          assert.isAtMost(Math.round(header.headerHeight), 53, 'the phone header is one line')
          assert.isAtMost(header.controls, 3, 'the phone header keeps at most three controls')
          const headerControls = yield* measureControls(page, 'header')
          assert.isTrue(headerControls.found, 'the thread header is drawn')
          assertTargets(headerControls.controls, 'header')
          assert.isAtMost(headerControls.overflow, 0, 'the page has no horizontal overflow')
          const nav = yield* measureControls(page, '#phone-nav')
          assert.isTrue(nav.found, 'the phone nav is drawn')
          assert.isAtLeast(yield* Effect.promise(() => page.locator('#phone-nav [data-phone-nav-item]').count()), 3, 'the bar has its slots')
          assertTargets(nav.controls, 'phone nav')
          assert.isAtMost(nav.overflow, 0, 'the page has no horizontal overflow')
          yield* Effect.promise(() => page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined)))
          yield* Effect.promise(async () => {
            await page.locator('#open-sidebar').click()
            await page.locator('[data-sidebar="open"]').waitFor({ timeout: 5_000 })
            await page.locator('#sidebar #zen-mode').waitFor({ state: 'visible', timeout: 10_000 })
          })
          const moreBox = yield* sheetBox(page)
          assert.isAtMost(Math.round(moreBox.top), 1, 'the More sheet starts at the top of the screen')
          assert.isAtLeast(Math.round(moreBox.height), phone.height - 1, 'the More sheet fills the screen height')
          assert.strictEqual(Math.round(moreBox.width), Math.min(360, phone.width - 44), 'the drawer leaves a backdrop strip')
          assert.strictEqual(moreBox.overflowY, 'auto', 'the More sheet scrolls inside itself')
          assert.isAtMost(moreBox.scrollWidth, moreBox.clientWidth + 1, 'the More sheet does not scroll sideways')
          const more = yield* measureControls(page, '#sidebar')
          assert.isTrue(more.found, 'the More sheet is drawn')
          assertTargets(more.controls, 'More sheet')
          assert.isAtMost(more.overflow, 0, 'the page has no horizontal overflow')
          const scan = yield* sheetScan(page)
          assert.deepStrictEqual(scan.duplicates, [], 'each More sheet row is listed once')
          assert.deepStrictEqual(scan.emptyHeadings, [], 'no More sheet group heading has no rows under it')
          const zen = page.locator('#sidebar #zen-mode')
          assert.include((yield* Effect.promise(() => zen.textContent())) ?? '', 'Zen mode')
          const zenBox = yield* Effect.promise(() => zen.boundingBox())
          assert.isNotNull(zenBox, 'the Zen launcher row has a box')
          assert.isAtLeast(zenBox?.height ?? 0, 44, 'the Zen launcher row is a 44 px target')
          const scrolled = yield* Effect.promise(() =>
            page.locator('#sidebar').evaluate(node => {
              node.scrollTop = node.scrollHeight
              return node.scrollTop
            }),
          )
          assert.isAbove(scrolled, 0, 'the More sheet scrolls')
          const head = yield* sheetScan(page)
          assert.isTrue(head.headSticky, 'the drawer head is sticky over the scrolled rows')
          assert.isTrue(head.headOpaque, 'the sticky drawer head has an opaque background')
          assert.isAtMost(Math.round(head.headTop), 1, 'the sticky drawer head stays at the top while the rows scroll')
          yield* Effect.promise(() => page.mouse.click(phone.width - 20, phone.height / 2))
          yield* Effect.promise(() => page.locator('[data-sidebar="closed"]').waitFor({ timeout: 5_000 }))
          yield* Effect.promise(async () => {
            await page.locator('#open-sidebar').click()
            await page.locator('[data-sidebar="open"]').waitFor({ timeout: 5_000 })
          })
          yield* Effect.promise(() => page.keyboard.press('Escape'))
          yield* Effect.promise(() => page.locator('[data-sidebar="closed"]').waitFor({ timeout: 5_000 }))
          yield* Effect.promise(async () => {
            await page.locator('#open-sidebar').click()
            await page.locator('[data-sidebar="open"]').waitFor({ timeout: 5_000 })
            await page.locator('#sidebar #zen-mode').click()
            await page.locator('[data-zen]').waitFor({ state: 'visible', timeout: 15_000 })
          })
          const zenUrl = new URL(page.url())
          assert.strictEqual(zenUrl.searchParams.get('thread'), threadId, 'Full -> Zen keeps ?thread=')
          assert.strictEqual(zenUrl.searchParams.get('zen'), '1')
          yield* Effect.promise(async () => {
            await page.locator('#zen-full-btn').click()
            await page.locator('[data-wb-root][data-phone]').waitFor({ timeout: 15_000 })
            await page.locator('#thread-title', { hasText: 'A second thread' }).waitFor({ state: 'visible', timeout: 15_000 })
          })
          assert.strictEqual(new URL(page.url()).searchParams.get('thread'), threadId, 'Zen -> Full lands on the same thread')
          assert.isAtMost(
            yield* Effect.promise(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)),
            0,
            'the returned Full shell has no horizontal overflow',
          )
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
          yield* Effect.promise(() => page.close())
        }).pipe(Effect.scoped),
      // One dev process, one Chromium page and two turns.
      90_000,
    )
  })
})
