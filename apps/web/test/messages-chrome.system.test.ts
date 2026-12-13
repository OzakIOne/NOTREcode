import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { fill, openSession, platform, press, seeAttached, seeText, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * Owner round 12 (r12-img1, img2, img3): a sent message draws its parts in one bubble with a tidy row of thumbnails; a
 * right click on any image opens Copy image / Download / Show in Finder, also over the gallery; a thread whose turn runs
 * shows a spinner in its tab.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

/** Desktop: the images, then a turn parked on an approval (the thread stays busy until approved); phone: the images. */
const script = JSON.stringify([
  { text: ['Two charts received.'] },
  { text: ['Writing.'], toolCalls: [{ name: 'demo_write', params: { text: 'hello' } }] },
  { text: ['Saved.'] },
  { text: ['Two charts received.'] },
])

/** Pastes two generated PNGs in one clipboard event, so their order is the order they are sent in. */
const pasteImages = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(async () => {
      const png = async (color: string, width: number) => {
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = 300
        const context = canvas.getContext('2d')
        if (context === null) throw new Error('no 2d canvas')
        context.fillStyle = '#f4f6fb'
        context.fillRect(0, 0, width, 300)
        context.fillStyle = color
        context.fillRect(40, 60, width - 80, 180)
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
        if (blob === null) throw new Error('no png')
        return blob
      }
      const transfer = new DataTransfer()
      transfer.items.add(new File([await png('#3b6fe0', 480)], 'first.png', { type: 'image/png' }))
      transfer.items.add(new File([await png('#e0703b', 300)], 'second.png', { type: 'image/png' }))
      document.querySelector<HTMLTextAreaElement>('#message-draft')?.focus()
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true }))
    }),
  )

const menuEntries = (page: Page) =>
  Effect.promise(() => page.locator('[data-image-menu] [data-image-action]').evaluateAll(rows => rows.map(row => row.textContent)))

describe('web: message parts, the image menu and the busy tab', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'one bubble with a tidy row of thumbnails, a right click menu on a thumbnail and in the gallery, and a spinner in a working tab',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* Effect.promise(() => page.context().grantPermissions(['clipboard-read', 'clipboard-write']))
            yield* seeAttached(page, '#message-draft')
            yield* pasteImages(page)
            yield* Effect.promise(() => page.locator('#attachment-tray [data-part="pending-file"] img').nth(1).waitFor({ state: 'attached', timeout: 10_000 }))
            yield* fill(page, '#message-draft', 'Compare these two charts')
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'Two charts received.')
            const thumbs = page.locator('#messages [data-part="message-bubble"] [data-part="file-image"]')
            yield* Effect.promise(() => thumbs.nth(1).waitFor({ state: 'attached', timeout: 10_000 }))
            // The row's tiles are one height, whatever each picture's shape.
            const heights = yield* Effect.promise(() => thumbs.evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().height)))
            assert.strictEqual(new Set(heights).size, 1, `one tile height: ${heights.join(', ')}`)
            yield* paths.shoot(page, `messages-chrome/parts-${viewport.name}-01-bubble.png`)

            // A right click on a thumbnail: DSH's three entries, the reveal one because this page is served by this machine.
            // It names the file manager of the browser's platform (9174428b3): Finder on a Mac, the folder elsewhere.
            const mac = yield* Effect.promise(() => page.evaluate(() => navigator.platform.startsWith('Mac')))
            yield* Effect.promise(() => thumbs.first().click({ button: 'right' }))
            yield* seeVisible(page, '[data-image-menu]')
            assert.deepStrictEqual(yield* menuEntries(page), ['Copy image', 'Download', mac ? 'Show in Finder' : 'Show in folder'])
            yield* paths.shoot(page, `messages-chrome/image-menu-${viewport.name}-01-thumbnail.png`)

            // Copy image puts the picture itself on the clipboard.
            yield* Effect.promise(() => page.locator('[data-image-action="copy"]').click())
            yield* Effect.promise(() => page.locator('[data-image-menu]').waitFor({ state: 'detached', timeout: 5_000 }))
            const types = yield* Effect.promise(() =>
              page.waitForFunction(async () => (await navigator.clipboard.read()).flatMap(item => item.types).includes('image/png'), undefined, {
                timeout: 5_000,
              }),
            )
            assert.isDefined(types, 'the clipboard holds a PNG')

            // Download saves it under its own name.
            yield* Effect.promise(() => thumbs.first().click({ button: 'right' }))
            const download = yield* Effect.promise(() =>
              Promise.all([page.waitForEvent('download', { timeout: 10_000 }), page.locator('[data-image-action="download"]').click()]).then(
                ([event]) => event,
              ),
            )
            assert.strictEqual(download.suggestedFilename(), 'first.png')

            // The gallery's own image has the same menu, drawn over the gallery.
            yield* Effect.promise(() => thumbs.nth(1).click())
            yield* seeVisible(page, '[data-gallery-image]')
            yield* Effect.promise(() => page.locator('[data-gallery-image]').click({ button: 'right' }))
            yield* seeVisible(page, '[data-image-menu]')
            const onTop = yield* Effect.promise(() =>
              page.evaluate(() => {
                const entry = document.querySelector('[data-image-action="copy"]')
                if (entry === null) return false
                const box = entry.getBoundingClientRect()
                return entry.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
              }),
            )
            assert.isTrue(onTop, 'the menu is above the gallery, not under its backdrop')
            yield* paths.shoot(page, `messages-chrome/image-menu-${viewport.name}-02-gallery.png`)
            yield* Effect.promise(() => page.keyboard.press('Escape'))
            yield* Effect.promise(() => page.locator('[data-image-menu]').waitFor({ state: 'detached', timeout: 5_000 }))
            yield* Effect.promise(() => page.keyboard.press('Escape'))
            yield* Effect.promise(() => page.locator('[data-gallery-image]').waitFor({ state: 'detached', timeout: 5_000 }))

            if (viewport.name === 'desktop') {
              // The second turn parks on an approval: the thread works, and its tab says so with a spinner.
              yield* fill(page, '#message-draft', 'Write a note')
              yield* press(page, '#message-draft', 'Enter')
              yield* seeText(page, '#approval', 'Demo write')
              yield* seeVisible(page, '[data-wb-tab] [data-wb-busy]')
              yield* paths.shoot(page, 'messages-chrome/busy-tab-desktop-01-working.png')
              yield* Effect.promise(() => page.getByRole('button', { name: 'Allow once', exact: true }).click())
              yield* seeText(page, '#messages', 'Saved.')
              yield* Effect.promise(() => page.locator('[data-wb-busy]').waitFor({ state: 'detached', timeout: 10_000 }))
            }
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium at two viewports, two uploads, a clipboard read, a download and a parked turn.
      120_000,
    )
  })
})
