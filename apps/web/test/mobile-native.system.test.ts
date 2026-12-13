import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { fill, openSession, platform, press, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * The phone fixes that need a real host to break (plans/17 W13, mobile-native): a touch screen zooms into an input
 * drawn under 16 px and never zooms back, a tap flashes a highlight box over the control it hits, and a scroll that
 * reaches the top of the page rubber-bands the whole shell. Chromium emulates the input device, not the phone, so this
 * proves the rules reach the page for a coarse pointer; the iOS and Android pass stays (c) in plans/17.
 */
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

/** A computed length in pixels, as the browser resolved it. */
const pixels = (page: Page, selector: string, property: string) =>
  Effect.promise(() => page.locator(selector).evaluate((element, name) => Number.parseFloat(getComputedStyle(element).getPropertyValue(name)), property))

/** A computed style value of the element that matches `selector`, as the browser resolved it. */
const styleOf = (page: Page, selector: string, property: string) =>
  Effect.promise(() => page.locator(selector).evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property))

describe('the web shell on a phone', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'sizes every field at 16 px, takes the tap flash away, pins the page against rubber-banding and covers the safe area',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors } = yield* openSession('[]')
          const page = yield* open(phone)
          yield* seeVisible(page, '#message-draft')

          // The viewport meta: `viewport-fit=cover` lets the layout reach under a notch, `resizes-content` keeps the
          // composer above the keyboard.
          const viewport = yield* Effect.promise(() => page.locator('meta[name="viewport"]').getAttribute('content'))
          assert.include(viewport ?? '', 'viewport-fit=cover')
          assert.include(viewport ?? '', 'width=device-width')

          // A field under 16 px zooms the page on the first focus and the zoom stays.
          assert.isAtLeast(yield* pixels(page, '#message-draft', 'font-size'), 16, 'the composer is drawn at 16 px or more')
          yield* press(page, 'body', 'ControlOrMeta+k')
          yield* seeVisible(page, '#palette-input')
          yield* fill(page, '#palette-input', 'thread')
          assert.isAtLeast(yield* pixels(page, '#palette-input', 'font-size'), 16, 'the palette field is drawn at 16 px or more')

          // A tap draws the browser's highlight box over the control: transparent, the control's own pressed state shows instead.
          const tap = yield* styleOf(page, '#attach', '-webkit-tap-highlight-color')
          assert.include(tap.replaceAll(' ', ''), 'rgba(0,0,0,0)', `the tap highlight is transparent, was ${tap}`)

          // Rubber-banding at the top of the timeline drags the whole document with it: the page itself never scrolls.
          assert.strictEqual(yield* styleOf(page, 'html', 'overscroll-behavior'), 'none')

          assert.deepStrictEqual(pageErrors, [], 'the page reported no error')
        }).pipe(Effect.scoped),
      // A real dev server and Chromium boot in this test, and the system project runs six files at once, so its budget
      // is not the 10 s of an in-process test.
      { timeout: 60_000 },
    )
  })
})
