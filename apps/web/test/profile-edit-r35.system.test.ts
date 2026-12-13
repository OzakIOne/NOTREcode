import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fill, openSession, openSettings, platform, seeAttached, seeText, settingsTab, type Viewport } from '@notrecode/web-testing'

/**
 * Owner round 35 (image 11): Settings › Profile could only switch away from the active profile, never edit it. On the
 * real app a profile created there opens in place with Edit, and Save renames it while it stays the active one.
 * `NOTRECODE_SCREENSHOTS=1` writes `apps/web/artifacts/profile-r35-*.png`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

describe('web: edit your own profile (r35)', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a stored profile opens in place with Edit and Save renames it, on desktop and phone',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession('[]')
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* openSettings(page, viewport)
            yield* settingsTab(page, 'Profiles')
            const name = `me-${viewport.name}`
            yield* fill(page, '#profile-create-name', name)
            yield* fill(page, '#profile-create-description', 'My machine')
            yield* Effect.promise(() => page.locator('#profile-create').click())
            yield* seeAttached(page, `#profile-edit-${name}`)
            yield* Effect.promise(() => page.locator(`#profile-use-${name}`).click())
            yield* seeText(page, '#profile-active', name)
            yield* Effect.promise(() => page.locator(`#profile-edit-${name}`).click())
            yield* seeAttached(page, '#profile-editor')
            yield* Effect.promise(() => page.locator('#profile-editor').scrollIntoViewIfNeeded())
            yield* paths.shoot(page, `profile-r35-${viewport.name}-01-editing.png`)
            yield* fill(page, '#profile-edit-name', `${name}-work`)
            yield* fill(page, '#profile-edit-description', 'Work, on this machine')
            yield* Effect.promise(() => page.locator('#profile-edit-save').click())
            yield* seeText(page, '#profile-active', `${name}-work`)
            assert.strictEqual(yield* Effect.promise(() => page.locator('#profile-editor').count()), 0)
            yield* paths.shoot(page, `profile-r35-${viewport.name}-02-saved.png`)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then two viewports that each create, switch and save.
      150_000,
    )
  })
})
