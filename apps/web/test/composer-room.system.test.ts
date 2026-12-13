import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { openSession, platform, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * Owner round 17 (item 13, r17-img14): on a short window, a long draft and the rows stacked above the composer (what
 * the turn does, reminders, the queue, the goal) left no room to read the conversation. The draft and the stack each
 * cap their height and scroll inside, so the conversation keeps a readable share of the pane. Screenshots under
 * `apps/web/artifacts/popovers-r17/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const short: Viewport = { name: 'desktop', width: 1040, height: 568 }
const phone: Viewport = { name: 'phone', width: 390, height: 664, touch: true }

describe('web: the composer leaves room for the conversation', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a long draft and the stack above the composer scroll inside their caps on a short window',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors, paths } = yield* openSession(JSON.stringify([{ text: ['Done.'] }]))
          for (const viewport of [short, phone]) {
            const page = yield* open(viewport)
            const field = '[data-part="composer-card"] [contenteditable]'
            yield* seeVisible(page, field, 15_000)
            yield* Effect.promise(() => page.locator(field).first().click())
            yield* Effect.promise(() => page.keyboard.insertText(Array.from({ length: 60 }, (_, line) => `line ${line + 1} of a long draft`).join('\n')))
            const room = yield* Effect.promise(() =>
              page.evaluate(() => {
                const px = (value: string) => (value === 'none' ? Number.POSITIVE_INFINITY : Number.parseFloat(value))
                const field = document.querySelector<HTMLElement>('[data-part="composer-card"] [contenteditable]')
                const dock = document.querySelector<HTMLElement>('[data-part="composer-dock"]')
                return {
                  field: field?.getBoundingClientRect().height ?? Number.NaN,
                  fieldScrolls: field !== null && field.scrollHeight > field.clientHeight,
                  dockCap: dock === null ? Number.NaN : px(globalThis.getComputedStyle(dock).maxHeight),
                  dockOverflow: dock === null ? '' : globalThis.getComputedStyle(dock).overflowY,
                }
              }),
            )
            // The draft scrolls inside at most 30 % of the window; the stack above it at most 20 %.
            assert.isTrue(room.fieldScrolls, 'the long draft scrolls inside the field')
            assert.isAtMost(room.field, viewport.height * 0.3 + 1, `the draft takes at most 30 % of the window (${room.field} of ${viewport.height})`)
            assert.isAtMost(room.dockCap, viewport.height * 0.2 + 1, `the stack above takes at most 20 % (${room.dockCap} of ${viewport.height})`)
            assert.strictEqual(room.dockOverflow, 'auto', 'the stack scrolls inside past its cap')
            yield* paths.shoot(page, `popovers-r17/${viewport.name}-04-long-draft.png`)
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, two viewports.
      90_000,
    )
  })
})
