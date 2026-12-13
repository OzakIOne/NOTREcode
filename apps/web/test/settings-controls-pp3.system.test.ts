import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem } from 'effect'
import { openSession, openSettings, platform, settingsTab, type Viewport } from '@notrecode/web-testing'

/**
 * PP3 (owner round 14 image 5): Settings › MCP servers drew its choices as empty selects, its group fields as raw keys
 * and its lists of words as "None / Add". On the real app, a fresh home: Caller writes is a segmented control reading
 * Default, Surface's fields read as words, a pick saves and reads back, and a word typed in Flat clients becomes a token.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const dir = 'polish/pp3'

describe('Settings controls drawn from the schema (PP3)', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'MCP servers: segmented choices, named fields and a token list save on the real app, on desktop and phone',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession('[]')
          if (globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1')
            yield* (yield* FileSystem.FileSystem).makeDirectory(`${paths.artifacts}/${dir}`, { recursive: true })
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* openSettings(page, viewport)
            yield* settingsTab(page, 'MCP servers')
            const dialog = page.getByRole('dialog')
            const writes = dialog.locator('[data-key="mcp.callerWrites"]')
            yield* Effect.promise(() => writes.waitFor({ timeout: 30_000 }))
            // Never an empty ▾: an unset choice of two is a segmented control with Default pressed.
            assert.deepStrictEqual(yield* Effect.promise(() => writes.locator('[data-setting-option]').allTextContents()), ['Default', 'Ask', 'Guards'])
            assert.strictEqual(yield* Effect.promise(() => writes.getByRole('button', { name: 'Default' }).getAttribute('aria-pressed')), 'true')

            yield* Effect.promise(() => writes.scrollIntoViewIfNeeded())
            yield* paths.shoot(page, `${dir}/settings-mcp-controls-${viewport.name}-00-caller-writes.png`)

            const surface = dialog.locator('[data-key="mcp.surface"]')
            yield* Effect.promise(() => surface.scrollIntoViewIfNeeded())
            assert.strictEqual(yield* Effect.promise(() => surface.locator('label[data-tip="maxTools"]').innerText()), 'Max tools')
            yield* paths.shoot(page, `${dir}/settings-mcp-controls-${viewport.name}-01.png`)

            // A pick saves the whole setting and the form reads it back.
            // Four choices with Progressive among them would wrap as segments: Mode is a select that reads Default.
            const mode = surface.locator('[data-select-field="setting-mcp-surface--mode"]')
            yield* Effect.promise(() => mode.click())
            yield* Effect.promise(() => page.locator('[data-select-option="setting-mcp-surface--mode"][data-value="flat"]').click())
            yield* Effect.promise(() => mode.filter({ hasText: 'Flat' }).waitFor({ timeout: 10_000 }))

            const word = `client-${viewport.name}`
            const entry = surface.locator('#setting-mcp-surface--flatClients---new')
            yield* Effect.promise(() => entry.fill(word))
            yield* Effect.promise(() => entry.press('Enter'))
            yield* Effect.promise(() => surface.locator(`[data-setting-token="${word}"]`).waitFor({ timeout: 10_000 }))
            assert.strictEqual(yield* Effect.promise(() => entry.inputValue()), '')
            yield* Effect.promise(() => surface.scrollIntoViewIfNeeded())
            yield* paths.shoot(page, `${dir}/settings-mcp-controls-${viewport.name}-02-edited.png`)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then two viewports that each save two edits.
      120_000,
    )
  })
})
