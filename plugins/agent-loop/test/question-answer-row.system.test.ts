import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { desktop, phone, platform, seeVisible } from '@notrecode/web-testing'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { Created, Started, invoke, meta, openQuestionCard } from './fixtures/question-card-session.ts'

/**
 * A question with choices and a typed answer (xt10wsh0): no quoted copy of the typed answer under the box, Skip sits on the
 * left of Submit in one action row with the same height and its label whole, and the attach control sits inside the box.
 */

const openQuestion = '[data-question="open"]'
const answerBox = '[data-question-own-answer]'
const submit = '[data-question-submit]'
const typed = 'Postgres with the replicas'

describe('web: a typed answer sits over one action row: Skip beside Submit, no quote', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'no quote under the box, Skip then Submit in one row of equal height, the + inside the box, on desktop and phone',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const { open, paths } = yield* openQuestionCard()
          yield* fs.makeDirectory(path.join(paths.artifacts, 'question-answer-row'), { recursive: true })
          for (const size of [desktop, phone]) {
            const page: Page = yield* open(size)
            const server = yield* meta(page, 'notrecode-server')
            const token = yield* meta(page, 'notrecode-token')
            const call = (operation: string, input: Schema.Json) => invoke({ server, token, operation, input })
            const asking = (yield* Schema.decodeUnknownEffect(Created)(yield* call('threads.create', { title: 'ask typed answer' }))).id
            // The phone's copy asks its own text (an open question with the same text in another thread is found again).
            const message = size === phone ? 'Ask typed answer for phone' : 'Ask typed answer'
            yield* call('messages.send', { thread: asking, parts: [{ _tag: 'Text', text: message }] })
            yield* Schema.decodeUnknownEffect(Started)(yield* call('agent.run', { threadId: asking, agent: 'default' }))
            yield* Effect.promise(() => page.goto(`${page.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(asking)}`, { timeout: 120_000 }))
            yield* seeVisible(page, openQuestion, 45_000)
            yield* seeVisible(page, answerBox, 20_000)
            yield* Effect.promise(() => page.locator(answerBox).click())
            yield* Effect.promise(() => page.keyboard.type(typed))
            const measured = yield* Effect.promise(() =>
              page.evaluate(
                ([submitSelector]) => {
                  const at = (selector: string) => {
                    const element = document.querySelector(selector)
                    if (!(element instanceof HTMLElement)) return undefined
                    const r = element.getBoundingClientRect()
                    return { x: r.left, y: r.top + r.height / 2, h: r.height, whole: element.scrollWidth <= element.clientWidth }
                  }
                  return {
                    quote: document.querySelectorAll('[data-question-kept]').length,
                    inBox: document.querySelectorAll('[data-question-composer] [data-question-attach]').length,
                    skip: at('[data-question="open"] [data-question-skip]'),
                    submit: at(submitSelector),
                  }
                },
                [submit] as const,
              ),
            )
            assert.strictEqual(measured.quote, 0, `${size.name}: no quoted copy of the typed answer under the box`)
            assert.strictEqual(measured.inBox, 1, `${size.name}: the + sits inside the answer box`)
            assert.isDefined(measured.skip, `${size.name}: Skip is on the page`)
            assert.isDefined(measured.submit, `${size.name}: Submit is on the page`)
            assert.isTrue(Math.abs((measured.skip?.y ?? 0) - (measured.submit?.y ?? 0)) < 4, `${size.name}: Skip and Submit share one row`)
            assert.isTrue((measured.skip?.x ?? 0) < (measured.submit?.x ?? 0), `${size.name}: Skip is left of Submit`)
            assert.isTrue(
              Math.abs((measured.skip?.h ?? 0) - (measured.submit?.h ?? 0)) < 1,
              `${size.name}: Skip is as tall as Submit (${String(measured.skip?.h)} and ${String(measured.submit?.h)})`,
            )
            assert.isTrue(measured.skip?.whole === true && measured.submit?.whole === true, `${size.name}: neither label is clipped`)
            yield* paths.shoot(page, `question-answer-row/typed-${size.name}.png`)
          }
        }),
      180_000,
    )
  })
})
