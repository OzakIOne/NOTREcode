import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openMenu, platform, seeAttached, seeGone, seeVisible, type Viewport } from '@notrecode/web-testing'
import { liveTimeout } from '@notrecode/web-testing/live'
import { openLiveSession } from './fixtures/live-app.ts'

/**
 * r85 forms, item 5: a settings section ends with an `Open …` row for a view its plugin declares, read from the
 * contributions the layout registered (never a list in the shell). Desktop opens it where the settings are; a phone has
 * no room beside them, so the row is offered disabled there. The plugin manager's Packs opens alone, so its page is what
 * the row offers (`plugin-manager` is off by default, so the seed turns it on).
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

const panel = '[data-settings-panel]'
const section = (value: string) => `${panel} [data-settings-section="${value}"]`
/** The row a shown section ends with: the section panel's own, not a row a covered section left behind. */
const openRow = `${panel} [data-settings-section-panel] [data-settings-open]`

const openSettings = (page: Page, viewport: Viewport) =>
  Effect.gen(function* () {
    yield* openMenu(page, viewport)
    yield* Effect.promise(() => page.getByRole('button', { name: 'Settings', exact: true }).first().click())
    yield* seeVisible(page, `${panel} [aria-label="Settings sections"]`, 20_000)
  })

describe('a settings section opens a view its plugin declares', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the row names its plugin’s view, and pressing it opens that view',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openLiveSession('[]', {
            env: { NOTRECODE_WEB_SETTINGS_OPENS_IN: 'tab', NOTRECODE_WEB_ENABLE: 'plugin-manager' },
          })
          const page = yield* open(desktop)
          yield* openSettings(page, desktop)
          // The shell's Plugins section is the plugin manager's page: its views are what the row offers.
          yield* seeVisible(page, section('plugin:plugins'), 30_000)
          yield* Effect.promise(() => page.locator(section('plugin:plugins')).click())
          // A phone draws the section under its list, aria-hidden until pushed, so the panel is only attached there.
          yield* seeAttached(page, `${panel} [data-settings-section-panel="plugin:plugins"]`)
          // Packs is the plugin manager's first view that opens alone (a plugin's page needs a plugin to show).
          yield* seeAttached(page, `${openRow}[data-settings-open="packs"][aria-disabled="false"]`)
          yield* Effect.promise(() => page.locator(panel).getByRole('button', { name: 'Open Packs beside the settings', exact: true }).click())
          // The layout splits the settings' group and draws the view in the new tab, next to the Settings tab.
          yield* seeVisible(page, '#packs-panel', 20_000)
          yield* seeGone(page, '[role="dialog"] [data-settings-expanded]')
          yield* paths.shoot(page, 'settings/settings-open-01-row.png')
          yield* Effect.promise(() => page.close())
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      liveTimeout,
    )

    it.effect(
      'a phone offers the same row, saying it opens on a wider screen',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors } = yield* openLiveSession('[]', { env: { NOTRECODE_WEB_SETTINGS_OPENS_IN: 'tab', NOTRECODE_WEB_ENABLE: 'plugin-manager' } })
          const page = yield* open(phone)
          yield* openSettings(page, phone)
          // A phone shows the list alone: one section is picked from it, which pushes that section's panel over it.
          yield* Effect.promise(() => page.locator(`[data-settings-section="plugin:plugins"]`).first().click())
          yield* seeVisible(page, `${panel} [data-settings-section-panel="plugin:plugins"]`, 15_000)
          yield* seeAttached(page, `${openRow}[data-settings-open="packs"][aria-disabled="true"][disabled]`)
          yield* Effect.promise(() => page.close())
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      liveTimeout,
    )
  })
})
