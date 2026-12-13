import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fill, openSession, openSettings, platform, seeAttached, settingsTab, type Viewport } from '@notrecode/web-testing'

/**
 * Owner round 36 (images 10–12) on the real app: General's About sits close under the search with no tall gap; a search
 * folds a plugin that is off under its name with Enable; the section column has a filter of its own.
 * `NOTRECODE_SCREENSHOTS=1` writes `apps/web/artifacts/settings-r36-*.png`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

describe('web: Settings round 36', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'General is compact, a search folds a plugin that is off, and the section column filters, on desktop and phone',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession('[]')
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* openSettings(page, viewport)
            yield* settingsTab(page, 'General')
            yield* seeAttached(page, '#general-about')
            // The About heading to the Basics heading: the column's own rhythm, not a 60 px hole (r36-img10).
            const gap = yield* Effect.promise(() =>
              page.evaluate(() => {
                const facts = document.querySelector('#config-version')?.getBoundingClientRect()
                const next = document.querySelector('#general-basics')?.getBoundingClientRect()
                return facts === undefined || next === undefined ? -1 : next.top - facts.bottom
              }),
            )
            assert.isAtLeast(gap, 0)
            assert.isAtMost(gap, 32, `About to Basics is ${gap}px`)
            yield* paths.shoot(page, `settings-r36-${viewport.name}-01-general.png`)

            yield* fill(page, '#config-search', 'secret vaults')
            yield* seeAttached(page, '[data-plugin-off="secret-vaults"]')
            assert.strictEqual(yield* Effect.promise(() => page.locator('[data-plugin="secret-vaults"] li[data-key]').count()), 0)
            yield* paths.shoot(page, `settings-r36-${viewport.name}-02-search-off.png`)
            yield* fill(page, '#config-search', '')

            if (viewport.name === 'phone') yield* Effect.promise(() => page.locator('#settings-section-back').click())
            yield* fill(page, '#settings-sections-filter', 'usag')
            yield* seeAttached(page, '#settings-sections-island [role="tab"]:has-text("Usage")')
            assert.isAtMost(yield* Effect.promise(() => page.locator('[data-settings-section]').count()), 3)
            yield* paths.shoot(page, `settings-r36-${viewport.name}-03-section-filter.png`)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then two viewports.
      120_000,
    )
  })
})
