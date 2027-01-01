import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { desktop, phone, platform, seeVisible } from '@notrecode/web-testing'
import { Effect, Schema } from 'effect'
import { Created, Started, invoke, meta, openQuestionCard } from './fixtures/question-card-session.ts'

/**
 * A question docked above the composer box, with its choices, a typed answer box and the foot row (Skip and Submit) under the
 * box, at 1280x800 and 390x844: the foot row is fully inside the dock's visible rectangle and is the element at its own centre,
 * so no row of the dock below the card (the "to answer" bar) covers Submit or Skip (owner, the docked cut-off).
 */

const dock = '[data-part="composer-dock"]'
const form = `${dock} [data-question="open"]`

/** Submit and Skip as the dock shows them: their boxes against the dock, and what is on top at their centres. */
const foot = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(
      ({ dock, form }) => {
        const box = document.querySelector<HTMLElement>(dock)
        const card = document.querySelector<HTMLElement>(form)
        const submit = card?.querySelector<HTMLElement>('[data-question-submit]') ?? null
        const skip = Array.from(card?.querySelectorAll<HTMLElement>('[data-question-skip]') ?? []).find(
          el => submit !== null && el.parentElement !== null && el.parentElement === submit.parentElement,
        )
        if (box === null || card === null || submit === null || skip === undefined) return { ok: false as const, reason: 'missing the card, Submit or Skip' }
        const b = box.getBoundingClientRect()
        const measure = (el: HTMLElement) => {
          const r = el.getBoundingClientRect()
          const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
          const inside = top !== null && (el === top || el.contains(top))
          const covered = top === null ? 'nothing' : `${top.tagName.toLowerCase()} ${top.getAttribute('data-part') ?? top.className}`.trim()
          return { top: Math.round(r.top - b.top), bottom: Math.round(r.bottom - b.top), inside, covered }
        }
        const s = measure(submit)
        const k = measure(skip)
        // The options: each one's part inside its own scrolling box (what shows) must not reach Submit or Skip, and the
        // box must end above the row (owner: Submit and Skip covered "Change permissions" and "Spend money").
        const scroll = card.querySelector<HTMLElement>('[data-question-scroll]')
        const bodyRect = scroll?.getBoundingClientRect() ?? null
        const overlaps = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
        const shown = (el: HTMLElement) => {
          const r = el.getBoundingClientRect()
          if (bodyRect === null) return r
          return new DOMRect(r.left, Math.max(r.top, bodyRect.top), r.width, Math.min(r.bottom, bodyRect.bottom) - Math.max(r.top, bodyRect.top))
        }
        const sr = submit.getBoundingClientRect()
        const kr = skip.getBoundingClientRect()
        const choices = Array.from(card.querySelectorAll<HTMLElement>('[data-question-choice]'))
        const overlapping = choices
          .filter(el => {
            const r = shown(el)
            return r.height > 0 && (overlaps(r, sr) || overlaps(r, kr))
          })
          .map(el => el.getAttribute('data-question-choice') ?? '')
        const rowTop = Math.round(Math.min(sr.top, kr.top) - b.top)
        const bodyBottom = bodyRect === null ? null : Math.round(bodyRect.bottom - b.top)
        // What the dock holds below the card: its children with their text, so a cover is named in the log.
        const below = Array.from(box.querySelectorAll<HTMLElement>('*'))
          .filter(el => !card.contains(el) && !el.contains(card) && el.children.length === 0 && el.textContent?.trim())
          .map(
            el =>
              `${Math.round(el.getBoundingClientRect().top - b.top)}..${Math.round(el.getBoundingClientRect().bottom - b.top)} ${el.textContent?.trim().slice(0, 40)}`,
          )
        return {
          ok: true as const,
          boxHeight: Math.round(b.height),
          submit: s,
          skip: k,
          bodyBottom,
          rowTop,
          overlapping,
          below,
        }
      },
      { dock, form },
    ),
  )

describe('web: a docked question keeps Skip and Submit visible', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'Skip and Submit sit inside the docked box and are not covered, at 1280x800 and on a phone',
      () =>
        Effect.gen(function* () {
          const { open } = yield* openQuestionCard()
          for (const size of [desktop, phone]) {
            const page: Page = yield* open(size)
            const server = yield* meta(page, 'notrecode-server')
            const token = yield* meta(page, 'notrecode-token')
            const call = (operation: string, input: Schema.Json) => invoke({ server, token, operation, input })
            const asking = (yield* Schema.decodeUnknownEffect(Created)(yield* call('threads.create', { title: 'ask docked access' }))).id
            // The phone's copy asks its own text (an open question with the same text in another thread is found again).
            const message = size === phone ? 'Ask docked access for phone' : 'Ask docked access'
            yield* call('messages.send', { thread: asking, parts: [{ _tag: 'Text', text: message }] })
            yield* Schema.decodeUnknownEffect(Started)(yield* call('agent.run', { threadId: asking, agent: 'default' }))
            yield* Effect.promise(() => page.goto(`${page.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(asking)}`, { timeout: 120_000 }))
            yield* seeVisible(page, form, 45_000)
            const measured = yield* foot(page)
            yield* Effect.logInfo(`dock ${size.name}: ${JSON.stringify(measured)}`)
            assert.isTrue(measured.ok, `${size.name}: ${measured.ok ? '' : measured.reason}`)
            if (!measured.ok) return
            assert.isAtLeast(measured.submit.top, 0, `${size.name}: Submit starts inside the dock`)
            assert.isAtMost(measured.submit.bottom, measured.boxHeight, `${size.name}: Submit ends inside the dock`)
            assert.isAtLeast(measured.skip.top, 0, `${size.name}: Skip starts inside the dock`)
            assert.isAtMost(measured.skip.bottom, measured.boxHeight, `${size.name}: Skip ends inside the dock`)
            assert.isTrue(measured.submit.inside, `${size.name}: Submit is not covered (${measured.submit.covered})`)
            assert.isTrue(measured.skip.inside, `${size.name}: Skip is not covered (${measured.skip.covered})`)
            // The options scroll in their own box that ends above the answer row, so no visible option lies under Submit or Skip.
            assert.isNotNull(measured.bodyBottom, `${size.name}: the choices have their own scrolling box`)
            assert.isAtMost(measured.bodyBottom ?? 0, measured.rowTop, `${size.name}: the choices end above the answer row`)
            assert.deepEqual(measured.overlapping, [], `${size.name}: options under Submit or Skip`)
          }
        }),
      180_000,
    )
  })
})
