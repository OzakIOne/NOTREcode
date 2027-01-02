import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import { Effect, Path, type Schema } from 'effect'
import { fill, openSession, phone, platform, press, seeText, type Viewport, waitStep } from '@notrecode/web-plugin/testing'

/**
 * A NOTREui card is one shared panel for everybody in its thread: two windows show the same card, a press in one
 * answers and locks it, and the other shows the answer at once, without a reload. A phone reading the thread follows
 * the same press. Pictures under `plugins/notreui/artifacts/` with `NOTRECODE_SCREENSHOTS=1`. Two windows at once need
 * a dev session: a live session holds one page at a time. It lives with its plugin, which proves itself here and not in
 * the app's tests.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

const card = 'root = Card("Deploy strategy", [Actions([Button("Canary"), Button("Rolling")])])'
const script = JSON.stringify([{ text: [`Which way should it go out?\n\n<!--notreui\n${card}\n-->`] }, { text: ['Going with Canary.'] }])

const island = '#messages [data-notreui-card-island]'

/**
 * The zone every page of both takes is opened in, chosen when the test starts: a message's time is the real clock's read
 * in the page's own zone, so one named zone is what makes the two pictures read one clock time. It is also a working
 * hour whatever the run's own clock says (`plugins/threads/test/clock-times` pins its hour the same way): `Etc/GMT-n` is
 * UTC+n, so `n` is the offset that moves the UTC hour to 09, or 08 when fewer than five minutes are left in the hour
 * (the hour then rolls to 09 mid-test and a run never reaches 10).
 */
const pinnedZone = () => {
  // oxlint-disable-next-line notrecode/no-wall-clock-in-tests -- a thread's messages are stamped with the real clock: the zone is chosen so that clock reads a pinned hour
  const now = new Date()
  const target = now.getUTCMinutes() >= 55 ? 8 : 9
  const shift = (((target - now.getUTCHours()) % 24) + 24) % 24
  const signed = shift > 11 ? shift - 24 : shift

  return signed === 0 ? 'Etc/GMT' : signed > 0 ? `Etc/GMT-${signed}` : `Etc/GMT+${-signed}`
}

describe('web: a NOTREui card in two windows', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a press in one window answers the card in the other at once',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const zone = pinnedZone()
          const { open, openAt, pageErrors, paths } = yield* openSession(script, {
            artifacts: path.resolve(import.meta.dirname, '..', 'artifacts'),
            env: { TZ: zone },
          })
          const one = yield* open(desktop, { timezoneId: zone })
          const server = yield* Effect.promise(() => one.locator('meta[name="notrecode-server"]').getAttribute('content'))
          const token = yield* Effect.promise(() => one.locator('meta[name="notrecode-token"]').getAttribute('content'))
          if (server === null || token === null) return assert.fail('the page carries its transport URL and token')
          const invoke = (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
          yield* invoke('plugins.enable', { id: 'shared-panels' })
          // The notice under the card names the person only while presence can say they show where they are (the rule of
          // `sharedPanels.seen`, unchanged); a fake name, as in the shared-page fixture.
          yield* invoke('plugins.enable', { id: 'presence' })
          yield* invoke('participants.set', { name: 'Sam' })

          yield* fill(one, '#message-draft', 'How should we deploy?')
          yield* press(one, '#message-draft', 'Enter')
          yield* seeText(one, island, 'Deploy strategy')
          const thread = new URL(one.url()).searchParams.get('thread') ?? ''
          assert.notStrictEqual(thread, '')

          const two = yield* openAt(desktop, `/?panel=p1&view=thread&thread=${thread}`, { timezoneId: zone })
          yield* seeText(two, island, 'Deploy strategy')
          const ready = (page: typeof one) =>
            Effect.promise(() => page.locator(`${island}[aria-busy="false"][data-notreui-locked="false"]`).waitFor({ timeout: 20_000 }))
          // The same thread on a phone: a third window, which follows the press as the second one does.
          const small = yield* openAt(phone, `/?panel=p1&view=thread&thread=${thread}`, { timezoneId: zone })
          yield* seeText(small, island, 'Deploy strategy')
          yield* ready(one)
          yield* ready(two)
          yield* ready(small)
          yield* paths.shoot(two, 'live-card-other-before-desktop.png')

          yield* Effect.promise(() => one.locator(island).getByRole('button', { name: 'Canary' }).click())
          const answered = (page: typeof one) => Effect.promise(() => page.locator(`${island} [data-notreui-answered="Canary"]`).waitFor({ timeout: 20_000 }))
          /**
           * The thread read at its newest message, where the line the agent's step posted is whole above the composer. The
           * pane runs from its end (0 is its newest message); the floating jumps stand only over the messages the reader
           * left behind, so away from there they cover neither the line nor the card above it.
           */
          const readAtNewest = (page: typeof one) =>
            Effect.gen(function* () {
              yield* Effect.promise(() =>
                page
                  .locator('[id^="thread-scroll"]')
                  .first()
                  .evaluate(pane => pane.scrollTo({ top: 0 })),
              )
              yield* waitStep({
                page,
                step: 'the floating jumps are away',
                locator: page.locator('[data-part="thread-edge"]:not([data-away])').first(),
                state: 'attached',
              })
            })
          yield* answered(one)
          // The other windows were not reloaded: the answer reached them through the card's shared panel.
          yield* answered(two)
          yield* answered(small)
          // The agent's next step heard the press: one quiet line in the person's words, what was picked and no key of the
          // card's own bookkeeping.
          yield* seeText(one, '[data-part="context-updated"]', 'Sam answered Canary')
          assert.strictEqual(yield* Effect.promise(() => two.locator(island).getAttribute('data-notreui-locked')), 'true')
          yield* paths.shoot(two, 'live-card-other-after-desktop.png')
          // Open on a desktop, the line takes the room its words need instead of ending in an ellipsis.
          yield* Effect.promise(() => one.locator('[data-part="context-updated"]').last().click())
          yield* readAtNewest(one)
          yield* paths.shoot(one, 'live-card-pressed-desktop.png')
          // One word per concept on a phone too: Copy program keeps both words, on the one line of Expand and Pin.
          const chrome = small.locator(`${island} [data-notreui-actions]`).last()
          const copy = chrome.locator('[data-notreui-action="copy-program"]')
          assert.strictEqual(yield* Effect.promise(() => copy.innerText()), 'Copy program')
          const where = (action: string) => Effect.promise(() => chrome.locator(`[data-notreui-action="${action}"]`).boundingBox())
          const row = yield* Effect.promise(() => chrome.boundingBox())
          const expand = yield* where('expand')
          const pin = yield* where('pin')
          const both = yield* where('copy-program')
          // The picture comes first, so a row that does not fit is seen and not only measured.
          yield* paths.shoot(small, 'live-card-chrome-phone.png', `${island} [data-notreui-actions]`)
          yield* readAtNewest(small)
          yield* paths.shoot(small, 'live-card-phone.png')
          if (row === null || expand === null || pin === null || both === null) return assert.fail('the card draws Expand, Pin and Copy program at 390 px')
          const tops = [expand.y, pin.y, both.y]
          const line = Math.max(...tops) - Math.min(...tops)
          assert.isBelow(line, 1, `Expand, Pin and Copy program sit on one line (their tops differ by ${line} px)`)
          assert.isAtMost(row.height, Math.max(expand.height, pin.height, both.height) + 8, `the actions row wraps nothing (${row.height} px tall)`)
          assert.isAtMost(
            both.x + both.width,
            row.x + row.width + 0.5,
            `Copy program stays inside the actions row (${Math.round(both.x + both.width)} of ${Math.round(row.x + row.width)} px)`,
          )
          assert.isAtMost(row.x + row.width, small.viewportSize()?.width ?? 390, 'the actions row stays inside the 390 px page')
          assert.deepStrictEqual([...pageErrors], [])
        }),
      // A dev server's boot and two windows on a loaded fleet host.
      180_000,
    )
  })
})
