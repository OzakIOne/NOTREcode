import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { fill, openSession, openSettings, platform, press, pressKey, seeAttached, seeText, settingsTab, type Viewport } from '@notrecode/web-testing'

/**
 * The model a thread runs on, and the swap that changed it, on the real app at 1280 and 390 px (owner ask, 2026-11-29
 * 15:58: "does each thread show which model they're using & when they swapped"). The header chip names the thread's
 * model, and the timeline carries a notice row per change, old → new with the reason.
 *
 * The swap is a real failover: `models.fallbacks` chains `scripted/default` to `scripted/alt` (written from Settings ›
 * General, which the runtime applies live), the first answer lands on the default, and the next call is rate-limited, so
 * the chain answers on the fallback. The chip keeps naming the model the thread asks for — the next turn tries it again —
 * while the notice row names the model that actually answered, so the two disagree for exactly one turn.
 * `apps/tui/test/model-change-frame.test.ts` is the same proof on an 80x24 frame.
 * `NOTRECODE_SCREENSHOTS=1` writes `apps/web/artifacts/model-change-{desktop,phone}-0{1-model,2-failover}.png`.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }
const viewports: ReadonlyArray<Viewport> = [desktop, phone]

const answer = (who: string) => ({ text: [`The ${who} answered.`] })
/** Per viewport: the first answer on the default model, the rate-limited call, and the fallback's answer. */
const script = JSON.stringify(viewports.flatMap(() => [answer('primary'), { fail: 'rate-limited' }, answer('backup')]))

/** The row Settings › General draws for one setting, once the search narrows the list to it. */
const row = (key: string) => `li[data-key="${key}"]`

/** Leaves the field, so the browser fires `change` and the view commits the value (and writes it). */
const commit = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).blur())

/**
 * The two settings the failover needs, from the settings form a person uses: `models.retry.retries` 0, because a retry
 * happens inside the chain and would answer on the same model, then one chain `scripted/default → scripted/alt`. Both
 * inner items are added before either is filled, so the only chain the Schema accepts is the finished one: exactly one
 * `Saved models.fallbacks` notice, which is the wait.
 */
const configureFailover = (page: Page) =>
  Effect.gen(function* () {
    yield* openSettings(page, desktop)
    yield* settingsTab(page, 'General')
    yield* fill(page, '#config-search', 'retry')
    yield* seeAttached(page, row('models.retry'))
    yield* fill(page, '#setting-models-retry--retries', '0')
    yield* commit(page, '#setting-models-retry--retries')
    yield* seeText(page, '#config-notice', 'Saved models.retry')

    yield* fill(page, '#config-search', 'fallbacks')
    yield* seeAttached(page, row('models.fallbacks'))
    const chain = () => page.locator(`${row('models.fallbacks')} [data-setting-list]`)
    yield* Effect.promise(() => chain().first().locator('button[data-setting-add]').click())
    yield* Effect.promise(() => chain().nth(1).locator('button[data-setting-add]').click())
    yield* Effect.promise(() => chain().nth(1).locator('button[data-setting-add]').click())
    yield* fill(page, '#setting-models-fallbacks--0--0', 'scripted/default')
    yield* commit(page, '#setting-models-fallbacks--0--0')
    yield* fill(page, '#setting-models-fallbacks--0--1', 'scripted/alt')
    yield* commit(page, '#setting-models-fallbacks--0--1')
    yield* seeText(page, '#config-notice', 'Saved models.fallbacks')
    yield* pressKey(page, 'Escape')
  })

/**
 * A timeline notice row carrying `text`, waited on with its own bound: the row is one `<p>` in the timeline with no id of
 * its own, so a missing one names the whole transcript instead of hanging until the test's deadline.
 */
const seeNotice = (page: Page, text: string) =>
  Effect.promise(() =>
    page
      .locator('#messages', { hasText: text })
      .waitFor({ timeout: 30_000 })
      .then(
        () => undefined,
        async cause => {
          const drawn = await page
            .locator('#messages')
            .innerText()
            .catch(() => 'no timeline')
          throw new Error(`waiting for the notice "${text}": ${String(cause.message).split('\n')[0]} — the timeline drew: ${drawn.replaceAll('\n', ' | ')}`)
        },
      ),
  )

const modelNotice = 'Model scripted/default'
const failoverNotice = 'Model scripted/default → scripted/alt (failover: scripted/default failed: rate-limited)'

describe('web: a thread shows the model it runs on and the failover that changed it', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'names the model in the header chip, then draws the failover as a timeline notice at 1280 and 390 px',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          // The fallback chain is written once, on the desktop page, before any turn: a write swaps a generation, which
          // restarts the scripted provider, so the scripted turns are only spent once the configuration has settled.
          const first = yield* open(desktop)
          yield* configureFailover(first)

          for (const viewport of viewports) {
            const page = viewport === desktop ? first : yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `model-change-${viewport.name}-${name}.png`)

            // The first answer records its model: the chip names it, and the timeline says which model answered.
            yield* fill(page, '#message-draft', `Say hi (${viewport.name})`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'The primary answered.')
            yield* seeText(page, '#model-chip', 'scripted/default')
            yield* seeNotice(page, modelNotice)
            yield* shoot('01-model')

            // The next call is rate-limited, so the chain answers on the fallback: the timeline says old → new and why.
            yield* fill(page, '#message-draft', 'Now fail over')
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'The backup answered.')
            yield* seeNotice(page, failoverNotice)
            // The chip still names the model the thread asks for: the next turn tries it again, and the notice above is
            // what says another one answered this time.
            yield* seeText(page, '#model-chip', 'scripted/default')
            yield* shoot('02-failover')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // One dev process (runtime + SQLite + Vite), one Chromium and two generations built by the config writes, then two
      // scripted turns per viewport; every wait is a DOM signal, so this deadline only bounds a hung run.
      120_000,
    )
  })
})
