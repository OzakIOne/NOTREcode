import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { fill, notreCli, openMenu, openSession, platform, seeAttached, seeGone, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * Settings as DSH's settings page (owner rounds 7 and 12): it opens as a tab by default, its search finds a setting by
 * the words of its description, Modified lists a changed setting and Reset puts it back, and a plugin's section leaves
 * the list with its plugin. Screenshots: `apps/web/artifacts/settings/` (`NOTRECODE_SCREENSHOTS=1`).
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

const panel = '[data-settings-panel]'
const row = (key: string) => `${panel} li[data-key="${key}"]`
const section = (value: string) => `${panel} [data-settings-section="${value}"]`

/** The rail's gear (the phone's menu row): Settings opens as a tab, no dialog over the page. */
const openSettings = (page: Page, viewport: Viewport) =>
  Effect.gen(function* () {
    yield* openMenu(page, viewport)
    yield* Effect.promise(() => page.getByRole('button', { name: 'Settings', exact: true }).click())
    yield* seeVisible(page, `${panel} [role="tablist"][aria-label="Settings sections"]`, 20_000)
  })

describe('Settings as a tab', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'opens from the rail as a tab; search, Modified and Reset work; a disabled plugin’s section leaves',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors, home } = yield* openSession('[]', { env: { NOTRECODE_WEB_SETTINGS_OPENS_IN: 'tab' } })
          const page = yield* open(desktop)
          const shoot = (name: string) => paths.shoot(page, `settings/settings-desktop-${name}.png`)
          yield* openSettings(page, desktop)
          assert.strictEqual(yield* Effect.promise(() => page.getByRole('dialog').count()), 0, 'no dialog over the page')
          assert.isAtLeast(yield* Effect.promise(() => page.getByRole('tab', { name: 'Settings' }).count()), 1, 'Settings is a tab in the layout')
          // The plugins' sections arrive with the page's plugin UI.
          yield* seeVisible(page, section('plugin:webmcp.settings'), 20_000)
          // The shell's own two sections beside the plugins' (Profile is config's, Usage is usage's).
          for (const value of ['general', 'plugins', 'plugin:profile', 'plugin:usage', 'plugin:ai-accounts.accounts', 'plugin:ai-accounts.harnesses'])
            yield* seeVisible(page, section(value))
          // Budgets and Traces are their plugins' sections, and both plugins are off until turned on (a Plugins row).
          assert.strictEqual(yield* Effect.promise(() => page.locator(section('plugin:budgets')).count()), 0, 'no Budgets while budgets is off')
          assert.strictEqual(yield* Effect.promise(() => page.locator(section('plugin:traces')).count()), 0, 'no Traces while tracing is off')
          yield* seeVisible(page, `${panel} #settings-section-title`)
          yield* seeAttached(page, `${panel} #config-count[aria-busy="false"]`)
          // A wide screen opens Settings with the caret in its search (dogfood #15).
          yield* Effect.promise(() => page.waitForFunction(() => document.activeElement?.id === 'config-search', undefined, { timeout: 10_000 }))
          yield* shoot('01-general')

          // The search reads every setting's description: these words are only in web.busyEnter's.
          yield* fill(page, '#config-search', 'queue the message')
          yield* seeAttached(page, `${panel} [data-settings-section-panel="search"]`)
          yield* seeVisible(page, row('web.busyEnter'), 20_000)
          assert.strictEqual(yield* Effect.promise(() => page.locator(row('web.toolCalls')).count()), 0)
          yield* shoot('02-search')
          yield* fill(page, '#config-search', '')

          // A changed setting: Modified lists it, Reset puts it back to its default and out of the list.
          yield* notreCli(home, ['config', 'set', 'web.toolCalls', 'open'])
          // Modified sits on the search's own surface until pressed, then takes the toggles' active fill (dogfood #16).
          const fills = () =>
            Effect.promise(() =>
              page.evaluate(() => ({
                search: getComputedStyle(document.querySelector('#config-search') ?? document.body).backgroundColor,
                modified: getComputedStyle(document.querySelector('#config-modified') ?? document.body).backgroundColor,
              })),
            )
          const resting = yield* fills()
          assert.strictEqual(resting.modified, resting.search, 'unpressed Modified reads as part of the search row')
          yield* Effect.promise(() => page.locator('#config-modified').click())
          yield* seeAttached(page, '#config-modified[aria-pressed="true"]')
          yield* Effect.promise(() => page.mouse.move(0, 0))
          // The same button stays across the press (owner round 13 item 12), so its fill eases in: wait for it to settle.
          yield* Effect.promise(() =>
            page.waitForFunction(
              color => getComputedStyle(document.querySelector('#config-modified') ?? document.body).backgroundColor !== color,
              resting.modified,
              { timeout: 5_000 },
            ),
          )
          assert.notStrictEqual((yield* fills()).modified, resting.modified, 'pressed Modified fills differently from the search row')
          yield* seeVisible(page, `${row('web.toolCalls')}[data-modified="true"]`, 20_000)
          // The list keeps the sections holding a changed setting: General holds the web UI's.
          yield* seeVisible(page, section('general'), 20_000)
          yield* shoot('03-modified')
          yield* Effect.promise(() => page.locator(row('web.toolCalls')).getByRole('button', { name: 'Reset' }).click())
          yield* seeGone(page, row('web.toolCalls'))
          yield* Effect.promise(() => page.locator('#config-modified').click())

          // A section is listed only while its plugin is on.
          yield* notreCli(home, ['plugins', 'enable', 'budgets'])
          yield* seeVisible(page, section('plugin:budgets'), 20_000)
          yield* notreCli(home, ['plugins', 'disable', 'webmcp'])
          yield* seeGone(page, section('plugin:webmcp.settings'))
          yield* Effect.promise(() => page.close())

          // A phone: the list full screen, a section pushed behind Back.
          const small = yield* open(phone)
          const shootPhone = (name: string) => paths.shoot(small, `settings/settings-phone-${name}.png`)
          yield* openSettings(small, phone)
          yield* shootPhone('01-list')
          yield* Effect.promise(() => small.locator(section('general')).click())
          yield* seeVisible(small, `${panel} #settings-section-back`)
          yield* seeVisible(small, `${panel} [data-settings-section-panel="general"]`)
          yield* seeAttached(small, `${panel} #config-count[aria-busy="false"]`)
          yield* shootPhone('02-general')
          yield* Effect.promise(() => small.close())
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // One dev process (runtime + SQLite + Vite) and one Chromium; every wait is a DOM signal, so this only bounds a hang.
      120_000,
    )
  })
})
