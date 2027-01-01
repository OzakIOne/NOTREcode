import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { desktop, phone, platform, seeText, type Viewport } from '@notrecode/web-testing'
import { openLiveSession } from './fixtures/live-app.ts'

/**
 * A thread's message times on the real app, at 1280 and 390 px: the screen the clock review compares before and after
 * the hour loses its leading zero (`9:05`, not `09:05`; ask 848ec018, round 7 ^q9wtb3xk). Evidence lands as
 * `artifacts/clock-times-desktop.png` and `artifacts/clock-times-phone.png` with `NOTRECODE_SCREENSHOTS=1`. The hour's
 * value is the host's own clock, so the pictures show whatever hour the host is in; the unit test fixes the hours.
 */
const viewports: ReadonlyArray<Viewport> = [desktop, phone]

const answer = 'Invented reply about the harbour schedule.'

/** One thread from the sidebar's own New thread button, named by its title in the list, answered once. */
const thread = (page: Page, viewport: Viewport, title: string) =>
  Effect.gen(function* () {
    // A phone's first load opens on the composer (no sidebar to reach New thread from): only the desktop clicks it.
    if (viewport.touch !== true) yield* Effect.promise(() => page.locator('#sidebar-new-thread').click())
    yield* Effect.promise(() => page.locator('#message-draft').fill(title))
    yield* Effect.promise(() => page.locator('#message-draft').press('Enter'))
    yield* seeText(page, '#messages', answer)
  })

describe('the clock times of a thread', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    for (const viewport of viewports) {
      it.effect(
        `shows each message's time at ${viewport.name} size`,
        () =>
          Effect.gen(function* () {
            const { paths, open } = yield* openLiveSession(JSON.stringify([{ text: [answer] }]))
            const page = yield* open(viewport)
            yield* thread(page, viewport, 'Invented harbour plan')
            // The answer's time sits on its meta line in the thread: drawn, with its hour written without a leading zero (`6:24 AM`,
            // `12:05 AM`, or `0:05` for a 24-hour midnight), and no `06:24` anywhere in the thread.
            const messages = page.locator('#messages')
            const time = messages.getByText(/^[0-9]{1,2}:[0-9]{2}/u).first()
            yield* Effect.promise(() => time.waitFor({ state: 'visible', timeout: 5_000 }))
            assert.strictEqual(yield* Effect.promise(() => messages.getByText(/^0[0-9]:[0-9]{2}/u).count()), 0, 'no hour with a leading zero')
            yield* paths.shoot(page, `clock-times-${viewport.name}.png`)
          }),
        // A live session boots the whole page in the test's own process: 8–12 s here, over the 10 s default on the second viewport.
        60_000,
      )
    }
  })
})
