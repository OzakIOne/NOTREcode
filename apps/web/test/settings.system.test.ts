import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem } from 'effect'
import { fill, openMenu, seeAttached, seeGone, seeVisible, type Viewport } from '@notrecode/web-testing'
import { liveTimeout } from '@notrecode/web-testing/live'
import { LiveSession, LiveSessionLayer } from './fixtures/live-app.ts'

/**
 * Settings as DSH's settings page (owner rounds 7 and 12): it opens as a tab by default, its search finds a setting by
 * the words of its description, Modified lists a changed setting and Reset puts it back, and a plugin's section leaves
 * the list with its plugin. General opens on its own settings under topic headings with Light / Dark / System cards, a
 * plugin's group folds from its head, and a row's ⋯ keeps it in the sidebar or a folder (owner round 13 items 10, 11, 14).
 * Boxes, tones, fills and heads that stay while a column scrolls are measured in `settings-boxes.system.test.ts`.
 * Screenshots: `apps/web/artifacts/settings/` and `settings-r13/` (`NOTRECODE_SCREENSHOTS=1`).
 *
 * The cases share one server, so the one that turns plugins on and off comes last.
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
    yield* seeVisible(page, `${panel} [aria-label="Settings sections"]`, 20_000)
  })

describe('Settings as a tab', () => {
  it.layer(LiveSessionLayer({ script: '[]', env: { NOTRECODE_WEB_SETTINGS_OPENS_IN: 'tab', NOTRECODE_WEB_ENABLE: 'agents' } }), {
    excludeTestServices: true,
    timeout: '90 seconds',
  })(it => {
    it.effect(
      'General shows its topics open and a group folds from its head; a row keeps to the sidebar, moves folders and opens its page',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* LiveSession
          if (globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1')
            yield* (yield* FileSystem.FileSystem).makeDirectory(`${paths.artifacts}/settings-r13`, { recursive: true })
          const page = yield* open(desktop)
          const shoot = (name: string) => paths.shoot(page, `settings-r13/settings-desktop-${name}.png`)
          yield* openSettings(page, desktop)
          yield* seeVisible(page, `${panel} [data-settings-section="plugin:webmcp.settings"]`, 20_000)

          // General: its topics open, Appearance as three cards.
          for (const topic of ['Basics', 'Appearance', 'Transcript']) yield* seeVisible(page, `${panel} [data-general-topic="${topic}"]`, 20_000)
          yield* seeVisible(page, `${panel} li[data-key="web.busyEnter"]`)
          assert.strictEqual(yield* Effect.promise(() => page.locator(`${panel} [role="radiogroup"][aria-label="Appearance"] [role="radio"]`).count()), 3)
          yield* seeAttached(page, `${panel} [data-theme-mode="system"][aria-checked="true"]`)
          yield* Effect.promise(() => page.mouse.move(0, 0))
          yield* shoot('01-general')
          yield* Effect.promise(() => page.locator(`${panel} [data-theme-mode="dark"]`).click())
          yield* seeAttached(page, `${panel} [data-theme-mode="dark"][aria-checked="true"]`)
          yield* shoot('02-general-dark')
          yield* Effect.promise(() => page.locator(`${panel} [data-theme-mode="system"]`).click())
          yield* seeAttached(page, `${panel} [data-theme-mode="system"][aria-checked="true"]`)

          // A plugin's group folds from its whole head: the button spans the group, with a chevron in it.
          const toggle = `${panel} #config-group-runtime`
          yield* seeVisible(page, toggle, 20_000)
          assert.strictEqual(yield* Effect.promise(() => page.locator(toggle).getAttribute('aria-expanded')), 'false')
          yield* Effect.promise(() => page.locator(`${toggle} [id$="-count"]`).click())
          yield* seeAttached(page, `${toggle}[aria-expanded="true"]`)

          // A row's ⋯: Keep in sidebar puts the section on the left rail, then into a new folder and out of it again.
          const row = `${panel} [data-settings-section="plugin:profile"]`
          const more = `${panel} [data-settings-more="plugin:profile"]`
          const railProfile = '[data-wb-rail="left"] [data-wb-rail-item]:has-text("Profile")'
          const railFolder = '[data-wb-rail="left"] [data-wb-rail-folder]'
          const menu = `${panel} [data-settings-menu="plugin:profile"]`
          const menuItem = (item: string) => `${menu} [data-settings-menu-item="${item}"]`
          yield* Effect.promise(() => page.locator(row).scrollIntoViewIfNeeded())
          yield* Effect.promise(() => page.locator(row).hover())
          yield* Effect.promise(() => page.locator(more).click())
          yield* seeVisible(page, menuItem('keep'))
          yield* shoot('04-row-menu')
          yield* Effect.promise(() => page.locator(menuItem('keep')).click())
          yield* seeAttached(page, railProfile)
          yield* seeGone(page, menu)
          yield* Effect.promise(() => page.locator(more).click())
          yield* Effect.promise(() => page.locator(menuItem('move')).click())
          yield* Effect.promise(() => page.locator(menuItem('new-folder')).click())
          // A new folder opens on its name field. Its focus must land first: arriving later, it closes the next menu.
          yield* seeAttached(page, `${railFolder} [id^="wb-folder-name-"]:focus`)
          yield* seeGone(page, menu)
          yield* Effect.promise(() => page.locator(more).click())
          yield* seeVisible(page, menuItem('remove-folder'))
          yield* shoot('05-row-menu-in-folder')
          yield* Effect.promise(() => page.locator(menuItem('remove-folder')).click())
          yield* seeGone(page, railFolder)
          yield* seeGone(page, menu)
          yield* Effect.promise(() => page.locator(more).click())
          yield* seeVisible(page, menuItem('unkeep'))
          assert.strictEqual(yield* Effect.promise(() => page.locator(menuItem('remove-folder')).count()), 0, 'out of its folder')
          yield* Effect.promise(() => page.locator(menuItem('unkeep')).click())
          yield* seeGone(page, railProfile)

          // A row that opens a page elsewhere ends with ↗ and opens it in the layout (DSH's Agent directory).
          const directory = `${panel} [data-settings-section="plugin:agents.directory"]`
          yield* seeAttached(page, `${directory} [data-settings-opens="agents"]`)
          yield* Effect.promise(() => page.locator(directory).click())
          yield* seeVisible(page, '[data-wb-tab]:has-text("Agents")', 20_000)
          yield* Effect.promise(() => page.close())

          // A phone: the list, then General pushed.
          const small = yield* open(phone)
          const shootPhone = (name: string) => paths.shoot(small, `settings-r13/settings-phone-${name}.png`)
          yield* openSettings(small, phone)
          yield* shootPhone('01-list')
          // New floats beside Modified on the tab. A tap must still reach the filter.
          for (const pressed of ['true', 'false']) {
            yield* Effect.promise(() => small.locator('#config-modified').tap())
            yield* seeAttached(small, `#config-modified[aria-pressed="${pressed}"]`)
          }
          yield* Effect.promise(() => small.locator(`${panel} [data-settings-section="general"]`).click())
          yield* seeVisible(small, `${panel} [data-general-topic="Appearance"]`, 20_000)
          yield* shootPhone('02-general')
          yield* Effect.promise(() => small.close())
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      liveTimeout,
    )

    it.effect(
      'opens from the rail as a tab; search, Modified and Reset work; a disabled plugin’s section leaves',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors, invoke } = yield* LiveSession
          const page = yield* open(desktop)
          const shoot = (name: string) => paths.shoot(page, `settings/settings-desktop-${name}.png`)
          yield* openSettings(page, desktop)
          assert.strictEqual(yield* Effect.promise(() => page.getByRole('dialog').count()), 0, 'no dialog over the page')
          assert.isAtLeast(yield* Effect.promise(() => page.getByRole('tab', { name: 'Settings' }).count()), 1, 'Settings is a tab in the layout')
          // The plugins' sections arrive with the page's plugin UI.
          yield* seeVisible(page, section('plugin:webmcp.settings'), 20_000)
          // General beside the plugins' own (Plugins is plugin-manager's, Profile is config's, Usage is usage's).
          for (const value of ['general', 'plugin:plugins', 'plugin:profile', 'plugin:usage', 'plugin:ai-accounts.accounts', 'plugin:ai-accounts.harnesses'])
            yield* seeVisible(page, section(value))
          // Budgets' and Tracing's settings are listed with their plugins, and both are off until turned on (a Plugins row).
          assert.strictEqual(yield* Effect.promise(() => page.locator(section('config:budgets')).count()), 0, 'no Budgets while budgets is off')
          assert.strictEqual(yield* Effect.promise(() => page.locator(section('config:tracing')).count()), 0, 'no Tracing while tracing is off')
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
          yield* invoke('config.set', { key: 'web.toolCalls', value: 'open' })
          yield* Effect.promise(() => page.locator('#config-modified').click())
          yield* seeAttached(page, '#config-modified[aria-pressed="true"]')
          yield* seeVisible(page, `${row('web.toolCalls')}[data-modified="true"]`, 20_000)
          // The list keeps the sections holding a changed setting: General holds the web UI's.
          yield* seeVisible(page, section('general'), 20_000)
          yield* shoot('03-modified')
          yield* Effect.promise(() => page.locator(row('web.toolCalls')).getByRole('button', { name: 'Reset' }).click())
          yield* seeGone(page, row('web.toolCalls'))
          yield* Effect.promise(() => page.locator('#config-modified').click())

          // A section is listed only while its plugin is on.
          yield* invoke('plugins.enable', { id: 'budgets' })
          yield* seeVisible(page, section('config:budgets'), 20_000)
          yield* invoke('plugins.disable', { id: 'webmcp' })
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
      liveTimeout,
    )
  })
})
