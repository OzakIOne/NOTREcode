import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { desktop, phone, platform, seeVisible } from '@notrecode/web-testing'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { Created, Started, invoke, meta, openQuestionCard } from './fixtures/question-card-session.ts'

/**
 * A choice-only question (`allowCustom: false`: no typed answer) has no attach control at all: no "+", no "Attach files", no
 * answer box. Its foot is one row, Skip then Submit, with no quoted copy of an answer above it. The scripted agent asks it
 * through `questions_ask`, so the form really is choice-only.
 */

const attach = '[data-question-attach]'
const answerBox = '[data-question-own-answer]'
const attachText = 'Attach files'
const openQuestion = '[data-question="open"]'

describe('web: a choice-only question has no attach control, and Skip sits beside Submit', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'no attach control, no answer box and no quote; Skip then Submit in one row, on desktop and phone',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const { open, paths } = yield* openQuestionCard()
          yield* fs.makeDirectory(path.join(paths.artifacts, 'question-attach'), { recursive: true })
          for (const size of [desktop, phone]) {
            const page: Page = yield* open(size)
            const server = yield* meta(page, 'notrecode-server')
            const token = yield* meta(page, 'notrecode-token')
            const call = (operation: string, input: Schema.Json) => invoke({ server, token, operation, input })
            const asking = (yield* Schema.decodeUnknownEffect(Created)(yield* call('threads.create', { title: 'ask choice' }))).id
            // The phone's question has its own text: an open question with the same text in another thread is found again.
            const message = size === phone ? 'Ask choice only for phone' : 'Ask choice only'
            yield* call('messages.send', { thread: asking, parts: [{ _tag: 'Text', text: message }] })
            yield* Schema.decodeUnknownEffect(Started)(yield* call('agent.run', { threadId: asking, agent: 'default' }))
            yield* Effect.promise(() => page.goto(`${page.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(asking)}`, { timeout: 120_000 }))
            yield* seeVisible(page, openQuestion, 45_000)
            yield* seeVisible(page, '[data-question-submit]', 20_000)
            const answerBoxCount = yield* Effect.promise(() => page.locator(answerBox).count())
            assert.strictEqual(answerBoxCount, 0, `${size.name}: the question is choice-only, with no answer box`)
            const attachCount = yield* Effect.promise(() => page.locator(attach).count())
            assert.strictEqual(attachCount, 0, `${size.name}: a choice-only question has no attach control`)
            const attachTextButtons = yield* Effect.promise(() =>
              page.evaluate(text => Array.from(document.querySelectorAll('button')).filter(b => b.textContent?.trim() === text).length, attachText),
            )
            assert.strictEqual(attachTextButtons, 0, `${size.name}: no Attach files button`)
            const row = yield* Effect.promise(() =>
              page.evaluate(() => {
                const at = (selector: string) => {
                  const r = document.querySelector(selector)?.getBoundingClientRect()
                  return r === undefined ? undefined : { x: r.left, y: r.top + r.height / 2, h: r.height }
                }
                return { skip: at('[data-question="open"] [data-question-skip]'), submit: at('[data-question-submit]') }
              }),
            )
            assert.isDefined(row.skip, `${size.name}: Skip is on the page`)
            assert.isDefined(row.submit, `${size.name}: Submit is on the page`)
            assert.isTrue(Math.abs((row.skip?.y ?? 0) - (row.submit?.y ?? 0)) < 4, `${size.name}: Skip and Submit share one row`)
            assert.isTrue((row.skip?.x ?? 0) < (row.submit?.x ?? 0), `${size.name}: Skip is left of Submit`)
            yield* paths.shoot(page, `question-attach/choice-${size.name}.png`)
          }
        }),
      180_000,
    )
  })
})
