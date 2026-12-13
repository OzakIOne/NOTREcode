import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { Page } from '@playwright/test'
import { count, openSession, platform, seeAttached, seeText, type Viewport } from '@notrecode/web-testing'

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]

/**
 * Drags a file from the desktop over `selector`, as Finder hands one to the page: Chromium keeps the DataTransfer a
 * page builds, so the drag carries the `Files` type a real one does. `drop` lets go of it there.
 */
const dragFile = (page: Page, input: { readonly selector: string; readonly type: 'dragenter' | 'dragover' | 'drop' }) =>
  Effect.promise(() =>
    page.evaluate(({ selector, type }) => {
      const target = document.querySelector(selector)
      if (target === null) throw new Error(`nothing matches ${selector}`)
      const transfer = new DataTransfer()
      transfer.items.add(new File(['# Release notes\n\n- drop files anywhere on the thread\n'], 'release-notes.md', { type: 'text/markdown' }))
      target.dispatchEvent(new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true, clientX: 200, clientY: 200 }))
    }, input),
  )

describe('web: drop files on a thread', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a file dragged over the conversation shows the drop mask, and dropped there it joins the composer tray',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Noted.'] }]))
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `${viewport.name}-drop-files-${name}.png`)
            yield* seeAttached(page, '#message-draft')
            const conversation = '[data-thread-panel] [data-seen]'
            yield* dragFile(page, { selector: conversation, type: 'dragenter' })
            yield* dragFile(page, { selector: conversation, type: 'dragover' })
            yield* seeText(page, '[data-part="drop-overlay"]', 'Drop to attach')
            yield* shoot('01-mask')
            yield* dragFile(page, { selector: conversation, type: 'drop' })
            yield* seeText(page, '#attachment-tray', 'release-notes.md')
            assert.strictEqual(yield* count(page, '[data-part="drop-overlay"]', ''), 0, 'the mask leaves with the drop')
            yield* shoot('02-attached')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then a drag and a drop at two viewports.
      60_000,
    )
  })
})
