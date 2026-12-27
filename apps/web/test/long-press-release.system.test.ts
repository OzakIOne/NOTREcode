import { assert, describe, it } from '@effect/vitest'
import type { Locator, Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, openThreads, platform, seeText, type Viewport } from '@notrecode/web-testing'
import { liveTimeout } from '@notrecode/web-testing/live'

/**
 * The click a held row swallows is the one its own lift makes, and nothing else (`shell/row-press.ts`). Its one-second
 * timer used to start when the hold was recognised instead of when the press ended, which broke the rule twice on a phone:
 * a press made a moment after a hold the browser cancelled was ignored, and a finger that stayed past the timer let its own
 * lift press whatever the hold had opened under it. Both are driven here with real touch input through CDP
 * (`Input.dispatchTouchEvent`, as `openRowMenu` holds a row): a synthetic `PointerEvent` never makes a browser click and
 * never carries `isTrusted`.
 */
const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, colorScheme: 'light', touch: true }

const ready = (page: Page) => Effect.promise(() => page.locator('#thread-view [data-wb-root]:not([data-wb-loading])').waitFor({ timeout: 0 }))

const wait = (page: Page, selector: string, state: 'visible' | 'attached' | 'detached' = 'visible', timeout = 10_000) =>
  Effect.promise(() => page.locator(selector).first().waitFor({ state, timeout }))

/** Whether a locator shows within `timeout`, so a red names what did not happen instead of a wait that ran out. */
const appeared = (locator: Locator, timeout: number) =>
  Effect.promise(() =>
    locator.waitFor({ state: 'visible', timeout }).then(
      () => true,
      () => false,
    ),
  )

const newThread = (page: Page, title: string, reply: string) =>
  Effect.gen(function* () {
    yield* ready(page)
    yield* Effect.promise(() => page.locator('#sidebar-new-thread').click())
    yield* Effect.promise(() => page.locator('#message-draft').fill(title))
    yield* Effect.promise(() => page.keyboard.press('Enter'))
    yield* seeText(page, '#messages', reply)
  })

/** A finger on a phone, one CDP session per case: `touchStart`, then a `touchEnd` that also makes the browser's click. */
const finger = (page: Page) =>
  Effect.promise(async () => {
    const cdp = await page.context().newCDPSession(page)
    return {
      down: (point: { x: number; y: number }) => cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] }),
      up: () => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }),
      /** The browser taking the press away (the view it held went, a scroll began): no click follows it. */
      cancel: () => cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] }),
      detach: () => cdp.detach(),
    }
  })

/** Where a finger rests: the start of a row's title, which is the part its hold reads (`openRowMenu` holds the same point). */
const titlePoint = (title: Locator) =>
  Effect.gen(function* () {
    yield* Effect.promise(() => title.waitFor({ state: 'visible', timeout: 5_000 }))
    const box = yield* Effect.promise(() => title.boundingBox())
    assert.notStrictEqual(box, null)

    return { x: (box?.x ?? 0) + Math.min(24, (box?.width ?? 0) / 2), y: (box?.y ?? 0) + (box?.height ?? 0) / 2 }
  })

/** Counts what reaches the page past the swallow: a click it stopped at the document's capture phase is never seen here. */
const countClicks = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const counter = document.createElement('div')
      counter.id = 'click-counter'
      counter.setAttribute('data-clicks', '0')
      document.body.append(counter)
      globalThis.addEventListener('click', () => counter.setAttribute('data-clicks', String(Number(counter.getAttribute('data-clicks')) + 1)))
    }),
  )

const clicksReached = (page: Page) =>
  Effect.promise(() => page.locator('#click-counter').getAttribute('data-clicks')).pipe(Effect.map(reached => Number(reached ?? '0')))

describe('the click a held row swallows', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a press after the hold lands, and a lift long after the hold presses nothing',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['First answer.'] }, { text: ['Second answer.'] }]))
          // Two threads, made where the new-thread button lives (a phone draws it in its bar).
          const seeded = yield* open(desktop)
          yield* newThread(seeded, 'Ship the login fix', 'First answer.')
          yield* newThread(seeded, 'Write the release notes', 'Second answer.')
          yield* Effect.promise(() => seeded.close())

          const page = yield* open(phone)
          yield* openThreads(page, phone)
          yield* wait(page, '#threads [data-thread]')
          // The rows are named once, since marking one Done moves it to the list's other end.
          const ids = yield* Effect.promise(() =>
            page.locator('#threads [data-thread]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-thread') ?? '')),
          )
          assert.lengthOf(ids, 2)
          const title = (id: string) => page.locator(`#threads [data-thread="${id}"] [data-part="row-title"]`).first()
          const doneMark = (id: string) => `#threads [data-thread="${id}"] [data-part="row-glyph"][data-state="done"]`

          // (a) A finger held on a row opens its menu, and the browser takes the press away (a `touchcancel`, which makes
          // no click): the person's next press, a moment later, is their own, since its `pointerdown` ends the swallowing.
          const press = yield* finger(page)
          const onFirst = yield* titlePoint(title(ids[0] ?? ''))
          yield* Effect.promise(() => press.down(onFirst))
          yield* wait(page, '#thread-row-menu [data-row-menu-item="done"]')
          yield* Effect.promise(() => press.cancel())
          yield* Effect.promise(() => page.waitForTimeout(200))
          yield* Effect.promise(() => page.locator('#thread-row-menu [data-row-menu-item="done"]').click({ timeout: 5_000 }))
          const pressed = yield* appeared(page.locator(doneMark(ids[0] ?? '')).first(), 3_000)
          yield* Effect.promise(() => press.detach())
          assert.isTrue(pressed, 'the press after the hold ran the menu’s entry')

          // (b) The same hold, kept past the old one-second timer: the lift's own click presses nothing. It is the other
          // row, whose menu the hold opens under the finger.
          const hold = yield* finger(page)
          const onSecond = yield* titlePoint(title(ids[1] ?? ''))
          yield* countClicks(page)
          yield* Effect.promise(() => hold.down(onSecond))
          // The subject is the browser's own timer, so this is the one wait no signal can replace: past 1.5 s in all.
          yield* Effect.promise(() => page.waitForTimeout(1_700))
          yield* Effect.promise(() => hold.up())
          yield* Effect.promise(() => page.waitForTimeout(700))
          assert.strictEqual(yield* clicksReached(page), 0, 'the press’s own click never reached the page')
          assert.isFalse(
            yield* Effect.promise(() =>
              page
                .locator(doneMark(ids[1] ?? ''))
                .first()
                .isVisible(),
            ),
            'the lift pressed a row-menu entry',
          )
          yield* Effect.promise(() => hold.detach())
          yield* Effect.promise(() => page.close())

          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      liveTimeout,
    )
  })
})
