import * as NodeServices from '@effect/platform-node/NodeServices'
import { chromium, type Page } from '@playwright/test'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Path } from 'effect'
import { serveSandbox } from '../sandbox/serve.ts'
import { capturePicture, captureLink, captureViewport, capturing, sceneClock } from './scene-captures.ts'
import { writeScreenshot } from '@notrecode/web-testing/screenshot-write'

/**
 * The Files panel's gestures in Chromium, on the `tools-core-files-populated` and `-phone` scenes: a scene draws a state,
 * so this one types in Go to file, edits over the drawn lines, finds with ⌘F and draws the change inline, checks what each
 * shows, and photographs each at both widths under `NOTRECODE_SCREENSHOTS=1`. The edit is the one that can go wrong in a
 * way only a browser shows: the text box must lie exactly over the drawn lines, or the caret lands beside the text.
 */

const shot = (page: Page, viewport: '1280' | '390', name: string) =>
  Effect.gen(function* () {
    if (!capturing) return
    const path = yield* Path.Path
    const file = path.join(import.meta.dirname, '..', 'artifacts', `${viewport === '390' ? 'phone' : 'desktop'}-files-${name}.png`)
    yield* writeScreenshot({ file, bytes: yield* capturePicture(page, viewport) })
  })

const open = (browser: Awaited<ReturnType<typeof chromium.launch>>, url: string, viewport: '1280' | '390') =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const opened = await browser.newPage({ viewport: captureViewport(viewport), reducedMotion: 'reduce', colorScheme: 'dark' })
      await opened.clock.setFixedTime(sceneClock)
      await opened.goto(`${url}${captureLink(viewport === '390' ? 'tools-core-files-phone' : 'tools-core-files-populated', viewport)}`)
      await opened.locator('[data-files-line="5"]').waitFor()
      return opened
    }),
    (page: Page) => Effect.promise(() => page.close()),
  )

describe('web: the Files panel', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'goes to a file, edits over the drawn lines, finds in the file and draws its change, at 1280 and 390',
      () =>
        Effect.gen(function* () {
          const pages = yield* serveSandbox()
          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            closed => Effect.promise(() => closed.close()),
          )
          for (const viewport of ['1280', '390'] as const) {
            // Go to file: ⌘P from the code, the ranked paths replace the tree (a phone turns to the tree to show them).
            const goTo = yield* open(browser, pages.url, viewport)
            yield* Effect.promise(async () => {
              await goTo.locator('[data-files-viewer]').focus()
              await goTo.keyboard.press('ControlOrMeta+KeyP')
              const query = goTo.locator('[data-files-query]')
              await query.waitFor()
              await goTo.waitForFunction(
                () => document.activeElement?.shadowRoot?.activeElement?.matches('[data-files-query]') ?? document.activeElement?.matches('[data-files-query]'),
              )
              await query.fill('upload')
              await goTo.locator('[data-files-result="src/upload.ts"][aria-selected="true"]').waitFor()
            })
            yield* shot(goTo, viewport, '01-go-to-file')

            // Edit: the text box lies over the lines, so a caret placed after line 5's text types at its end.
            const edit = yield* open(browser, pages.url, viewport)
            const aligned = yield* Effect.promise(async () => {
              await edit.locator('[data-files-action="edit"]').click()
              const editor = edit.locator('[data-files-editor="retry.ts"]')
              await editor.waitFor()
              const box = await editor.boundingBox()
              const line = await edit.locator('[data-files-line="5"] > span').boundingBox()
              const first = await edit.locator('[data-files-line="1"] > span').boundingBox()
              if (box === null || line === null) throw new Error('the editor and line 5 are drawn')
              // A click just past line 5's drawn text: with the box over the lines, the caret lands at that line's end.
              await editor.click({ position: { x: Math.min(box.width - 4, line.x + line.width - box.x + 2), y: line.y - box.y + line.height / 2 } })
              await edit.keyboard.type(' // edited')
              await edit.locator('[data-files-line="5"]', { hasText: '// edited' }).waitFor()
              return { box, line, first }
            })
            assert.isNotNull(aligned.box)
            assert.isNotNull(aligned.first)
            assert.isNotNull(aligned.line)
            assert.isAtMost(Math.abs(aligned.box.x - aligned.first.x), 1, 'the text box starts where the drawn text starts')
            assert.isAtMost(Math.abs(aligned.box.y - aligned.first.y), 1, 'the text box’s first line is the first drawn line')
            yield* shot(edit, viewport, '02-edit')

            // Find: ⌘F, every match marked, the count.
            const find = yield* open(browser, pages.url, viewport)
            const count = yield* Effect.promise(async () => {
              await find.locator('[data-files-viewer]').focus()
              await find.keyboard.press('ControlOrMeta+KeyF')
              await find.locator('[data-files-find-input]').fill('upload')
              await find.locator('[data-files-match]').first().waitFor()
              return find.locator('[data-files-find-count]').innerText()
            })
            assert.strictEqual(count, '4 of 7')
            yield* shot(find, viewport, '03-find')

            // The change against the base, drawn inline: the removed fixed delay back above the backoff.
            const changes = yield* open(browser, pages.url, viewport)
            yield* Effect.promise(async () => {
              await changes.locator('[data-files-action="diff"]').click()
              await changes.locator('[data-files-deleted="4"]').waitFor()
            })
            yield* shot(changes, viewport, '04-changes')
          }
        }).pipe(Effect.scoped),
      // Builds and serves the sandbox, then Chromium at two widths, four pages each.
      120_000,
    )
  })
})
