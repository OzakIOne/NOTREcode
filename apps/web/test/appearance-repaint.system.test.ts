import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { openSession, openSettings, platform, seeAttached, settingsTab, type Viewport } from '@notrecode/web-testing'

/**
 * Settings › Appearance repaints the page on every pick, not only the first one or two: each card writes `web.theme`,
 * and the page follows that setting through `config.changes`. `NOTRECODE_SCREENSHOTS=1` writes
 * `apps/web/artifacts/appearance-repaint/<step>.png`.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

describe('web: Settings › Appearance', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'Light and Dark repaint the page on every pick',
      () =>
        Effect.gen(function* () {
          const { paths, open } = yield* openSession('[]')
          const page = yield* open(desktop)
          yield* openSettings(page, desktop)
          yield* settingsTab(page, 'General')
          for (const [step, mode] of (['dark', 'light', 'dark', 'light'] as const).entries()) {
            yield* Effect.promise(() => page.locator(`[data-theme-mode="${mode}"]`).click())
            yield* seeAttached(page, `[data-theme-mode="${mode}"][aria-checked="true"]`)
            yield* seeAttached(page, `html[data-scheme="${mode}"]`)
            yield* paths.shoot(page, `appearance-repaint/0${step + 1}-${mode}.png`)
          }
        }).pipe(Effect.scoped),
      // Justified: one dev process and a browser.
      120_000,
    )
  })
})
