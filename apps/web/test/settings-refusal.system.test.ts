import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem } from 'effect'
import { fill, openMenu, press, seeText, seeVisible, type Viewport } from '@notrecode/web-testing'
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
      'a saved setting reports why it is not serving',
      () =>
        Effect.gen(function* () {
          const { paths, open, home } = yield* LiveSession
          if (globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1')
            yield* (yield* FileSystem.FileSystem).makeDirectory(`${paths.artifacts}/settings`, { recursive: true })
          for (const viewport of [desktop, phone]) {
            const page = yield* open(viewport)
            yield* openSettings(page, viewport)
            if (viewport === phone) yield* Effect.promise(() => page.locator('[data-settings-section="general"]').click())
            yield* seeVisible(page, '#setting-web-fontSize', 20_000)
            if (viewport === desktop) {
              // An earlier edit already prevents federation from starting on this ephemeral port.
              const fs = yield* FileSystem.FileSystem
              const file = `${home}/config.json`
              const prior = JSON.parse(yield* fs.readFileString(file))
              yield* fs.writeFileString(
                file,
                JSON.stringify({
                  ...prior,
                  server: { ...prior.server, port: 0 },
                  plugins: { ...prior.plugins, builtin: { ...prior.plugins?.builtin, federation: { enabled: true } } },
                }),
              )
            }
            yield* fill(page, '#setting-web-fontSize', viewport === desktop ? '17' : '18')
            yield* press(page, '#setting-web-fontSize', 'Enter')
            yield* seeText(page, '#config-notice', 'Not applied yet')
            const notice = page.locator('#config-notice')
            assert.include(yield* Effect.promise(() => notice.innerText()), 'federation.publicUrl')
            yield* Effect.promise(() => notice.scrollIntoViewIfNeeded())
            yield* paths.shoot(page, `settings/refusal-${viewport.name}.png`)
            yield* Effect.promise(() => page.close())
          }
        }),
      liveTimeout,
    )
  })
})
