import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, openSettings, platform, settingsTab, type Viewport } from '@notrecode/web-testing'

/**
 * The usage plugin's view is drawn in two places: its panel kind and its Settings section. Opening Settings while a
 * Usage tab is open crashed the page (Foldkit: duplicate `h.submodel` slotId "Usage@usage", user feedback 2026-11-25
 * item 1); each placement keeps its own instance (the panel's id, the section's slot key).
 */
const desktop: Viewport = { name: 'desktop-light', width: 1280, height: 800, colorScheme: 'light' }

const ready = (page: Page) => Effect.promise(() => page.locator('#thread-view [data-wb-root]:not([data-wb-loading])').waitFor({ timeout: 0 }))
/** The usage plugin's kind asks for the rail (`rail: true`), so its tab is there on a fresh device: showing it draws the panel. */
const openUsage = (page: Page) =>
  Effect.promise(async () => {
    const item = page.locator('[data-wb-rail="left"] [data-wb-rail-item][data-tip="Usage"]')
    await item.waitFor({ timeout: 30_000 })
    await item.click()
  })

describe('usage in a tab and in Settings', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'opens Settings › Usage while a Usage panel is open',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([]))
          const page = yield* open(desktop)
          yield* ready(page)
          yield* openUsage(page)
          yield* Effect.promise(() => page.locator('#open-settings').click())
          yield* Effect.promise(() => page.getByRole('dialog').getByRole('tab', { name: 'Usage', exact: true }).click())
          // Nothing was recorded in this session, so the page names the first step and draws no chart.
          yield* Effect.promise(() => page.getByRole('dialog').getByText('No model call in this window').waitFor({ timeout: 0 }))
          yield* paths.shoot(page, 'desktop-usage-settings-01-both.png')
          // The panel behind the dialog still draws its own Usage view.
          // It mounts on its own schedule: wait for it instead of counting at once (counting raced it, 2 runs in 6).
          yield* Effect.promise(() =>
            page.locator('[data-wb-body] #usage').getByText('No model call in this window').waitFor({ state: 'attached', timeout: 0 }),
          )
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
          yield* Effect.promise(() => page.close())
        }),
      // Justified: one dev process and Chromium.
      60_000,
    )
  })
})

/**
 * The island's chunk is what a first open waits for: the shell drew an empty div until it arrived, so Settings › Usage
 * was a blank box for about a second (QA 2026-11-28 item 3). A plugin's Settings section draws one busy line meanwhile
 * (the layout's slot `loading`); the request is held here so the window is the test's to observe, on the desktop and on
 * a phone.
 */
describe('Settings › Usage while its island chunk loads', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'says it is reading usage while the chunk loads, then settles into the panel',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([]))
          // Each page holds the island's own chunk, so the window between the click and the panel is the test's to
          // observe. Routing a page turns its HTTP cache off, so the phone's pass pays the load a first open pays.
          for (const viewport of [desktop, { name: 'phone', width: 390, height: 844, touch: true }] as const) {
            const page = yield* open(viewport)
            const held = yield* Effect.promise(() => {
              let release = () => {}
              const waiting = new Promise<void>(resolve => {
                release = resolve
              })
              return page
                .route('**/ui/usage*', async route => {
                  await waiting
                  await route.continue()
                })
                .then(() => release)
            })
            yield* openSettings(page, viewport)
            yield* settingsTab(page, 'Usage')
            // Held: the section is drawn, its busy line says the read has not run, and it claims nothing about usage.
            const busy = page.getByRole('dialog').locator('[data-settings-section="usage"] [aria-busy="true"]')
            yield* Effect.promise(() => busy.waitFor({ state: 'visible', timeout: 10_000 }))
            yield* Effect.promise(async () => {
              assert.strictEqual(await busy.innerText(), 'Loading…', 'the section says it is loading, not a blank box')
            })
            yield* paths.shoot(page, `usage-loading-${viewport.name}.png`)
            held()
            // The settled panel is asserted on the desktop pass; the phone pass pays the same first open to observe the
            // busy line the finding is about.
            if (viewport === desktop)
              yield* Effect.promise(() => page.getByRole('dialog').getByText('No model call in this window').waitFor({ timeout: 30_000 }))
            assert.deepStrictEqual(pageErrors, [], 'no page errors')
            yield* Effect.promise(() => page.close())
          }
        }).pipe(Effect.scoped),
      // One dev process and two Chromium pages, one after the other.
      90_000,
    )
  })
})
