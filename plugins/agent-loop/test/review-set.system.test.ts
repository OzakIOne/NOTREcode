import { assert, describe, it } from '@effect/vitest'
import { openSession, openStatus, platform, waitStep } from '@notrecode/web-plugin/testing'
import { Effect } from 'effect'
import { Asked, Created, desktop, ownerOf, type Page, phone } from './review-pages.ts'

/**
 * Look, on the row of a waiting review: the review opens over the thread at once, and every way out of it — the close
 * button, Escape, Back, Send — leaves the person on that thread as it was, never in the Questions tab.
 */

/** What the thread looks like around a review: the address, how far it is scrolled, and the tabs that are open. */
const placeOf = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => ({
      address: globalThis.location.search,
      scrolled: document.querySelector<HTMLElement>('[data-part="thread-scroll"]')?.scrollTop ?? null,
      tabs: [...document.querySelectorAll('[role="tab"]')].map(tab => tab.textContent),
    })),
  )

/** Counts every Questions panel the page draws from now on, however briefly: a flash of it is what the person saw. */
const watchForPanel = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const root = document.documentElement
      root.dataset['panelsSeen'] = '0'
      new MutationObserver(() => {
        if (document.querySelector('[data-questions-panel]') !== null) root.dataset['panelsSeen'] = '1'
      }).observe(document.body, { childList: true, subtree: true })
    }),
  )
const panelSeen = (page: Page) => Effect.promise(() => page.evaluate(() => document.documentElement.dataset['panelsSeen']))

describe('web: Look on a waiting review', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    for (const viewport of [desktop, phone])
      it.effect(
        `opens it at once and leaves the thread as it was at ${viewport.width} px`,
        () =>
          Effect.gen(function* () {
            const { open, pageErrors } = yield* openSession('[]', { artifacts: new URL('../artifacts', import.meta.url).pathname })
            const page = yield* open(viewport)
            const { call, stored } = yield* ownerOf(page)
            const before = yield* stored('look-before', { gap: 16, since: false })
            const after = yield* stored('look-after', { gap: 9, since: true })
            const thread = yield* call('threads.create', { title: 'Machines page' }, Created)
            const asked = yield* call(
              'questions.ask',
              {
                threadId: thread.id,
                questions: [
                  {
                    question: 'Is the new Machines page good?',
                    review: { changes: [{ title: 'An offline machine says since when', before: before.id, after: after.id }] },
                  },
                ],
              },
              Asked,
            )
            const review = `[data-visual-review="${asked.questionId}"]`
            const look = page.locator(`[data-question-look="${asked.questionId}"]`).first()
            const press = (selector: string) =>
              Effect.promise(() => (viewport.touch === true ? page.locator(selector).first().tap() : page.locator(selector).first().click()))

            yield* Effect.promise(() => page.goto(`${new URL(page.url()).origin}/?thread=${encodeURIComponent(thread.id)}`))
            yield* openStatus(page, '', `[data-question-look="${asked.questionId}"]`)
            yield* Effect.promise(() => look.waitFor({ state: 'visible', timeout: 20_000 }))
            const place = yield* placeOf(page)
            yield* watchForPanel(page)

            const opened = Effect.gen(function* () {
              yield* press(`[data-question-look="${asked.questionId}"]`)
              yield* Effect.promise(() => page.locator('[data-review-title]').first().waitFor({ state: 'visible', timeout: 20_000 }))
            })
            const closed = Effect.promise(() => page.locator(review).waitFor({ state: 'detached', timeout: 20_000 }))

            const waysOut = [
              ['the close button', press('[aria-label="Close, and go on later"]')],
              ['Escape', Effect.promise(() => page.keyboard.press('Escape'))],
              ['Back', Effect.promise(() => page.goBack())],
            ] as const
            for (const [name, leave] of waysOut) {
              yield* opened
              yield* leave
              yield* waitStep({ page, step: `${name} closes the review`, locator: page.locator(review), state: 'detached' })
              yield* waitStep({ page, step: `${name} leaves Look in sight`, locator: look })
              assert.deepStrictEqual(yield* placeOf(page), place, `${name} leaves the thread as it was`)
              yield* Effect.promise(() =>
                page.waitForFunction(id => document.activeElement?.getAttribute('data-question-look') === id, asked.questionId, { timeout: 15_000 }),
              )
            }

            yield* opened
            yield* press('[data-review-answer="good"]')
            yield* press('[data-review-send]')
            yield* Effect.promise(() => page.locator('[data-review-sent]').first().waitFor({ state: 'visible', timeout: 20_000 }))
            yield* Effect.promise(() => page.getByRole('button', { name: 'Close', exact: true }).click())
            yield* closed
            assert.deepStrictEqual(yield* placeOf(page), place, 'Send leaves the thread as it was')

            assert.strictEqual(yield* panelSeen(page), '0', 'the Questions tab never shows, not even for a moment')
            assert.deepStrictEqual(pageErrors, [])
          }).pipe(Effect.scoped),
        // A dev server, its page and a Chromium context.
        180_000,
      )
  })
})
