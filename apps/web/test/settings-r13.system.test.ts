import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem } from 'effect'
import { openMenu, openSession, platform, seeAttached, seeGone, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * Settings to DSH's (owner round 13 items 10, 11, 14): General opens on its own settings under topic headings with
 * Light / Dark / System cards, every plugin's group folds from its whole head behind a chevron, each heading's glyphs
 * take its own tone, and the section's head and the list's switch stay put while their column scrolls. Screenshots:
 * `apps/web/artifacts/settings-r13/` (`NOTRECODE_SCREENSHOTS=1`), beside DSH's in the owner's round 13 images 12 and 16.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }
const panel = '[data-settings-panel]'

const openSettings = (page: Page, viewport: Viewport) =>
  Effect.gen(function* () {
    yield* openMenu(page, viewport)
    yield* Effect.promise(() => page.getByRole('button', { name: 'Settings', exact: true }).click())
    yield* seeVisible(page, `${panel} [role="tablist"][aria-label="Settings sections"]`, 20_000)
  })

const top = (page: Page, selector: string) =>
  Effect.promise(() =>
    page
      .locator(selector)
      .first()
      .evaluate(element => element.getBoundingClientRect().top),
  )

describe('Settings as DSH draws it', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'General shows its topics open, groups fold from their whole head, tones per heading, heads stay while columns scroll',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession('[]', { env: { NOTRECODE_WEB_SETTINGS_OPENS_IN: 'tab', NOTRECODE_WEB_ENABLE: 'agents' } })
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
          const widths = yield* Effect.promise(() =>
            page.locator(toggle).evaluate(button => ({
              button: button.getBoundingClientRect().width,
              group: button.closest('[data-plugin]')?.getBoundingClientRect().width ?? 0,
              chevron: button.querySelector('[aria-hidden="true"]') !== null,
            })),
          )
          assert.isAtLeast(widths.button, widths.group - 1, 'the whole head is the hit area')
          assert.isTrue(widths.chevron, 'the head shows its chevron')
          assert.strictEqual(yield* Effect.promise(() => page.locator(toggle).getAttribute('aria-expanded')), 'false')
          yield* Effect.promise(() => page.locator(`${toggle} [id$="-count"]`).click())
          yield* seeAttached(page, `${toggle}[aria-expanded="true"]`)

          // The head stays at the panel's top while the settings scroll under it.
          const headBefore = yield* top(page, `${panel} [data-settings-head]`)
          yield* Effect.promise(() => page.locator(`${panel} #settings-section-panel`).evaluate(element => element.scrollBy(0, 800)))
          yield* Effect.promise(() => page.waitForFunction(() => (document.querySelector('#settings-section-panel')?.scrollTop ?? 0) > 200))
          const panelTop = yield* top(page, `${panel} #settings-section-panel`)
          const headAfter = yield* top(page, `${panel} [data-settings-head]`)
          assert.isAtMost(Math.abs(headAfter - panelTop), 1, `the head sticks to the panel's top (was ${headBefore})`)
          yield* seeVisible(page, `${panel} #config-search`)
          yield* shoot('03-scrolled')

          // Each heading's glyphs take its own tone; the list scrolls under the fixed origin switch.
          const tones = yield* Effect.promise(() =>
            page.locator(`${panel} [data-settings-group]`).evaluateAll(groups =>
              groups.map(group => {
                const glyph = group.querySelector('[data-settings-section] [aria-hidden="true"]')
                return glyph === null ? '' : getComputedStyle(glyph).backgroundColor
              }),
            ),
          )
          assert.isAbove(new Set(tones.filter(tone => tone !== '')).size, 2, `headings wear different tones: ${tones.join(', ')}`)
          const switchBefore = yield* top(page, `${panel} [aria-label="Which sections"]`)
          yield* Effect.promise(() =>
            page.locator(`${panel} [role="tablist"][aria-label="Settings sections"]`).evaluate(list => list.parentElement?.scrollBy(0, 400)),
          )
          assert.strictEqual(yield* top(page, `${panel} [aria-label="Which sections"]`), switchBefore, 'the origin switch stays while the list scrolls')

          // A row's ⋯: Keep in sidebar puts the section on the left rail, then into a new folder and out of it again.
          const row = `${panel} [data-settings-section="plugin:profile"]`
          const more = `${panel} [data-settings-more="plugin:profile"]`
          const railProfile = '[data-wb-rail="left"] [data-wb-rail-item]:has-text("Profile")'
          const menuItem = (item: string) => `${panel} [data-settings-menu="plugin:profile"] [data-settings-menu-item="${item}"]`
          yield* Effect.promise(() => page.locator(row).scrollIntoViewIfNeeded())
          yield* Effect.promise(() => page.locator(row).hover())
          yield* Effect.promise(() => page.locator(more).click())
          yield* seeVisible(page, menuItem('keep'))
          yield* shoot('04-row-menu')
          yield* Effect.promise(() => page.locator(menuItem('keep')).click())
          yield* seeAttached(page, railProfile)
          yield* Effect.promise(() => page.locator(more).click())
          yield* Effect.promise(() => page.locator(menuItem('move')).click())
          yield* Effect.promise(() => page.locator(menuItem('new-folder')).click())
          yield* Effect.promise(() => page.locator(more).click())
          yield* seeVisible(page, menuItem('remove-folder'))
          yield* shoot('05-row-menu-in-folder')
          yield* Effect.promise(() => page.locator(menuItem('remove-folder')).click())
          yield* Effect.promise(() => page.locator(more).click())
          yield* seeVisible(page, menuItem('unkeep'))
          assert.strictEqual(yield* Effect.promise(() => page.locator(menuItem('remove-folder')).count()), 0, 'out of its folder')
          yield* Effect.promise(() => page.locator(menuItem('unkeep')).click())
          yield* seeGone(page, railProfile)

          // A row that opens a page elsewhere ends with ↗ and opens it in the layout (DSH's Agent directory).
          const directory = `${panel} [data-settings-section="plugin:agents.directory"]`
          yield* seeAttached(page, `${directory} [data-settings-opens="agents"]`)
          yield* Effect.promise(() => page.locator(directory).click())
          yield* seeVisible(page, '[role="tab"]:has-text("Agents")', 20_000)
          yield* Effect.promise(() => page.close())

          // A phone: the list, then General pushed.
          const small = yield* open(phone)
          const shootPhone = (name: string) => paths.shoot(small, `settings-r13/settings-phone-${name}.png`)
          yield* openSettings(small, phone)
          yield* shootPhone('01-list')
          yield* Effect.promise(() => small.locator(`${panel} [data-settings-section="general"]`).click())
          yield* seeVisible(small, `${panel} [data-general-topic="Appearance"]`, 20_000)
          yield* shootPhone('02-general')
          yield* Effect.promise(() => small.close())
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // One dev process and one Chromium; every wait is a DOM signal, so this only bounds a hang.
      120_000,
    )
  })
})
