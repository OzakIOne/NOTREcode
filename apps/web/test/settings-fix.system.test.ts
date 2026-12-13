import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, platform, seeAttached, seeText, type Viewport, waitStep } from '@notrecode/web-testing'

/**
 * Dogfood 2026-12-05 web #2 and #3 on the real app, with no model at all (a live install with no account): the model
 * picker's empty list and the failed first send each offer `Open Accounts`, the section the ai-accounts plugin declares
 * fixes `AgentModelMissing` (`SettingsSection.fixes`), and the button opens it through `page.settings.section`.
 * Screenshots under `apps/web/artifacts/settings-fix/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const openedAccounts = (page: Page) =>
  Effect.promise(() => page.waitForURL(/settings=plugin%3Aai-accounts\.accounts/, { timeout: 45_000 })).pipe(
    Effect.andThen(waitStep({ page, step: 'Settings opens', locator: page.locator('#settings-title') })),
  )

describe('web: a dead end with no model names the Settings section that fixes it', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the empty picker and the failed send open Settings › Accounts',
      () =>
        Effect.gen(function* () {
          // No model at all: the scripted model is off, and openSession keeps the machine's signed-in CLIs and provider
          // keys out of reach, or ai-accounts adopts them while the test runs and the send no longer fails.
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['unused'] }]), { env: { NOTRECODE_SCRIPTED_MODEL: undefined } })
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* Effect.promise(() => page.locator('#model-chip').click())
            yield* seeText(page, '#picker-empty', 'No model can run yet')
            yield* paths.shoot(page, `settings-fix/picker-${viewport.name}.png`)
            yield* Effect.promise(() => page.locator('#picker-fix').click())
            yield* openedAccounts(page)
            yield* Effect.promise(() => page.keyboard.press('Escape'))
            yield* waitStep({ page, step: 'Settings closes', locator: page.locator('#settings-title'), state: 'hidden' })

            yield* Effect.promise(() => page.locator('#message-draft').click())
            yield* Effect.promise(() => page.keyboard.type('hello'))
            yield* Effect.promise(() => page.getByRole('button', { name: 'Send', exact: true }).click())
            yield* seeAttached(page, '[role="alert"][id$="thread-error"]')
            yield* waitStep({ page, step: 'the fix beside the failed send', locator: page.locator('[data-part="settings-fix"]') })
            yield* paths.shoot(page, `settings-fix/turn-error-${viewport.name}.png`)
            yield* Effect.promise(() => page.locator('[data-part="settings-fix"]').click())
            yield* openedAccounts(page)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then two viewports that each open the picker and send once.
      120_000,
    )
  })
})
