import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { desktop, phone, platform, seeText, seeVisible } from '@notrecode/web-testing'
import { Effect, Schema } from 'effect'
import { Created, Started, form, invoke, meta, openQuestionCard, waitText } from './fixtures/question-card-session.ts'

/**
 * The "To answer" line over an ordinary form of three (owner ask tptqjkse, review of 2027-01-01), desktop and 390 px:
 *
 * - the form docked over the box draws exactly one "To answer" line, with Status closed: its chevron folds the form and
 *   opens it again, and Open large opens the first question;
 * - a thread whose questions wait in another thread shows no line above its box while Status is closed.
 *
 * The first question's room on a phone is logged and asserted: it must hold the whole first question.
 */

const row = '[data-question-waiting="row"]'
const fold = '[data-question-waiting="fold"]'
const large = '[data-question-waiting="large"]'
const folded = '[data-question-dock="folded"]'
const openWindow = '[data-question-window]'
const box = '[data-part="composer-dock"]'

describe('web: the To answer line over an ordinary form of three', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the docked form draws one line with Status closed: it folds, reopens and opens the first question large; another thread shows none',
      () =>
        Effect.gen(function* () {
          const { open } = yield* openQuestionCard()
          for (const size of [desktop, phone]) {
            const page: Page = yield* open(size)
            const server = yield* meta(page, 'notrecode-server')
            const token = yield* meta(page, 'notrecode-token')
            const call = (operation: string, input: Schema.Json) => invoke({ server, token, operation, input })
            const show = (threadId: string) =>
              Effect.promise(() => page.goto(`${page.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(threadId)}`, { timeout: 120_000 }))

            // The thread whose questions wait: a form of three docked over its box.
            const asking = (yield* Schema.decodeUnknownEffect(Created)(yield* call('threads.create', { title: 'ask batch' }))).id
            yield* call('messages.send', { thread: asking, parts: [{ _tag: 'Text', text: 'ask batch' }] })
            yield* Schema.decodeUnknownEffect(Started)(yield* call('agent.run', { threadId: asking, agent: 'claude-code' }))
            yield* show(asking)
            yield* seeVisible(page, form, 45_000)
            yield* waitText(page, `${form} [data-question-status]`, '0 of 3 answered')

            // Status is closed: exactly one line over the box, the form's own.
            yield* seeVisible(page, `${box} ${row}`)
            // This thread's own line: the one in its docked box. Other threads' questions are listed beside it (see below).
            const rows = yield* Effect.promise(() =>
              page
                .locator(`${box} ${row}`)
                .evaluateAll(nodes =>
                  nodes.map(node => `${node.closest('[data-part]')?.getAttribute('data-part') ?? 'none'}: ${(node.textContent ?? '').trim().slice(0, 80)}`),
                ),
            )
            assert.strictEqual(rows.length, 1, `${size.name}: one To answer line in the docked box, found ${JSON.stringify(rows)}`)
            // A form docked here with questions in another thread: the other thread's count stays listed, in its own part.
            // The desktop pass leaves its form of three unanswered, so the phone pass has one.
            if (size.name === 'phone') {
              const elsewhere = yield* Effect.promise(() => page.getByText(/in another thread/).count())
              assert.isAtLeast(elsewhere, 1, 'phone: a form docked here keeps the other threads questions listed beside it')
            }
            yield* seeVisible(page, `${box} ${fold}`)
            yield* seeVisible(page, `${box} ${large}`)
            assert.strictEqual(yield* Effect.promise(() => page.locator(folded).count()), 0, `${size.name}: the form opens unfolded`)

            // A phone holds the first question whole in the room the box gives it.
            if (size.name === 'phone') {
              const room = yield* Effect.promise(() =>
                page.evaluate(() => {
                  const body = document.querySelector<HTMLElement>('[data-question-body]')
                  const first = document.querySelector<HTMLElement>('[data-question-item]')
                  return { room: body?.clientHeight ?? 0, needs: first?.offsetHeight ?? 0 }
                }),
              )
              yield* Effect.logInfo(`question fit phone: first question needs ${String(room.needs)} px, room ${String(room.room)} px`)
              assert.isAtLeast(room.room, room.needs, `phone: the first question fits its room (${JSON.stringify(room)})`)
            }

            // The chevron folds the form, and the same chevron opens it again.
            yield* Effect.promise(() => page.locator(`${box} ${fold}`).click())
            yield* seeVisible(page, folded)
            yield* Effect.promise(() => page.locator(`${box} ${fold}`).click())
            yield* Effect.promise(() => page.waitForFunction(sel => document.querySelector(sel) === null, folded, { timeout: 10_000 }))
            yield* seeVisible(page, `${form} [data-question-status]`)

            // Open large opens the first question; Next moves on to the others.
            yield* Effect.promise(() => page.locator(`${box} ${large}`).click())
            // The marker is a zero-height wrapper; the drawn window is its viewport.
            const viewport = `${openWindow} [data-review-viewport]`
            yield* seeVisible(page, viewport)
            yield* seeText(page, viewport, 'Which database?')
            yield* Effect.promise(() => page.keyboard.press('Escape'))

            // Another thread, whose questions wait in the other thread: with Status closed, no line above its box.
            const other = (yield* Schema.decodeUnknownEffect(Created)(yield* call('threads.create', { title: 'Other thread' }))).id
            yield* show(other)
            yield* seeVisible(page, '#messages')
            assert.strictEqual(yield* Effect.promise(() => page.locator(`${box} ${row}`).count()), 0, `${size.name}: no line above the box for another thread`)
          }
        }),
      180_000,
    )
  })
})
