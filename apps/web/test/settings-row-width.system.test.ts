import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, openSettings, platform, seeAttached, settingsTab, type Viewport } from '@notrecode/web-testing'

/**
 * Settings rows give their words the row's width (owner, after r26): in the desktop dialog a 260 px control column left
 * the label and description a ~90 px column, a word or two per line. A row puts its control beside its words only when
 * the row has room for both, else under them, as VS Code's settings editor does. Screenshots under
 * `apps/web/artifacts/settings-row-width/` with `NOTRECODE_SCREENSHOTS=1`.
 */
const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

/** Every General row with a description: its words' width against its own. */
const widths = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() =>
      [...document.querySelectorAll('[data-settings-section-panel="general"] li[data-key]')].flatMap(row => {
        const words = row.querySelector('[data-setting-description]')
        if (words === null) return []
        return [{ key: row.getAttribute('data-key') ?? '', row: row.getBoundingClientRect().width, words: words.getBoundingClientRect().width }]
      }),
    ),
  )

describe('web: Settings rows and their words', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a row keeps at least half its width for its label and description, at 1280 and 390',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession('[]')
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* openSettings(page, viewport)
            yield* settingsTab(page, 'General')
            yield* seeAttached(page, '[data-settings-section-panel="general"] #config-count[aria-busy="false"]')
            yield* seeAttached(page, '[data-settings-section-panel="general"] li[data-key] [data-setting-description] >> nth=0')
            yield* Effect.promise(() => page.locator('[data-settings-section-panel="general"] li[data-key]').first().scrollIntoViewIfNeeded())
            yield* paths.shoot(page, `settings-row-width/${viewport.name}.png`)
            const rows = yield* widths(page)
            assert.isAbove(rows.length, 0, 'General draws rows with descriptions')
            for (const row of rows)
              assert.isAtLeast(Math.round(row.words), Math.round(row.row / 2), `${viewport.name} ${row.key}: words ${row.words} px of a ${row.row} px row`)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // One dev process and two pages that each open Settings once.
      90_000,
    )
  })
})
