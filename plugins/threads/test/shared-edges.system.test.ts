import type { Page } from '@playwright/test'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fill, openSession, platform, press, seeText, seeVisible } from '@notrecode/web-plugin/testing'

/**
 * The Context column and the Files tree share the message column's width handle (`@notrecode/web-plugin/column-handle`):
 * each edge stays with the pointer from the place it was pressed at, so the first pixel is never a jump.
 */

/** Presses the edge `inset` px beside the middle of its strip and moves it `by` px. */
const dragEdge = (page: Page, handle: string, inset: number, by: number) =>
  Effect.promise(async () => {
    const box = await page.locator(handle).boundingBox()
    if (box === null) throw new Error(`${handle} is not drawn`)
    const start = { x: box.x + box.width / 2 + inset, y: box.y + box.height / 2 }
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(start.x + by, start.y, { steps: Math.min(10, Math.abs(by)) })
    await page.mouse.up()
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  })

/** `grows`: the way that widens the column, 1 to the right and -1 to the left. */
const edgeFollows = (page: Page, input: { readonly name: string; readonly handle: string; readonly column: string; readonly grows: 1 | -1 }) =>
  Effect.gen(function* () {
    yield* seeVisible(page, `${input.handle}[data-drag="ready"]`, 15_000)
    yield* Effect.promise(() => page.evaluate(() => Promise.allSettled(document.getAnimations().map(animation => animation.finished))))
    const width = Effect.promise(() => page.locator(input.column).evaluate(node => node.getBoundingClientRect().width))
    const from = yield* width
    yield* dragEdge(page, input.handle, 4, input.grows)
    assert.approximately(yield* width, from + 1, 1, `${input.name}: 1 px of the pointer is 1 px of the column`)
    yield* dragEdge(page, input.handle, -4, 59 * input.grows)
    assert.approximately(yield* width, from + 60, 2, `${input.name}: 60 px outwards adds 60 px`)
    yield* dragEdge(page, input.handle, 0, -60 * input.grows)
    assert.approximately(yield* width, from, 2, `${input.name}: the same way back restores the width`)
  })

describe('web: the edges that share the width handle', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the Context column and the Files tree stay with the pointer',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['The answer.'] }]))
          const page = yield* open({ name: 'desktop', width: 1920, height: 900 })
          yield* fill(page, '#message-draft', 'A question')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'The answer.')
          yield* edgeFollows(page, {
            name: 'Context',
            handle: '[data-part="context-edge"] [data-part="column-handle"]',
            column: '[data-part="context-column"]',
            grows: -1,
          })
          yield* press(page, '#message-draft', 'ControlOrMeta+p')
          yield* edgeFollows(page, { name: 'Files tree', handle: '#files-tree-handle', column: ':has(> [data-files-tree])', grows: 1 })
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, one scripted turn.
      60_000,
    )
  })
})
