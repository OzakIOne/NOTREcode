import * as NodeServices from '@effect/platform-node/NodeServices'
import { chromium, type Page } from '@playwright/test'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Path } from 'effect'
import { serveSandbox } from '../sandbox/serve.ts'
import { capturePicture, captureLink, captureViewport, capturing, sceneClock } from './scene-captures.ts'
import { writeScreenshot } from '@notrecode/web-testing/screenshot-write'

/**
 * The Drops panel's send sheet in Chromium, on the `drop-populated` scene (its `drop.targets` fixture): a file dropped on
 * the panel is read, then offered to each place it can go. A scene draws a state, not a gesture, so this one drops the
 * file the way Finder hands one to the page and photographs the sheet at both widths under `NOTRECODE_SCREENSHOTS=1`.
 */

const dropFile = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const panel = document.querySelector('#drop-panel')
      if (panel === null) throw new Error('the Drops panel is not drawn')
      const transfer = new DataTransfer()
      transfer.items.add(new File(['# Release notes\n\n- send a file from the Drops panel\n'], 'release-notes.md', { type: 'text/markdown' }))
      for (const type of ['dragenter', 'dragover', 'drop'])
        panel.dispatchEvent(new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true }))
    }),
  )

describe('web: the Drops send sheet', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'a file dropped on the Drops panel offers each device and installation it can go to',
      () =>
        Effect.gen(function* () {
          const pages = yield* serveSandbox()
          const path = yield* Path.Path
          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            closed => Effect.promise(() => closed.close()),
          )
          for (const viewport of ['1280', '390'] as const) {
            const page = yield* Effect.acquireRelease(
              Effect.promise(async () => {
                const opened = await browser.newPage({ viewport: captureViewport(viewport), reducedMotion: 'reduce', colorScheme: 'dark' })
                await opened.clock.setFixedTime(sceneClock)
                await opened.goto(`${pages.url}${captureLink(viewport === '390' ? 'drop-phone' : 'drop-populated', viewport)}`)
                return opened
              }),
              (opened: Page) => Effect.promise(() => opened.close()),
            )
            yield* Effect.promise(() => page.locator('[data-drop]').first().waitFor())
            yield* dropFile(page)
            yield* Effect.promise(() => page.locator('[data-drop-send="release-notes.md"] [data-drop-target="build-box"]').waitFor())
            const rows = yield* Effect.promise(() => page.locator('[data-drop-target]').allInnerTexts())
            assert.deepStrictEqual(
              rows.map(row => row.replace(/\s+/gu, ' ').trim()),
              ['MacBook device · online', 'build-box installation · offline'],
            )
            const height = yield* Effect.promise(() => page.locator('[data-drop-target="MacBook"]').evaluate(row => row.getBoundingClientRect().height))
            assert.isAtLeast(height, 44, 'a target row is a 44 px touch target')
            if (capturing) {
              const file = path.join(import.meta.dirname, '..', 'artifacts', `${viewport === '390' ? 'phone' : 'desktop'}-drop-send-sheet.png`)
              yield* writeScreenshot({ file, bytes: yield* capturePicture(page, viewport) })
            }
          }
        }).pipe(Effect.scoped),
      // Builds and serves the sandbox, then Chromium at two widths.
      120_000,
    )
  })
})
