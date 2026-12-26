import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { openSession, platform, type Viewport, waitStep } from '@notrecode/web-testing'

type Page = Effect.Success<ReturnType<Effect.Success<ReturnType<typeof openSession>>['openAt']>>

const phoneViewport: Viewport = { name: 'zen-phone', width: 390, height: 844, colorScheme: 'dark', touch: true }
const desktopViewport: Viewport = { name: 'zen-desktop', width: 1280, height: 800, colorScheme: 'light' }

interface TargetBox {
  readonly label: string
  readonly width: number
  readonly height: number
}

const measureZenViewport = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const targets: Array<TargetBox> = []
      const visible = (element: Element) => {
        const bounds = element.getBoundingClientRect()
        const style = getComputedStyle(element)
        return bounds.width > 0 && bounds.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity || '1') > 0
      }
      for (const element of document.querySelectorAll('button, a[href]')) {
        if (!visible(element)) continue
        const bounds = element.getBoundingClientRect()
        const label = element.getAttribute('aria-label') || element.id || (element.textContent ?? '').trim().slice(0, 40) || element.tagName
        targets.push({ label, width: Math.round(bounds.width), height: Math.round(bounds.height) })
      }
      return {
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        targets,
      }
    }),
  )

const assertTouchAndOverflow = (measured: { readonly overflow: number; readonly targets: ReadonlyArray<TargetBox> }, where: string) => {
  assert.isAtMost(measured.overflow, 0, `${where}: horizontal overflow (${measured.overflow} px)`)
  for (const target of measured.targets) {
    assert.isAtLeast(target.width, 44, `${where}: "${target.label}" width is ${target.width} px (< 44 px)`)
    assert.isAtLeast(target.height, 44, `${where}: "${target.label}" height is ${target.height} px (< 44 px)`)
  }
}

describe('Zen phone mode', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'mounts without docklayout, checks every tab and 44px targets, sends a thread, switches to Full, and falls back on desktop',
      () =>
        Effect.gen(function* () {
          const { openAt, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Zen phone reply from scripted kernel.'] }]))

          const page = yield* openAt(phoneViewport, '/?zen=1')
          yield* waitStep({ page, step: 'Zen mounts', locator: page.locator('[data-zen]') })
          yield* waitStep({ page, step: 'Zen dock tabs render', locator: page.locator('#zen-tab-settings') })

          // Docklayout must neither mount nor load as a resource when Zen opens.
          assert.strictEqual(yield* Effect.promise(() => page.locator('[data-wb-root]').count()), 0, 'docklayout root is not mounted in Zen mode')
          const docklayoutResources = yield* Effect.promise(() =>
            page.evaluate(() =>
              performance
                .getEntriesByType('resource')
                .map(entry => entry.name)
                .filter(name => name.includes('docklayout')),
            ),
          )
          assert.deepStrictEqual(docklayoutResources, [], 'docklayout is not loaded when opening /?zen=1 on phone')

          // Visit every visible dock tab, verifying its view opens, targets >= 44x44 px, and no horizontal overflow.
          const tabIds = yield* Effect.promise(() => page.locator('#zen-tabbar button[id]').evaluateAll(nodes => nodes.map(node => node.id)))
          assert.isAtLeast(tabIds.length, 3, 'Zen dock renders at least 3 tabs')
          for (const tabId of tabIds) {
            yield* Effect.promise(async () => {
              await page.locator(`#${tabId}`).click()
              await page.locator(`#${tabId}[aria-current="true"]`).waitFor({ timeout: 10_000 })
            })
            const bodyText = yield* Effect.promise(() => page.locator('[data-zen]').evaluate(node => (node.textContent ?? '').trim().length))
            assert.isAbove(bodyText, 0, `tab ${tabId} renders content`)
            assertTouchAndOverflow(yield* measureZenViewport(page), `Zen tab ${tabId}`)
          }

          // Filters open a bottom sheet instead of a sideways-scrolling chip strip.
          yield* Effect.promise(async () => {
            await page.locator('#zen-tab-threads').click()
            await page.locator('#zen-tab-threads[aria-current="true"]').waitFor({ timeout: 10_000 })
            await page.locator('[data-zen-menu="status"]').click()
            await page.locator('#zen-threads-sheet').waitFor({ state: 'visible', timeout: 10_000 })
          })
          assertTouchAndOverflow(yield* measureZenViewport(page), 'Zen status sheet')
          yield* Effect.promise(async () => {
            await page.locator('[data-zen-option="status:working"]').click()
            await page.locator('#zen-threads-sheet').waitFor({ state: 'detached', timeout: 10_000 })
          })
          assert.strictEqual(
            yield* Effect.promise(() => page.locator('[data-zen-menu="status"]').innerText()),
            'Working',
            'the status chip names the picked filter',
          )
          const filterBarOverflow = yield* Effect.promise(() => page.locator('[aria-label="Filters"]').evaluate(node => node.scrollWidth - node.clientWidth))
          assert.isAtMost(filterBarOverflow, 0, 'the filter bar fits without sideways scrolling')

          // New thread + send flow against the test kernel.
          yield* Effect.promise(async () => {
            await page.locator('#zen-tab-threads').click()
            await page.locator('#zen-tab-threads[aria-current="true"]').waitFor({ timeout: 10_000 })
            await page.locator('#zen-new-fab').click()
            await page.locator('#zen-input').waitFor({ state: 'visible', timeout: 10_000 })
          })
          assertTouchAndOverflow(yield* measureZenViewport(page), 'Zen new thread')

          // With the iPhone keyboard up, `theme-boot.js` sets the visible height: the composer sits inside it, above the keys.
          const keyboardVisibleHeight = 420
          const composerBottom = yield* Effect.promise(() =>
            page.evaluate(visibleHeight => {
              const root = document.documentElement
              root.dataset['keyboard'] = ''
              root.style.setProperty('--app-height', `${String(visibleHeight)}px`)
              return document.querySelector('#zen-composer')?.getBoundingClientRect().bottom ?? Number.POSITIVE_INFINITY
            }, keyboardVisibleHeight),
          )
          assert.isAtMost(composerBottom, keyboardVisibleHeight, 'the composer stays above the iPhone keyboard')
          yield* Effect.promise(() =>
            page.evaluate(() => {
              delete document.documentElement.dataset['keyboard']
              document.documentElement.style.removeProperty('--app-height')
            }),
          )

          yield* Effect.promise(async () => {
            const onePixelPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
            await page.locator('#zen-attach-input').setInputFiles({ name: 'cart.png', mimeType: 'image/png', buffer: onePixelPng })
            await page.locator('[data-zen-attachment="cart.png"]').waitFor({ timeout: 10_000 })
          })
          assertTouchAndOverflow(yield* measureZenViewport(page), 'Zen composer with an image')
          yield* Effect.promise(async () => {
            await page.locator('#zen-input').fill('Hello from Zen phone system test')
            await page.locator('#zen-send-btn').click()
            await page.getByText('Zen phone reply from scripted kernel.').first().waitFor({ timeout: 30_000 })
            await page.locator('[data-zen-msg-attachment="cart.png"]').waitFor({ timeout: 10_000 })
          })
          assert.strictEqual(yield* Effect.promise(() => page.locator('#zen-attachments').count()), 0, 'the tray empties once the message is sent')
          const zenUrl = new URL(page.url())
          const threadId = zenUrl.searchParams.get('thread')
          assert.isNotNull(threadId, 'sending a message populates ?thread= in the URL')
          assert.strictEqual(zenUrl.searchParams.get('zen'), '1')
          assertTouchAndOverflow(yield* measureZenViewport(page), 'Zen thread chat')

          const dockHiddenAfterScroll = yield* Effect.promise(async () => {
            await page.locator('#zen-input').blur()
            const scrolledTo = await page.evaluate(() => {
              const timelineElement = document.querySelector<HTMLElement>('#zen-timeline')
              const scroller = timelineElement?.parentElement
              if (!timelineElement || !scroller) return 0
              timelineElement.style.minHeight = '3000px'
              scroller.scrollTop = 400
              scroller.dispatchEvent(new Event('scroll'))
              return scroller.scrollTop
            })
            await page.waitForTimeout(200)
            return { scrolledTo, hidden: await page.locator('[data-zen-screen="thread"]').getAttribute('data-zen-dock-hidden') }
          })
          assert.isAbove(dockHiddenAfterScroll.scrolledTo, 100, 'the timeline really scrolled')
          assert.strictEqual(dockHiddenAfterScroll.hidden, 'false', 'the dock stays while the timeline scrolls')

          // On an iPhone the dock leaves with the keyboard height, not on focus, so the layout moves once per keyboard move.
          const dockDisplay = () => page.locator('[data-zen-dock]').evaluate(dock => getComputedStyle(dock).display)
          const dockWhileTyping = yield* Effect.promise(async () => {
            await page.locator('#zen-input').focus()
            const desktopTyping = await dockDisplay()
            await page.evaluate(() => {
              document.documentElement.dataset['softKeyboard'] = ''
            })
            const iPhoneFocusedBeforeKeyboard = await dockDisplay()
            await page.evaluate(() => {
              document.documentElement.dataset['keyboard'] = ''
            })
            const iPhoneKeyboardUp = await dockDisplay()
            await page.locator('#zen-input').blur()
            const iPhoneBlurredKeyboardStillUp = await dockDisplay()
            await page.evaluate(() => {
              const root = document.documentElement
              delete root.dataset['keyboard']
              delete root.dataset['softKeyboard']
            })
            return { desktopTyping, iPhoneFocusedBeforeKeyboard, iPhoneKeyboardUp, iPhoneBlurredKeyboardStillUp, after: await dockDisplay() }
          })
          assert.strictEqual(dockWhileTyping.desktopTyping, 'none', 'without a soft keyboard the dock hides on focus')
          assert.notStrictEqual(dockWhileTyping.iPhoneFocusedBeforeKeyboard, 'none', 'on an iPhone focus alone keeps the dock')
          assert.strictEqual(dockWhileTyping.iPhoneKeyboardUp, 'none', 'the dock leaves with the iPhone keyboard')
          assert.strictEqual(dockWhileTyping.iPhoneBlurredKeyboardStillUp, 'none', 'blur alone does not bring the dock back under the keyboard')
          assert.notStrictEqual(dockWhileTyping.after, 'none', 'the dock returns once the keyboard is gone')

          // Switch to Full: keeps ?thread= and stores per-device mode = 'full'.
          yield* Effect.promise(async () => {
            await page.locator('#zen-full-btn').click()
            await page.locator('[data-wb-root][data-phone]').waitFor({ timeout: 15_000 })
          })
          const fullUrl = new URL(page.url())
          assert.strictEqual(fullUrl.searchParams.get('thread'), threadId, 'switching to Full keeps ?thread=')
          const storedMode = yield* Effect.promise(() => page.evaluate(() => globalThis.localStorage.getItem('notrecode.ui.mode')))
          assert.strictEqual(storedMode, 'full', 'switching to Full stores per-device mode')

          // Desktop viewport opening /?zen=1 falls back to the Full shell.
          const desktopPage = yield* openAt(desktopViewport, `/?zen=1&thread=${encodeURIComponent(threadId ?? '')}`)
          yield* waitStep({
            page: desktopPage,
            step: 'desktop Full shell loads for /?zen=1',
            locator: desktopPage.locator('#thread-view [data-wb-root]:not([data-wb-loading])'),
          })
          assert.strictEqual(yield* Effect.promise(() => desktopPage.locator('[data-zen]').count()), 0, 'Zen does not mount on desktop viewport')
          assert.strictEqual(yield* Effect.promise(() => desktopPage.locator('#zen-mode').count()), 0, 'Zen launcher does not render on desktop viewport')

          assert.deepStrictEqual(pageErrors, [], 'no page errors')
          yield* Effect.promise(() => desktopPage.close())
          yield* Effect.promise(() => page.close())
        }).pipe(Effect.scoped),
      90_000,
    )
  })
})
