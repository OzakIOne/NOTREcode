import type { Locator } from '@playwright/test'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem } from 'effect'
import { openSession, openSettings, platform, settingsTab, type Viewport } from '@notrecode/web-testing'

/**
 * Owner round 18 #4-5 on the real app: Settings › Secrets is usable under a finger (every button a 44 px target on a
 * phone), a `secret:ALIAS` field of another plugin's settings (Runtime › Tokens) draws the secrets plugin's picker, and
 * Runtime › Secrets is a list of rows instead of a raw `{}` textarea.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const dir = 'polish/secret-control'

/** Every button and field of `scope` smaller than 44 px either way: what a finger misses. */
const smallTargets = (scope: Locator) =>
  Effect.promise(() =>
    scope.locator('button, input').evaluateAll(nodes =>
      nodes
        .map(node => ({ node, box: node.getBoundingClientRect() }))
        .filter(({ box }) => box.width > 0 && (box.width < 44 || box.height < 44))
        .map(
          ({ node, box }) =>
            `${node.getAttribute('aria-label') ?? node.textContent?.trim() ?? node.tagName} ${Math.round(box.width)}×${Math.round(box.height)}`,
        ),
    ),
  )

describe('secret:ALIAS fields and Settings › Secrets (owner r18 #4-5)', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'Secrets has 44 px targets on a phone, a token field draws the picker, and the mapping is rows',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession('[]')
          if (globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1')
            yield* (yield* FileSystem.FileSystem).makeDirectory(`${paths.artifacts}/${dir}`, { recursive: true })
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* openSettings(page, viewport)
            const dialog = page.getByRole('dialog')

            yield* settingsTab(page, 'Secrets')
            const secrets = dialog.locator('[data-secrets-settings="loaded"]')
            yield* Effect.promise(() => secrets.waitFor({ timeout: 30_000 }))
            yield* paths.shoot(page, `${dir}/secrets-${viewport.name}.png`)
            if (viewport.touch === true) assert.deepStrictEqual(yield* smallTargets(secrets), [], 'every Secrets control is a 44 px target on a phone')
            // Add secret ▾ › Add for a provider… lists the providers that read a key, each with the variable it pre-fills.
            yield* Effect.promise(() => secrets.locator('[data-secrets-add-menu]').click())
            yield* Effect.promise(() => secrets.locator('[data-secrets-add-provider]').click())
            const anthropic = secrets.locator('[data-secrets-provider-option="anthropic"]')
            yield* Effect.promise(() => anthropic.waitFor({ timeout: 30_000 }))
            assert.include(yield* Effect.promise(() => anthropic.innerText()), 'ANTHROPIC_API_KEY')
            if (viewport.touch === true)
              assert.deepStrictEqual(yield* smallTargets(secrets.locator('[role="menu"]')), [], 'every provider row is a 44 px target on a phone')
            yield* paths.shoot(page, `${dir}/secrets-add-provider-${viewport.name}.png`)
            yield* Effect.promise(() => anthropic.click())
            assert.strictEqual(yield* Effect.promise(() => secrets.locator('[data-secret-name]').inputValue()), 'ANTHROPIC_API_KEY')
            yield* Effect.promise(() => secrets.locator('[data-secret-cancel]').click())

            yield* settingsTab(page, 'Runtime')
            const tokens = dialog.locator('[data-key="server.tokens"]')
            yield* Effect.promise(() => tokens.waitFor({ timeout: 30_000 }))
            // A nested field's name reads as a word, never one letter per line beside a wide control (r18 picker shot).
            const label = tokens.locator('label[data-tip="token"]').first()
            const box = yield* Effect.promise(() => label.boundingBox())
            assert.isTrue(box !== null && box.height < 32, `the Token label is one line (${box?.width}×${box?.height})`)
            const trigger = tokens.locator('[data-secret-control]').first()
            // A titled row (`WEB_DEV_TOKEN web-dev · Human`) draws folded; a person opens it before its fields.
            const row = tokens.locator('[data-setting-item="server.tokens/0"] > summary').first()
            yield* Effect.promise(() => row.click())
            yield* Effect.promise(() => trigger.waitFor({ timeout: 30_000 }))
            yield* Effect.promise(() => trigger.scrollIntoViewIfNeeded())
            yield* Effect.promise(() => trigger.click())
            const picker = tokens.locator('[data-secret-picker]').first()
            yield* Effect.promise(() => picker.waitFor({ timeout: 10_000 }))
            if (viewport.touch === true) assert.deepStrictEqual(yield* smallTargets(picker), [], 'every picker row is a 44 px target on a phone')
            yield* paths.shoot(page, `${dir}/token-picker-${viewport.name}.png`)
            yield* Effect.promise(() => trigger.click())

            const mapping = dialog.locator('[data-key="secrets"]')
            yield* Effect.promise(() => mapping.scrollIntoViewIfNeeded())
            assert.strictEqual(yield* Effect.promise(() => mapping.getAttribute('data-shape')), 'record')
            yield* paths.shoot(page, `${dir}/secrets-mapping-${viewport.name}.png`)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then two viewports over three Settings sections.
      180_000,
    )
  })
})
