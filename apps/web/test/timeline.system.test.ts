import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { click, fill, openSession, platform, press, seeAttached, seeText, type Viewport } from '@notrecode/web-testing'
import { openFolds } from './fixtures/folds.ts'

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const answer = ['Here is a helper:\n\n', '```ts\nexport const add = (a: number, b: number) => a + b\n```\n\n', '| a | b |\n| - | -: |\n| 1 | 2 |\n']

/** Per viewport: an answer with a code block and a table, then a tool call held for approval and the answer after it. */
const script = JSON.stringify(
  viewports.flatMap(() => [{ text: answer }, { text: ['Writing.'], toolCalls: [{ name: 'demo_write', params: { text: 'hello' } }] }, { text: ['Saved.'] }]),
)

describe('web: the timeline is an Effect UI body the thread view hosts', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws an answer as Markdown, a tool row that opens to its input and result, and the turn footer under it',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `timeline-${viewport.name}-${name}.png`)

            yield* fill(page, '#message-draft', `Explain add (${viewport.name})`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages [data-language="ts"]', 'export const add')
            yield* seeAttached(page, '#messages [data-markdown-table="scroll"] td[data-align="right"]')
            yield* shoot('01-markdown')

            yield* fill(page, '#message-draft', 'Write a note')
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#approval', 'Demo write')
            yield* click(page, 'button', 'Allow once')
            yield* seeText(page, '#messages', 'Saved.')
            // The run ended: its settled tool calls fold under one "Worked for" row, opened to read them.
            yield* openFolds(page)
            yield* seeText(page, '#messages [data-part="tool"][data-status="done"]', 'Demo write')
            yield* Effect.promise(() => page.locator('[data-part="tool-head"]', { hasText: 'Demo write' }).click())
            yield* seeText(page, '[data-part="tool-body"]', 'hello')
            assert.strictEqual(
              yield* Effect.promise(() => page.locator('[data-part="tool-head"]', { hasText: 'Demo write' }).getAttribute('aria-expanded')),
              'true',
            )
            // The agent loop's slot bodies draw inside the Effect UI timeline: the turn's summary line under it.
            yield* Effect.promise(() =>
              page.locator('#messages [data-part="turn-footer"] [data-turn-summary]').first().waitFor({ state: 'attached', timeout: 0 }),
            )
            yield* shoot('02-tool-open')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then three scripted turns per viewport.
      90_000,
    )
  })
})
