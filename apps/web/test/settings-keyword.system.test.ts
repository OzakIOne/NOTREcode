import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem } from 'effect'
import { fill, openMenu, seeAttached, seeVisible, type Viewport } from '@notrecode/web-testing'
import { liveTimeout } from '@notrecode/web-testing/live'
import { LiveSession, LiveSessionLayer } from './fixtures/live-app.ts'

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

const panel = '[data-settings-panel]'
/** The rail's gear (the phone's menu row): Settings opens as a tab, no dialog over the page. */
const openSettings = (page: Page, viewport: Viewport) =>
  Effect.gen(function* () {
    yield* openMenu(page, viewport)
    yield* Effect.promise(() => page.getByRole('button', { name: 'Settings', exact: true }).click())
    yield* seeVisible(page, `${panel} [aria-label="Settings sections"]`, 20_000)
  })

describe('Settings as a tab', () => {
  it.layer(LiveSessionLayer({ script: '[]', env: { NOTRECODE_WEB_SETTINGS_OPENS_IN: 'tab', NOTRECODE_WEB_ENABLE: 'agents' } }), {
    excludeTestServices: true,
    timeout: '90 seconds',
  })(it => {
    it.effect(
      'pin opens Phone lock and keeps the search',
      () =>
        Effect.gen(function* () {
          const { paths, open } = yield* LiveSession
          if (globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1')
            yield* (yield* FileSystem.FileSystem).makeDirectory(`${paths.artifacts}/settings`, { recursive: true })
          for (const viewport of [desktop, phone]) {
            const page = yield* open(viewport)
            yield* openSettings(page, viewport)
            yield* fill(page, '#config-search', 'pin')
            const hit = viewport === desktop ? '[data-settings-hit="plugin:phone-lock"]' : '[data-settings-section="plugin:phone-lock"]'
            yield* seeVisible(page, hit)
            if (viewport === desktop) yield* seeAttached(page, '#config-count[aria-busy="false"]')
            yield* paths.shoot(page, `settings/keyword-${viewport.name}.png`)
            yield* Effect.promise(() => page.locator(hit).click())
            yield* seeVisible(page, '[data-settings-section-panel="plugin:phone-lock"]')
            yield* seeVisible(page, '#settings-back-to-results')
            yield* seeVisible(page, '#phone-lock-none')
            yield* paths.shoot(page, `settings/picked-${viewport.name}.png`)
            yield* Effect.promise(() => page.locator('#settings-back-to-results').click())
            yield* seeVisible(page, '[data-settings-section-panel="search"]')
            assert.strictEqual(yield* Effect.promise(() => page.locator('#config-search').inputValue()), 'pin')
            yield* Effect.promise(() => page.close())
          }
        }),
      liveTimeout,
    )
  })
})
