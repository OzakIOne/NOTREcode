import { assert, describe, it } from '@effect/vitest'
import { openSession, platform, seeText } from '@notrecode/web-plugin/testing'
import { Effect } from 'effect'

describe('web: idle composer on a 360 px phone', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'keeps Send and the selected model visible in new and existing idle threads',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['First reply.'] }]))
          const page = yield* open({ name: 'phone', width: 360, height: 800, touch: true })
          // A phone draws the short name of `scripted/default`, never the provider's path (`model-short-name.ts`).
          yield* seeText(page, '#model-chip', 'default')
          const measure = async () => {
            await page.locator('#message-draft').fill('Unsent draft')
            const card = page.locator('[data-part="composer-card"]').filter({ has: page.locator('#message-draft') })
            const send = card.getByRole('button', { name: 'Send', exact: true })
            await send.waitFor({ state: 'visible' })
            return send.evaluate(async button => {
              await document.fonts.ready
              const composer = button.closest('[data-part="composer-card"]')
              const chip = composer?.querySelector('#model-chip')
              const label = chip?.querySelector('[data-part="chip-label"]')
              if (!composer || !chip || !label) throw new Error('Expected the selected model beside Send')
              const box = composer.getBoundingClientRect()
              const action = button.getBoundingClientRect()
              const model = chip.getBoundingClientRect()
              // An inline label can have zero clientWidth. Measure the actual text against each clipping ancestor.
              const range = document.createRange()
              range.selectNodeContents(label)
              const text = range.getBoundingClientRect()
              let left = Math.max(box.left, model.left)
              let right = Math.min(box.right, model.right)
              for (let node: Element | null = label; node && node !== composer; node = node.parentElement) {
                if (getComputedStyle(node).overflowX === 'visible') continue
                const bounds = node.getBoundingClientRect()
                left = Math.max(left, bounds.left)
                right = Math.min(right, bounds.right)
              }
              return {
                viewport: window.innerWidth,
                boxWidth: box.width,
                textWidth: text.width,
                textHeight: text.height,
                textVerticalOverflow: Math.max(model.top - text.top, text.bottom - model.bottom),
                sendOverflow: Math.max(box.left - action.left, action.right - box.right, action.right - window.innerWidth),
                chipOverflow: Math.max(box.left - model.left, model.right - box.right, model.right - action.left),
                textOverflow: Math.max(left - text.left, text.right - right),
              }
            })
          }
          const checkBounds = (layout: Awaited<ReturnType<typeof measure>>) => {
            assert.strictEqual(layout.viewport, 360)
            assert.isAbove(layout.boxWidth, 0)
            assert.isAtMost(layout.boxWidth, 360)
            assert.isAbove(layout.textWidth, 0)
            assert.isAbove(layout.textHeight, 0)
            assert.isAtMost(layout.sendOverflow, 1, 'Send stays inside the composer and viewport')
            assert.isAtMost(layout.chipOverflow, 1, 'the model chip fits before Send')
            assert.isAtMost(layout.textOverflow, 1, 'the selected model name is fully visible')
            assert.isAtMost(layout.textVerticalOverflow, 1, 'the name has not wrapped below the chip')
          }
          checkBounds(yield* Effect.promise(measure))
          yield* Effect.promise(async () => {
            await page.getByRole('button', { name: 'Send', exact: true }).click()
            await page.getByText('First reply.', { exact: true }).waitFor({ timeout: 30_000 })
            const bar = page.locator('[data-part="composer-bar"][data-idle]')
            // Status is folded into More on phones. Its seat exists only after thread creation.
            await bar.locator('[data-status-button]').waitFor({ state: 'attached' })
            await bar.locator('#composer-more').waitFor({ state: 'visible' })
          })
          yield* seeText(page, '#model-chip', 'default')
          checkBounds(yield* Effect.promise(measure))
          yield* Effect.promise(async () => {
            const bar = page.locator('[data-part="composer-bar"][data-idle]')
            for (const selector of ['#attach', '#composer-more', '#model-chip']) {
              await bar.locator(selector).click({ trial: true })
            }
            await bar.getByRole('button', { name: 'Send', exact: true }).click({ trial: true })
          })
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Start a scratch server and Chromium.
      90_000,
    )
  })
})
