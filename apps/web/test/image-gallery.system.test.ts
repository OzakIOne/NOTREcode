import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { composerValue, fill, openSession, platform, press, seeAttached, seeText, type Viewport } from '@notrecode/web-testing'

/**
 * DSH's image gallery: a sent image's thumbnail opens it at full size; → and ← walk every image the thread holds, in the
 * order they were sent, and Escape closes it.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const script = JSON.stringify([{ text: ['Two charts received.'] }, { text: ['Two charts received.'] }])

/** Pastes two generated PNGs in one clipboard event, so their order is the order they are sent in. */
const pasteImages = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(async () => {
      const png = async (color: string) => {
        const canvas = document.createElement('canvas')
        canvas.width = 480
        canvas.height = 300
        const context = canvas.getContext('2d')
        if (context === null) throw new Error('no 2d canvas')
        context.fillStyle = '#f4f6fb'
        context.fillRect(0, 0, 480, 300)
        context.fillStyle = color
        context.fillRect(40, 60, 400, 180)
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
        if (blob === null) throw new Error('no png')
        return blob
      }
      const transfer = new DataTransfer()
      transfer.items.add(new File([await png('#3b6fe0')], 'first.png', { type: 'image/png' }))
      transfer.items.add(new File([await png('#e0703b')], 'second.png', { type: 'image/png' }))
      document.querySelector<HTMLTextAreaElement>('#message-draft')?.focus()
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true }))
    }),
  )

const shown = (page: Page) => Effect.promise(() => page.locator('[data-gallery-image]').getAttribute('alt'))

describe('web: the image gallery', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'opens a sent image from its thumbnail, steps through the thread’s images, and closes on Escape',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* seeAttached(page, '#message-draft')
            yield* fill(page, '#message-draft', 'Compare these versions')
            yield* Effect.promise(() =>
              page.locator('#message-draft').evaluate(node => {
                if (!('setSelectionRange' in node) || typeof node.setSelectionRange !== 'function') throw new Error('No composer selection API')
                node.setSelectionRange(0, 0)
              }),
            )
            yield* pasteImages(page)
            yield* Effect.promise(() => page.locator('#attachment-tray [data-part="pending-file"] img').nth(1).waitFor({ state: 'attached', timeout: 10_000 }))
            assert.strictEqual(yield* Effect.promise(() => composerValue(page.locator('#message-draft'))), '@Image1 @Image2 Compare these versions')
            // Each thumbnail names the number a message gives the image, on its open button and its × (owner round 33).
            const second = page.getByRole('button', { name: 'Open Image 2, second.png', exact: true })
            yield* Effect.promise(() => second.waitFor({ state: 'visible', timeout: 10_000 }))
            if (viewport.touch !== true) yield* Effect.promise(() => second.hover())
            yield* paths.shoot(page, `web-thread-ux/tray-numbers-${viewport.name}.png`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'Two charts received.')
            // Owner 2026-12-11: each picture sits where the words name it (`@Image2`), not in a row under them.
            const inline = page.locator('#messages [data-part="message-text"] [data-part="inline-image"]')
            yield* Effect.promise(() => inline.nth(1).waitFor({ state: 'visible', timeout: 10_000 }))
            assert.deepStrictEqual(yield* Effect.promise(() => inline.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-image-ref')))), [
              '@Image1',
              '@Image2',
            ])
            assert.strictEqual(yield* Effect.promise(() => page.locator('#messages [data-part="message-files"]').count()), 0, 'no row of the same pictures')
            const loaded = yield* Effect.promise(() =>
              inline.locator('img').evaluateAll(images => images.map(image => image instanceof HTMLImageElement && image.naturalWidth > 0)),
            )
            assert.deepStrictEqual(loaded, [true, true], 'the pictures are drawn, not blank boxes')
            yield* paths.shoot(page, `web-thread-ux/message-inline-images-${viewport.name}.png`)

            yield* Effect.promise(() => inline.first().click())
            yield* seeText(page, '[data-part="gallery-count"]', 'Image 1 of 2 · first.png')
            yield* seeText(page, '[data-gallery-thumb] [data-part="thumb-number"] >> nth=1', '2')
            assert.strictEqual(yield* shown(page), 'first.png')
            yield* paths.shoot(page, `web-thread-ux/gallery-${viewport.name}.png`)
            yield* Effect.promise(() => page.keyboard.press('ArrowRight'))
            yield* seeText(page, '[data-part="gallery-count"]', 'Image 2 of 2 · second.png')
            yield* Effect.promise(() => page.locator('[aria-label="Previous image"]').click())
            yield* seeText(page, '[data-part="gallery-count"]', 'Image 1 of 2 · first.png')
            yield* Effect.promise(() => page.keyboard.press('Escape'))
            yield* Effect.promise(() => page.locator('[data-gallery-image]').waitFor({ state: 'detached', timeout: 5_000 }))
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium at two viewports, two uploads each.
      90_000,
    )
  })
})
