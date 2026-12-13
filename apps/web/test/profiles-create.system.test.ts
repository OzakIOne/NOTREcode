import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path } from 'effect'
import { centerGroup, fill, openSession, openSettings, pickOption, platform, pressKey, seeVisible, settingsTab, type Viewport } from '@notrecode/web-testing'

/**
 * Settings › Profile's Create form, in the browser (plans/17 UP1, UP2): a person names a profile, says what it starts
 * from and saves it — at 1280 px and at 390 px — and the profile lands in the home, listed next to the ones a switch
 * already offered. Then the other half of UP2: switching to a profile whose document names a saved layout preset
 * arranges the dock, read back from the layout's own panels rather than from pixels.
 * `NOTRECODE_SCREENSHOTS=1` writes `artifacts/profiles-{desktop,phone}-NN-*.png`.
 */
const desktop: Viewport = { name: 'desktop', width: 1280, height: 800, colorScheme: 'light' }
const phone: Viewport = { name: 'phone', width: 390, height: 844, colorScheme: 'dark', touch: true }

const ready = (page: Page) => Effect.promise(() => page.locator('#thread-view [data-wb-root]:not([data-wb-loading])').waitFor({ timeout: 0 }))
const saved = (page: Page) => Effect.promise(() => page.locator('[data-wb-root][data-wb-saved="true"]').waitFor({ timeout: 0 }))
/** The layout's main-area groups: one per split, each with its own tabs. */
const groups = (page: Page) => Effect.promise(() => page.locator(centerGroup).count())
const tap = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())

describe('creating a profile from Settings', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'creates a profile at 1280 px and at 390 px, and a switch applies the layout preset the profile names',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors, home } = yield* openSession(JSON.stringify([]))
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          // A profile saved earlier that names a layout preset instead of a theme: the preset is the whole claim here.
          yield* fs.makeDirectory(path.join(home, 'profiles'), { recursive: true })
          yield* fs.writeFileString(
            path.join(home, 'profiles', 'wide.json'),
            JSON.stringify({ format: 'notrecode.profile', version: 1, name: 'wide', description: 'Two panels, side by side', layout: 'Side by side' }),
          )

          const page = yield* open(desktop)
          yield* ready(page)
          // Save a preset of a split arrangement, then reset to the default one, so applying the preset is visible.
          yield* tap(page, `${centerGroup} [data-wb-menu]`)
          yield* tap(page, '[data-wb-open-kind="thread"]')
          yield* Effect.promise(() => page.locator(`${centerGroup} [data-wb-tab]`).nth(1).waitFor({ timeout: 0 }))
          yield* pressKey(page, 'Control+Alt+\\')
          yield* Effect.promise(() => page.locator(centerGroup).nth(1).waitFor({ timeout: 0 }))
          yield* saved(page)
          yield* tap(page, `${centerGroup} [data-wb-menu]`)
          yield* tap(page, '[data-wb-preset-new]')
          yield* fill(page, '[data-wb-preset-name]', 'Side by side')
          yield* tap(page, '[data-wb-preset-save]')
          yield* tap(page, `${centerGroup} [data-wb-menu]`)
          yield* Effect.promise(() => page.locator('[data-wb-preset="Side by side"]').waitFor({ timeout: 0 }))
          yield* tap(page, '[data-wb-reset]')
          yield* Effect.promise(() => page.locator(centerGroup).nth(1).waitFor({ state: 'detached', timeout: 0 }))
          assert.strictEqual(yield* groups(page), 1, 'the default arrangement, so a preset has somewhere to go')

          // Settings › Profiles: the saved profile is a row, and the form is next to it.
          yield* openSettings(page, desktop)
          yield* settingsTab(page, 'Profiles')
          yield* seeVisible(page, '#profiles [data-profile="wide"]')
          yield* seeVisible(page, '#profile-create-name')
          yield* fill(page, '#profile-create-name', 'tester')
          yield* fill(page, '#profile-create-description', 'A test person')
          // Starting from what this installation has now, not from an empty profile: the page's own select, opened.
          yield* tap(page, '#profile-create-from')
          yield* seeVisible(page, '[data-select-option="profile-create-from"][data-value="current"]')
          // Its list opens against its trigger, not at the page's corner: the popup is anchored to the field it belongs to.
          // Since fa6801be4 the field is a narrow control at the right of its row, low in the Settings column: the popup
          // flips above it when the room below is short, and is wider than the trigger, so it spans the trigger's center.
          yield* Effect.promise(() =>
            page.waitForFunction(
              () => {
                const trigger = document.querySelector('#profile-create-from')?.getBoundingClientRect()
                const popup = document.querySelector('[data-select-option="profile-create-from"]')?.closest('[popover]')?.getBoundingClientRect()
                if (trigger === undefined || popup === undefined) return false
                const below = popup.top >= trigger.bottom && popup.top - trigger.bottom <= 8
                const above = popup.bottom <= trigger.top && trigger.top - popup.bottom <= 8
                const center = (trigger.left + trigger.right) / 2
                return (below || above) && popup.left <= center && center <= popup.right
              },
              undefined,
              { timeout: 5_000 },
            ),
          )
          yield* paths.shoot(page, 'profiles-desktop-01-from-open.png')
          yield* pressKey(page, 'Escape')
          yield* pickOption(page, 'profile-create-from', 'current')
          yield* paths.shoot(page, 'profiles-desktop-01-form.png')
          yield* tap(page, '#profile-create')
          // The new row arrives where the switch rows are: creating and switching are two decisions.
          yield* seeVisible(page, '#profiles [data-profile="tester"]')
          yield* seeVisible(page, '#profile-create-notice')
          yield* paths.shoot(page, 'profiles-desktop-02-created.png')
          const written = yield* fs.readFileString(path.join(home, 'profiles', 'tester.json'))
          assert.include(written, '"tester"', 'the profile is a document in the home, not page state')
          assert.include(written, 'A test person', 'with the description the person typed')

          // UP2: switching to a profile that names a preset arranges the dock, read from the layout's own groups.
          yield* tap(page, '#profiles [data-profile-use="wide"]')
          yield* seeVisible(page, '#profile-active[data-active-profile="wide"]')
          yield* Effect.promise(() => page.locator(centerGroup).nth(1).waitFor({ timeout: 0 }))
          assert.strictEqual(yield* groups(page), 2, 'the preset the profile names arranged two panels side by side')
          yield* saved(page)
          yield* paths.shoot(page, 'profiles-desktop-03-layout.png')
          yield* Effect.promise(() => page.close())

          // A phone creates one too: the section is a pushed panel and the form is one column.
          const handset = yield* open(phone)
          yield* ready(handset)
          yield* openSettings(handset, phone)
          yield* settingsTab(handset, 'Profiles')
          yield* seeVisible(handset, '#profiles [data-profile="wide"]')
          yield* seeVisible(handset, '#profile-create-name')
          yield* fill(handset, '#profile-create-name', 'handset')
          yield* paths.shoot(handset, 'profiles-phone-01-form.png')
          yield* tap(handset, '#profile-create')
          yield* seeVisible(handset, '#profiles [data-profile="handset"]')
          yield* paths.shoot(handset, 'profiles-phone-02-created.png')
          const fromPhone = yield* fs.readFileString(path.join(home, 'profiles', 'handset.json'))
          assert.include(fromPhone, '"handset"', 'the phone wrote a profile the desktop lists too')
          yield* Effect.promise(() => handset.close())
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // Justified: one dev process (≈20 s to READY), Chromium, two pages, a preset save and two kernel writes.
      240_000,
    )
  })
})
