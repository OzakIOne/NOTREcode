import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem } from 'effect'
import { composerValue, openSession, platform, pressKey, seeAttached, seeText, type Viewport } from '@notrecode/web-testing'

/**
 * PP12: ↑ in the empty message box recalls the thread's own earlier messages (DSH's rich-composer prompt recall, a
 * shell's history, Claude Code's ↑). Screenshots under `apps/web/artifacts/polish/pp12-recall/` with
 * `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const script = JSON.stringify(viewports.flatMap(viewport => [{ text: [`First answer (${viewport.name}).`] }, { text: [`Second answer (${viewport.name}).`] }]))

const draft = (page: Page) => Effect.promise(() => composerValue(page.locator('#message-draft')))

/** Waits for the draft a key asks for: the step runs through the thread view and lands on its next draw. */
const drew = (page: Page, expected: string, message: string) =>
  Effect.promise(() =>
    page
      .waitForFunction(text => document.querySelector<HTMLElement & { readonly value: string }>('#message-draft')?.value === text, expected, { timeout: 5000 })
      .then(
        () => undefined,
        async () => assert.strictEqual(await composerValue(page.locator('#message-draft')), expected, message),
      ),
  )

const type = (page: Page, text: string) => Effect.promise(() => page.keyboard.type(text))

describe('web: ↑ recalls earlier messages into the empty message box', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      '↑ walks back, ↓ walks forward to the empty draft, a multi-line message keeps the arrows for its lines, an edit ends it',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          yield* Effect.flatMap(FileSystem.FileSystem, fs => fs.makeDirectory(`${paths.artifacts}/polish/pp12-recall`, { recursive: true }))
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* seeAttached(page, '#message-draft')
            yield* Effect.promise(() => page.locator('#message-draft').click())
            const first = `Fix the login (${viewport.name})`
            yield* type(page, first)
            yield* pressKey(page, 'Enter')
            yield* seeText(page, '#messages', `First answer (${viewport.name}).`)
            yield* type(page, 'Line one')
            yield* pressKey(page, 'Shift+Enter')
            yield* type(page, 'Line two')
            yield* pressKey(page, 'Enter')
            yield* seeText(page, '#messages', `Second answer (${viewport.name}).`)
            assert.strictEqual(yield* draft(page), '')

            yield* pressKey(page, 'ArrowUp')
            yield* drew(page, 'Line one\nLine two', '↑ on the empty box recalls the last message')
            yield* paths.shoot(page, `polish/pp12-recall/recalled-${viewport.name}.png`)
            yield* pressKey(page, 'ArrowUp')
            assert.strictEqual(yield* draft(page), 'Line one\nLine two', 'the caret first climbs the recalled lines')
            yield* pressKey(page, 'ArrowUp')
            yield* drew(page, first, 'on the first line ↑ goes older')
            yield* pressKey(page, 'ArrowDown')
            yield* drew(page, 'Line one\nLine two', '↓ goes newer')
            yield* pressKey(page, 'ArrowDown')
            yield* drew(page, '', 'past the newest is the empty draft')

            yield* pressKey(page, 'ArrowUp')
            yield* drew(page, 'Line one\nLine two', '↑ recalls again')
            yield* pressKey(page, 'Escape')
            yield* drew(page, '', 'Escape leaves the recall')

            yield* pressKey(page, 'ArrowUp')
            yield* drew(page, 'Line one\nLine two', '↑ recalls again')
            yield* pressKey(page, 'ArrowUp')
            yield* pressKey(page, 'ArrowUp')
            yield* drew(page, first, 'the older message')
            yield* type(page, ' now')
            const edited = `${first} now`
            assert.strictEqual(yield* draft(page), edited)
            yield* pressKey(page, 'ArrowUp')
            assert.strictEqual(yield* draft(page), edited, 'an edit ends the recall: ↑ is the caret’s again')
            yield* paths.shoot(page, `polish/pp12-recall/edited-${viewport.name}.png`)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, two scripted turns per viewport.
      90_000,
    )
  })
})
