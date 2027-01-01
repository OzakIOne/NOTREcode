import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { openStatus, phone, platform, seeVisible, type Viewport } from '@notrecode/web-testing'
import { Effect, Schema } from 'effect'
import { Created, Started, form, invoke, meta, openQuestionCard, waitText } from './fixtures/question-card-session.ts'

/**
 * A form of two docked over the composer box fits its box with no scroll at laptop and short laptop screens, and on a
 * phone: after the first answer, the current question's text, its options, its answer field and the Submit button are all
 * inside the box's visible height (owner ask 0p97w6zs). The Status sheet is open above the box with its Workstream ask and
 * its two triggers, as the owner saw it.
 */

const laptop: Viewport = { name: 'laptop', width: 1512, height: 875 }
const short: Viewport = { name: 'short', width: 1280, height: 720 }
const box = '[data-part="composer-dock"]'
/** The current question's text: the second question, which the first answer leaves as the one to answer. */
const current = 'Which cache should the release use?'

/** Whether the box scrolls, whether Submit and the current question's text sit inside the box's visible rectangle. */
const fit = (page: Page, question: string) =>
  Effect.promise(() =>
    page.evaluate(
      ({ box, form, question }) => {
        const scroller = document.querySelector<HTMLElement>(box)
        const submit = Array.from(document.querySelectorAll<HTMLElement>(`${form} button`)).find(el => el.textContent?.trim() === 'Submit')
        const everywhere = Array.from(document.querySelectorAll<HTMLElement>(`${form} *`))
        // The deepest element that holds the question's text: no child of it holds the text too.
        const text = everywhere.find(el => el.textContent?.includes(question) && !Array.from(el.children).some(c => c.textContent?.includes(question)))
        if (scroller === null || submit === undefined || text === undefined)
          return { scroll: -1, submitBottom: -1, boxBottom: -1, textTop: -1, textBottom: -1, chain: [] }
        const rect = scroller.getBoundingClientRect()
        const textRect = text.getBoundingClientRect()
        return {
          scroll: scroller.scrollHeight - scroller.clientHeight,
          submitBottom: Math.round(submit.getBoundingClientRect().bottom - rect.top),
          boxBottom: Math.round(rect.height),
          textTop: Math.round(textRect.top - rect.top),
          textBottom: Math.round(textRect.bottom - rect.top),
          // Every ancestor of the question's text up to the box: where its bottom edge is clipped, and by what.
          chain: (() => {
            const out: string[] = []
            for (let el: HTMLElement | null = text; el !== null && el !== scroller.parentElement; el = el.parentElement) {
              const cs = getComputedStyle(el)
              const r = el.getBoundingClientRect()
              out.push(
                `${el.tagName.toLowerCase()}${el.dataset['part'] === undefined ? '' : `[data-part=${el.dataset['part']}]`}${el.dataset['questionWindow'] === undefined ? '' : '[data-question-window]'} overflow ${cs.overflowY}/${cs.overflowX} height ${cs.height} (${Math.round(r.top - rect.top)}..${Math.round(r.bottom - rect.top)}) max ${cs.maxHeight} min ${cs.minHeight} flex ${cs.flex} position ${cs.position} scroll ${el.scrollHeight}/${el.clientHeight}`,
              )
            }
            return out
          })(),
        }
      },
      { box, form, question },
    ),
  )

describe('web: a form of two fits the composer box', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the current question, its options and Submit sit inside the box with no scroll at 1512x875, 1280x720 and on a phone',
      () =>
        Effect.gen(function* () {
          const { open } = yield* openQuestionCard()
          for (const size of [laptop, short, phone]) {
            const page: Page = yield* open(size)
            const server = yield* meta(page, 'notrecode-server')
            const token = yield* meta(page, 'notrecode-token')
            const call = (operation: string, input: Schema.Json) => invoke({ server, token, operation, input })
            const asking = (yield* Schema.decodeUnknownEffect(Created)(yield* call('threads.create', { title: 'ask long' }))).id
            yield* call('messages.send', { thread: asking, parts: [{ _tag: 'Text', text: 'ask long' }] })
            yield* Schema.decodeUnknownEffect(Started)(yield* call('agent.run', { threadId: asking, agent: 'claude-code' }))
            // The Status content above the box: two triggers armed for this thread (the thread's Triggers row), and one ask linked to it (Workstream).
            yield* call('wake.me', { threadId: asking, on: 'timer', target: '30m', message: 'Check the release notes' })
            yield* call('wake.me', { threadId: asking, on: 'timer', target: '2h', message: 'Check the fleet hosts' })
            yield* call('workstream.asks.capture', { thread: asking, messages: [{ text: 'Keep the fit test honest', seq: 1 }], apply: true })
            yield* Effect.promise(() => page.goto(`${page.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(asking)}`, { timeout: 120_000 }))
            yield* seeVisible(page, form, 45_000)
            yield* waitText(page, `${form} [data-question-status]`, '0 of 2 answered')
            // The first answer: the current question is then the second.
            yield* Effect.promise(() => page.locator(`${form} [data-question-choice="Alpha"]`).first().click())
            yield* waitText(page, `${form} [data-question-status]`, '1 of 2 answered')
            // Status open over the box, as the owner saw it (Triggers and Workstream above it); a phone draws Status as a sheet.
            if (size !== phone) {
              yield* openStatus(page)
              // Proof that Status is open: the Workstream banner above the box is drawn with height, and the thread's Triggers row with it.
              const work = page.locator('[data-part="thread-work"]').first()
              yield* seeVisible(page, '[data-part="thread-work"]', 20_000)
              const workBox = yield* Effect.promise(() => work.boundingBox())
              yield* Effect.logInfo(`status ${size.name}: workstream ${JSON.stringify(workBox)}`)
              assert.isNotNull(workBox, `${size.name}: Workstream is drawn`)
              assert.isAbove(workBox?.height ?? 0, 0, `${size.name}: Workstream has height`)
              yield* seeVisible(page, '[aria-label="Triggers"] >> nth=0', 20_000)
            }
            const measured = yield* fit(page, current)
            yield* Effect.logInfo(
              `fit ${size.name}: box scroll ${measured.scroll} px, Submit bottom ${measured.submitBottom} px of ${measured.boxBottom} px, current question ${measured.textTop} to ${measured.textBottom} px`,
            )
            if (size === short) for (const line of measured.chain) yield* Effect.logInfo(`chain ${line}`)
            assert.isTrue(measured.scroll >= 0, `${size.name}: the form and its Submit are in the page`)
            assert.isAtMost(measured.scroll, 0, `${size.name}: the box scrolls by ${measured.scroll} px`)
            assert.isAtLeast(measured.textTop, 0, `${size.name}: the current question's text starts inside the box`)
            assert.isAtMost(measured.textBottom, measured.boxBottom, `${size.name}: the current question's text ends inside the box`)
            assert.isAtMost(measured.submitBottom, measured.boxBottom, `${size.name}: Submit sits below the box's visible edge`)
          }
        }),
      180_000,
    )
  })
})
