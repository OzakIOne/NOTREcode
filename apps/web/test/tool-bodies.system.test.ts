import { assert, describe, it } from '@effect/vitest'
import { Effect, Path } from 'effect'
import { openFolds } from './fixtures/folds.ts'
import { fill, openSession, platform, press, seeText } from '@notrecode/web-testing'

/**
 * An opened tool row shows the body the plugin that owns the tool draws (`timeline.tool.body:<tool>`, tools-core's
 * `ui/tool-body` island): a read's numbered lines, a search's matches by file. Two rows open at once each draw their
 * own call: the island's Command is provided per instance, so it never reads the first row's params for both.
 */

const turns = [
  { toolCalls: [{ id: 'c1', name: 'fs_read', params: { path: 'package.json', limit: 3 } }] },
  { toolCalls: [{ id: 'c2', name: 'fs_grep', params: { pattern: '"name": "@notrecode/web"', path: 'package.json' } }] },
  { text: ['Read and searched.'] },
]

describe('web: tool rows drawn by their plugin', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'two opened rows draw their own bodies: the read’s numbered lines and the search’s matches',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const project = path.resolve(import.meta.dirname, '..')
          const { open, pageErrors } = yield* openSession(JSON.stringify(turns), { devArgs: ['--project', project] })
          const page = yield* open({ name: 'desktop', width: 1280, height: 900 })
          yield* fill(page, '#message-draft', 'Look at the package')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'Read and searched.')
          yield* openFolds(page)
          const heads = page.locator('[data-part="tool-head"]')
          yield* Effect.promise(() => heads.nth(1).waitFor())
          const labels = yield* Effect.promise(() => heads.allInnerTexts())
          assert.match(labels[0] ?? '', /\bRead\b/u)
          assert.match(labels[1] ?? '', /\bGrep\b/u)
          // The two calls ran side by side, so `openFolds` opened them from their group's lines: both rows are open.
          yield* seeText(page, '[data-tool-body="fs.read"]', '"name": "@notrecode/web"')
          yield* seeText(page, '[data-tool-body="fs.grep"]', 'package.json')
          const gutters = yield* Effect.promise(() => page.locator('[data-tool-body="fs.read"] [data-tone] span:first-child').allInnerTexts())
          assert.deepStrictEqual(gutters, ['1', '2', '3'], 'the read’s lines carry their numbers')
          assert.strictEqual(
            yield* Effect.promise(() => page.locator('[data-tool-body="fs.grep"] [data-tool-body-lines]').count()),
            1,
            'the search draws its own body, not the read’s',
          )
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, one scripted turn with two tool calls.
      90_000,
    )
  })
})
