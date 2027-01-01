import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { desktop, openSession, phone, platform, seeText, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * A thread's message times on the real app, in a real browser, at 1280 and 390 px, in both `web.clockStyle` values:
 * `none` writes the hour without a leading zero (`9:05`), `leading-zero` with one (`09:05`). The hour is pinned: each
 * test picks the zone in which the local hour is 09 when it starts, or 08 when fewer than five minutes are left in the
 * hour (the hour then rolls to 09 mid-test, and a run never reaches 10). Either hour has one digit, so the checks accept
 * 8 or 9. Every check asserts the expected form is on the page (count above 0), not only that the other is absent.
 * Evidence lands as `clock-times-<style>-<viewport>.png` in the plugin artifacts with `NOTRECODE_SCREENSHOTS=1`.
 */
const viewports: ReadonlyArray<Viewport> = [desktop, phone]

const styles = ['none', 'leading-zero'] as const

const answer = 'Invented reply about the harbour schedule.'

/**
 * The zone a test runs in, chosen when the test starts: the server gets it as `TZ` and every page as `timezoneId`.
 * `Etc/GMT-n` is UTC+n, so `n` is the offset that moves the UTC hour to the target hour.
 */
const pinnedClock = () => {
  // oxlint-disable-next-line notrecode/no-wall-clock-in-tests -- the thread's messages are stamped with the real clock: the zone is chosen so that clock reads the pinned hour now
  const now = new Date()
  const target = now.getUTCMinutes() >= 55 ? 8 : 9
  const shift = (((target - now.getUTCHours()) % 24) + 24) % 24
  const signed = shift > 11 ? shift - 24 : shift
  const zone = signed === 0 ? 'Etc/GMT' : signed > 0 ? `Etc/GMT-${signed}` : `Etc/GMT+${-signed}`
  return { env: { TZ: zone }, browser: { timezoneId: zone } }
}

/** One thread from the sidebar's own New thread button, named by its title in the list, answered once. */
const thread = (page: Page, viewport: Viewport, title: string) =>
  Effect.gen(function* () {
    // A phone's first load opens on the composer (no sidebar to reach New thread from): only the desktop clicks it.
    if (viewport.touch !== true) yield* Effect.promise(() => page.locator('#sidebar-new-thread').click())
    yield* Effect.promise(() => page.locator('#message-draft').fill(title))
    yield* Effect.promise(() => page.locator('#message-draft').press('Enter'))
    yield* seeText(page, '#messages', answer)
  })

/** The two forms of the pinned hour, as the messages draw them: the padded one and the bare one (8 or 9). */
const padded = /^0[89]:[0-9]{2}/u
const bare = /^[89]:[0-9]{2}/u
/** The day divider of the thread (`Today 9:22 AM`), a clock time too. */
const today = (form: RegExp) => new RegExp(`^Today ${form.source.slice(1)}`, 'u')

const appear = (page: Page, pattern: RegExp, step: string) =>
  Effect.tryPromise({
    try: () => page.locator('#messages').getByText(pattern).first().waitFor({ state: 'visible', timeout: 5_000 }),
    catch: () => new Error(`${step}: no ${pattern.source} on the page`),
  }).pipe(Effect.orDie)
const count = (page: Page, pattern: RegExp) => Effect.promise(() => page.locator('#messages').getByText(pattern).count())

/** The page's own meta tags name the server and its owner token; a setting is written the way the page writes it. */
const meta = (page: Page, name: string) =>
  Effect.promise(() => page.locator(`meta[name="${name}"]`).getAttribute('content')).pipe(Effect.map(value => value ?? ''))

const configure = (page: Page, value: 'none' | 'leading-zero') =>
  Effect.gen(function* () {
    const server = yield* meta(page, 'notrecode-server')
    const token = yield* meta(page, 'notrecode-token')
    const response = yield* Effect.tryPromise(() =>
      fetch(`${server}/invoke/config.set`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ key: 'web.clockStyle', value, scope: 'installation' }),
      }),
    )
    if (response.status !== 200) return yield* Effect.die(new Error(`config.set answered ${response.status}`))
  })

describe('the clock times of a thread', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    for (const style of styles) {
      for (const viewport of viewports) {
        it.effect(
          `shows each message's time at ${viewport.name} size with the ${style} clock style`,
          () =>
            Effect.gen(function* () {
              const clock = pinnedClock()
              const { paths, open } = yield* openSession(JSON.stringify([{ text: [answer] }]), { env: clock.env })
              // The setting is read when the page connects: it is written before the page opens, as a person's installation has it.
              if (style === 'leading-zero') {
                const setup = yield* open(desktop, clock.browser)
                yield* configure(setup, style)
                yield* Effect.promise(() => setup.close())
              }
              const page = yield* open(viewport, clock.browser)
              yield* thread(page, viewport, 'Invented harbour plan')
              const expected = style === 'none' ? bare : padded
              const other = style === 'none' ? padded : bare
              yield* appear(page, expected, `matrix: ${style} ${viewport.name}`)
              assert.strictEqual(yield* count(page, other), 0, `no ${style === 'none' ? 'padded' : 'bare'} hour on the page`)
              assert.isAbove(yield* count(page, expected), 0, 'the expected form is on the page')
              yield* paths.shoot(page, `clock-times-${style}-${viewport.name}.png`)
            }),
          60_000,
        )
      }
    }

    it.effect(
      'draws a reloaded thread in the leading-zero form it was saved in',
      () =>
        Effect.gen(function* () {
          const clock = pinnedClock()
          const { open } = yield* openSession(JSON.stringify([{ text: [answer] }]), { env: clock.env })
          const setup = yield* open(desktop, clock.browser)
          yield* configure(setup, 'leading-zero')
          const first = yield* open(desktop, clock.browser)
          yield* thread(first, desktop, 'Invented harbour plan')
          yield* appear(first, padded, 'reload: first page shows padded')
          // The owner's everyday case: the same thread on a new page load, its message times drawn from the start.
          const reloaded = yield* open(desktop, clock.browser)
          // A new page opens on the thread list: the thread's own address is what a reload returns to.
          yield* Effect.promise(() => reloaded.goto(first.url()))
          yield* appear(reloaded, padded, 'reload: reloaded page shows padded')
          assert.strictEqual(yield* count(reloaded, bare), 0, 'no bare hour after a reload')
        }),
      60_000,
    )

    it.effect(
      'follows a change to the clock style while the page is open, both ways, without a reload',
      () =>
        Effect.gen(function* () {
          const clock = pinnedClock()
          const { open } = yield* openSession(JSON.stringify([{ text: [answer] }]), { env: clock.env })
          const page = yield* open(desktop, clock.browser)
          yield* thread(page, desktop, 'Invented harbour plan')
          yield* appear(page, bare, 'live: starts bare')
          assert.isAbove(yield* count(page, today(bare)), 0, 'the day divider shows the bare hour')
          // The installation changes while this page is open: the message times and the day divider change in place.
          yield* configure(page, 'leading-zero')
          yield* appear(page, padded, 'live: padded after change')
          assert.strictEqual(yield* count(page, bare), 0, 'no bare hour after the change to leading-zero')
          assert.isAbove(yield* count(page, today(padded)), 0, 'the day divider follows to the padded hour')
          // And back again.
          yield* configure(page, 'none')
          yield* appear(page, bare, 'live: bare after change back')
          assert.strictEqual(yield* count(page, padded), 0, 'no padded hour after the change back to none')
        }),
      60_000,
    )
  })
})
