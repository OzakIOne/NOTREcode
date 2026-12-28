import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Schema } from 'effect'
import { fill, openSession, platform, press, seeText, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'
import { AnnotationListing } from '../src/contracts.ts'

const artifacts = new URL('../artifacts', import.meta.url).pathname

const answer = 'The retry loop runs three times before it gives up, then the job is marked failed.'
const script = JSON.stringify([{ text: [answer] }, { text: [answer] }])

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 860 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const passage = 'runs three times before it gives up'

const selectPassage = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(needle => {
      const holder = [...document.querySelectorAll('[data-turn="agent"][data-message-id]')].find(each => each.textContent?.includes(needle))
      const walker = holder === undefined ? undefined : document.createTreeWalker(holder, NodeFilter.SHOW_TEXT)
      let node: Node | null | undefined = walker?.nextNode()
      while (node !== null && node !== undefined && node.textContent?.includes(needle) !== true) node = walker?.nextNode()
      if (node === null || node === undefined) return
      const start = node.textContent?.indexOf(needle) ?? -1
      const range = document.createRange()
      range.setStart(node, start)
      range.setEnd(node, start + needle.length)
      window.getSelection()?.removeAllRanges()
      window.getSelection()?.addRange(range)
    }, passage),
  )

describe('web: annotations', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'an annotation holds a file pasted next to a mention and saves on Enter',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors, invoke } = yield* openSession(script, { artifacts })
          if (globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1')
            yield* (yield* FileSystem.FileSystem).makeDirectory(`${paths.artifacts}/annotations`, { recursive: true })
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `annotations/${name}-${viewport.name}.png`)
            yield* fill(page, '#message-draft', `How does the retry work (${viewport.name})?`)
            yield* press(page, '#message-draft', 'Enter')
            // The posted answer, not its streamed preview: a passage is selected in a message the thread keeps.
            yield* seeText(page, '#messages [data-turn="agent"][data-message-id]', 'then the job is marked failed')
            // The turn is over: nothing redraws the answer under the selection.
            yield* Effect.promise(() => page.locator('#thread-working').waitFor({ state: 'detached', timeout: 30_000 }))

            yield* Effect.promise(() => page.locator('[data-annotations="layer"]').waitFor({ state: 'attached', timeout: 30_000 }))
            if (viewport.touch) yield* Effect.promise(() => page.locator('#messages [data-turn="agent"][data-message-id]').last().tap())
            yield* selectPassage(page)
            yield* seeVisible(page, '[data-annotations="annotate"]', 30_000)
            if (viewport.touch === true) {
              const size = yield* Effect.promise(() => page.locator('[data-annotations="annotate"]').boundingBox())
              assert.isAtLeast(size?.height ?? 0, 44, 'a finger-sized Annotate')
            }
            yield* Effect.promise(() => page.locator('[data-annotations="annotate"]').click())
            yield* seeVisible(page, '[data-annotations="comment-field"]')
            yield* fill(page, '[data-annotations="comment-field"]', 'Match @file:retry.ts please')
            const field = page.locator('[data-annotations="comment-field"]')
            yield* seeVisible(page, '[data-annotations="comment-field"] [data-token="@file:retry.ts"]')
            yield* Effect.promise(() =>
              field.evaluate(node => {
                const data = new DataTransfer()
                data.items.add(new File(['retry count = 3'], 'trace.txt', { type: 'text/plain' }))
                node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
              }),
            )
            yield* seeVisible(page, '[data-annotations="comment"] [data-part="pending-file"]', 30_000)
            yield* Effect.promise(() => page.locator('[data-annotations="save"]:enabled').waitFor())
            const card = page.locator('[data-annotations="comment"]')
            const attach = card.getByRole('button', { name: 'Attach files' })
            assert.strictEqual(yield* Effect.promise(() => attach.getAttribute('data-tip')), 'Attach files')
            const row = card.locator('[data-part="pending-file"]')
            const layout = yield* Effect.promise(() =>
              row.evaluate(node => {
                const bounds = node.getBoundingClientRect()
                const remove = node.querySelector('[data-part="tray-remove"]')?.getBoundingClientRect()
                return { border: getComputedStyle(node).borderTopWidth, left: bounds.left, target: Math.min(remove?.width ?? 0, remove?.height ?? 0) }
              }),
            )
            assert.strictEqual(layout.border, '0px')
            assert.strictEqual(layout.left, (yield* Effect.promise(() => field.boundingBox()))?.x)
            if (viewport.touch) assert.isAtLeast(layout.target, 44)
            yield* shoot('field-after')
            yield* press(page, '[data-annotations="comment-field"]', 'Enter')
            yield* Effect.promise(() => field.waitFor({ state: 'detached' }))
            yield* seeText(page, '[data-annotations="open"]', '1 annotation')
            const threadId = new URL(page.url()).searchParams.get('thread') ?? ''
            const saved = yield* invoke('annotations.list', { threadId }).pipe(
              Effect.map(Schema.decodeUnknownSync(AnnotationListing)),
              Effect.repeat({ until: result => result.annotations.length > 0, times: 20 }),
            )
            const annotation = saved.annotations[0]
            assert.strictEqual(annotation?.comment, 'Match @file:retry.ts please')
            assert.deepStrictEqual(
              annotation?.attachments?.map(file => [file.name, file.mediaType, file.size]),
              [['trace.txt', 'text/plain', 15]],
            )
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // A cold dev server and two browser sessions on the fleet.
      240_000,
    )
  })
})
