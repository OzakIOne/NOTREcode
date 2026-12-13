import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem } from 'effect'
import { openSession, platform, pressKey, seeAttached, seeText, type Viewport } from '@notrecode/web-testing'

/**
 * Where the composer sits in the document: first on the new-thread page, so Tab reaches the draft before the first-run
 * card (R13-N); after the timeline once the thread has messages, as Slack's and Linear's composers follow what they
 * answer, with a "Jump to composer" skip link (GitHub's "Skip to content") at the top. Sending the first message moves
 * it and keeps the focus and caret in the draft. Screenshots under `apps/web/artifacts/polish/pp12-order/`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const script = JSON.stringify(viewports.map(viewport => ({ text: [`Answered (${viewport.name}).`] })))

/** Whether the composer card comes after the timeline's scroll column in the document. */
const composerAfterTimeline = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const scroll = document.querySelector('[id$="thread-scroll"]')
      const card = document.querySelector('[data-part="composer-card"]')
      if (scroll === null || card === null) return null
      return Boolean(scroll.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING)
    }),
  )

const focusInDraft = (page: Page) => Effect.promise(() => page.evaluate(() => document.activeElement?.closest('[id$="message-draft"]') != null))

describe('web: the composer follows the timeline once a thread has messages', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'first on the new-thread page; after the first send it follows the timeline and keeps the focus; a skip link jumps to it',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          yield* Effect.flatMap(FileSystem.FileSystem, fs => fs.makeDirectory(`${paths.artifacts}/polish/pp12-order`, { recursive: true }))
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* seeAttached(page, '#message-draft')
            assert.isFalse(yield* composerAfterTimeline(page), 'the new-thread page puts the composer first')
            yield* Effect.promise(() => page.locator('#message-draft').click())
            yield* Effect.promise(() => page.keyboard.type(`Hello (${viewport.name})`))
            yield* pressKey(page, 'Enter')
            yield* seeText(page, '#messages', `Answered (${viewport.name}).`)
            assert.isTrue(yield* composerAfterTimeline(page), 'a thread with messages puts the composer after the timeline')
            assert.isTrue(yield* focusInDraft(page), 'the first send keeps the focus in the draft')
            yield* Effect.promise(() => page.keyboard.type('next'))
            yield* seeText(page, '#message-draft', 'next')

            const skip = page.getByRole('button', { name: 'Jump to composer' })
            yield* Effect.promise(() => skip.focus())
            yield* paths.shoot(page, `polish/pp12-order/skip-link-${viewport.name}.png`)
            yield* pressKey(page, 'Enter')
            // The focus moves with the command the press runs: wait for it rather than read the next frame.
            yield* Effect.promise(() =>
              page.waitForFunction(() => document.activeElement?.closest('[id$="message-draft"]') != null, undefined, { timeout: 5000 }),
            )
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, one scripted turn per viewport.
      90_000,
    )
  })
})
