import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { fill, openSession, platform, press, seeAttached, seeText } from '@notrecode/web-testing'

// One turn parked on the approval: the run holds the composer busy with an empty draft until the person approves.
const parking = JSON.stringify([{ text: ['Writing.'], toolCalls: [{ name: 'demo_write', params: { text: 'hello' } }] }, { text: ['Saved.'] }])

/** The one right seat: the composer's stable answer to "what does this draft do now" (W10). */
const seat = '[data-part="composer-seat"]'

/** The seat's names, left to right: what the person can do from the right edge of the composer. */
const seatLabels = (page: Page) =>
  Effect.promise(() => page.locator(`${seat} button`).evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label'))))

/** The context column opens on the created thread. Measure the seat against its own bar, not the viewport. */
const seatInset = (page: Page) =>
  Effect.promise(() =>
    page.locator(seat).evaluate(element => {
      const bar = element.closest('[data-part="composer-bar"]')
      if (bar === null) throw new Error('The seat is not inside the composer bar')
      return bar.getBoundingClientRect().right - element.getBoundingClientRect().right
    }),
  )

describe('web: the composer is an Effect UI body the thread view hosts', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'one right seat: Send idle, Stop on a busy empty draft, Steer once there is text, and Stop again when it clears',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors } = yield* openSession(parking)
          const page = yield* open({ name: 'desktop', width: 1280, height: 800 })
          yield* seeAttached(page, '#message-draft')

          // Idle: the right edge is Send's own seat, and it is the only control there.
          assert.deepStrictEqual(yield* seatLabels(page), ['Send'], 'an idle draft has one control at the seat')
          const idle = yield* seatInset(page)

          // The run parks on the approval: the draft is empty and the run is going, so the seat itself is Stop.
          yield* fill(page, '#message-draft', 'Write a note')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#approval', 'Demo write')
          assert.deepStrictEqual(yield* seatLabels(page), ['Stop'], 'a busy empty draft leaves Stop at the seat, not a disabled Steer')
          assert.strictEqual(yield* Effect.promise(() => page.locator('#send').count()), 0, 'no Steer crowds the seat while there is nothing to steer with')
          assert.strictEqual(yield* Effect.promise(() => page.locator('#steer-now').count()), 0, 'no send-now crowds the seat either')
          assert.closeTo(yield* seatInset(page), idle, 1, 'Stop takes the seat Send held inside the composer')

          // Text arrives: the seat becomes Queue (DSH's Enter, `web.busyEnter`), alone on a desktop as DSH's is: a keyboard
          // has Alt+Enter to steer and Mod+Enter to send now, so their buttons draw only for a touch screen.
          yield* fill(page, '#message-draft', 'and more')
          assert.deepStrictEqual(yield* seatLabels(page), ['Queue for NOTREcode (Enter)'], 'Queue takes the seat once there is text')
          assert.isFalse(yield* Effect.promise(() => page.locator('#steer').isVisible()), 'a desktop seat stands alone')
          assert.isFalse(yield* Effect.promise(() => page.locator('#interrupt').isVisible()), 'Stop waits for an empty draft on a desktop')
          assert.deepStrictEqual(
            yield* Effect.promise(() => page.locator('#steer-now').getAttribute('aria-label')),
            'Interrupt and send now (⌘/Ctrl+Enter)',
            'send-now stays reachable beside Steer',
          )

          // The draft empties again: Stop returns to the seat, and no disabled Steer is left crowding it.
          yield* fill(page, '#message-draft', '')
          assert.deepStrictEqual(yield* seatLabels(page), ['Stop'], 'an emptied draft returns Stop to the seat')

          yield* Effect.promise(() => page.getByRole('button', { name: 'Allow once', exact: true }).click())
          yield* seeText(page, '#messages', 'Saved.')
          assert.deepStrictEqual(pageErrors, [])
          yield* Effect.promise(() => page.close())
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, one scripted turn parked on an approval.
      60_000,
    )
  })
})
