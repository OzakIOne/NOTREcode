import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { desktop, phone, platform, seeVisible } from '@notrecode/web-testing'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { Created, Started, invoke, meta, openQuestionCard } from './fixtures/question-card-session.ts'

/**
 * A question with a header, a long question text, several choices with descriptions and one recommended (gdd9eq1d): the
 * question text shows under the header, and the foot of the card (Submit) is on screen and not covered by another layer.
 */

const openQuestion = '[data-question="open"]'
const questionText = `${openQuestion} >> text=which actions should still wait for you`
const submit = '[data-question-submit]'

describe('web: a question with a header shows its text, and its foot is not cut off', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the question text shows under the header, and Submit is on screen and not covered, on desktop and phone',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const { open, paths } = yield* openQuestionCard()
          yield* fs.makeDirectory(path.join(paths.artifacts, 'question-title'), { recursive: true })
          for (const size of [desktop, phone]) {
            const page: Page = yield* open(size)
            const server = yield* meta(page, 'notrecode-server')
            const token = yield* meta(page, 'notrecode-token')
            const call = (operation: string, input: Schema.Json) => invoke({ server, token, operation, input })
            const asking = (yield* Schema.decodeUnknownEffect(Created)(yield* call('threads.create', { title: 'ask full access' }))).id
            // The phone's copy asks its own text (an open question with the same text in another thread is found again).
            const message = size === phone ? 'Ask full access for phone' : 'Ask full access'
            yield* call('messages.send', { thread: asking, parts: [{ _tag: 'Text', text: message }] })
            yield* Schema.decodeUnknownEffect(Started)(yield* call('agent.run', { threadId: asking, agent: 'default' }))
            yield* Effect.promise(() => page.goto(`${page.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(asking)}`, { timeout: 120_000 }))
            yield* seeVisible(page, openQuestion, 45_000)
            yield* seeVisible(page, questionText, 20_000)
            const header = yield* Effect.promise(() => page.locator(`${openQuestion} [data-question-header]`).first().textContent())
            assert.strictEqual(header?.trim(), 'Full access', `${size.name}: the header shows above the question text`)
            const foot = yield* Effect.promise(() =>
              page.evaluate(
                ([submitSelector]) => {
                  const button = document.querySelector(submitSelector)
                  if (!(button instanceof HTMLElement)) return 'missing'
                  const r = button.getBoundingClientRect()
                  const inView = r.top >= 0 && r.bottom <= window.innerHeight
                  const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
                  if (!inView) return 'outside the viewport'
                  return top !== null && button.contains(top) ? 'ok' : 'covered by another layer'
                },
                [submit] as const,
              ),
            )
            assert.strictEqual(foot, 'ok', `${size.name}: Submit is on screen and not covered (${foot})`)
            yield* paths.shoot(page, `question-title/full-access-${size.name}.png`)
          }
        }),
      180_000,
    )
  })
})
