import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import type { Page } from '@playwright/test'
import { count, fill, openSession, platform, press, pressKey, seeAttached, seeGone, seeText, seeVisible, type Viewport } from '@notrecode/web-testing'

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]

const script = JSON.stringify([
  { text: ['A blue chart titled build times, trending down.'] },
  { text: ['The log ends with END.'] },
  { text: ['A blue chart titled build times, trending down.'] },
  { text: ['The log ends with END.'] },
])

/** Draws a small chart on a canvas and pastes it into the composer, as a screenshot pasted from the clipboard would be. */
const pasteChart = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 480
      canvas.height = 300
      const context = canvas.getContext('2d')
      if (context === null) throw new Error('no 2d canvas')
      context.fillStyle = '#f4f6fb'
      context.fillRect(0, 0, 480, 300)
      context.fillStyle = '#1f2a44'
      context.font = 'bold 22px sans-serif'
      context.fillText('Build times', 24, 40)
      context.fillStyle = '#3b6fe0'
      for (const [index, height] of [180, 150, 160, 120, 90, 70].entries()) context.fillRect(40 + index * 70, 270 - height, 44, height)
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
      if (blob === null) throw new Error('no png')
      const transfer = new DataTransfer()
      transfer.items.add(new File([blob], 'build-times.png', { type: 'image/png' }))
      document.querySelector<HTMLTextAreaElement>('#message-draft')?.focus()
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true }))
    }),
  )

/** Pastes `text` into the focused composer, as a long log copied from a terminal would be. */
const pasteText = (page: Page, text: string) =>
  Effect.promise(() =>
    page.evaluate(pasted => {
      const transfer = new DataTransfer()
      transfer.setData('text/plain', pasted)
      const draft = document.querySelector<HTMLElement>('#message-draft')
      draft?.focus()
      draft?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
    }, text),
  )

describe('web: attachments', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'paste an image and upload a file in the composer, see previews, send, and see the thumbnail and chip in the timeline',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-web-attach-' })
          const notes = path.join(dir, 'notes.md')
          yield* fs.writeFileString(notes, '# Build log\nall green\n')
          const { paths, open, pageErrors } = yield* openSession(script)
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `${viewport.name}-attachments-${name}.png`)

            // The paste goes to the focused field: dispatched before the composer mounts, it reaches no listener.
            yield* seeAttached(page, '#message-draft')
            yield* fill(page, '#message-draft', 'What does this chart show?')
            yield* pasteChart(page)
            yield* seeAttached(page, '#attachment-tray [data-part="pending-file"] img')
            // 2026-12-29: before the first send the thread has no timeline, which drew the gallery: the tile opened nothing.
            yield* Effect.promise(() => page.locator('#attachment-tray [aria-label^="Open Image"]').first().click())
            yield* seeVisible(page, '#image-gallery [data-gallery-image]')
            yield* pressKey(page, 'Escape')
            yield* seeGone(page, '#image-gallery [data-gallery-image]')
            const chooser = page.waitForEvent('filechooser')
            // DSH's `+` opens the composer's commands: File opens the picker.
            yield* Effect.promise(() => page.locator('#attach').click())
            yield* Effect.promise(() => page.locator('[data-mention="command"]', { hasText: '/file' }).click())
            yield* Effect.promise(async () => (await chooser).setFiles(notes))
            yield* seeText(page, '#attachment-tray', 'notes.md')
            yield* shoot('01-composer')

            yield* press(page, '#message-draft', 'Enter')
            // A pasted picture is named in the words (`@Image1`), so it is drawn among them and not in the row of files below.
            const picture = '#messages [data-turn="user"] [data-part="inline-image"] img'
            yield* seeAttached(page, picture)
            assert.isAbove(
              yield* Effect.promise(() =>
                page
                  .locator(picture)
                  .first()
                  .evaluate(async (image: HTMLImageElement) => (await image.decode(), image.naturalWidth)),
              ),
              0,
              'the picture is drawn, not an empty box',
            )
            yield* seeText(page, '#messages [data-part="file-chip"]', 'notes.md')
            yield* seeText(page, '#messages', 'A blue chart titled build times')
            assert.strictEqual(yield* count(page, '#attachment-tray [data-part="pending-file"]', ''), 0, 'the tray empties once sent')
            yield* shoot('02-timeline')

            // A 200 KB paste goes in as a text file the model reads whole, not into the draft (dshfiles' large paste).
            yield* pasteText(page, `${'2026-12-05 00:12:01 INFO build step finished\n'.repeat(4_700)}END`)
            yield* seeText(page, '#attachment-tray', 'Pasted text')
            assert.strictEqual((yield* Effect.promise(() => page.locator('#message-draft').innerText())).trim(), '', 'the draft stays empty')
            yield* fill(page, '#message-draft', 'Why did the build slow down?')
            yield* shoot('03-large-paste')
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages [data-part="file-chip"]', 'pasted-')
            // A message is drawn while its files go up (`95cf3740ae2`), so the turn it starts settles after the chip shows.
            // The script is one queue for the whole session: waiting for this turn's answer keeps the phone's turns its own.
            yield* seeText(page, '#messages', 'The log ends with END.')
            yield* shoot('04-large-paste-sent')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then two viewports of paste, upload and a turn.
      60_000,
    )
  })
})
