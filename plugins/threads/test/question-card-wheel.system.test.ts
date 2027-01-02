import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { openSession, platform, seeText, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'
import { Effect, FileSystem, Path, Schema } from 'effect'

/**
 * The wheel over a question card scrolls the thread (owner, ask z6m0rs69: "its sometimes hard to scroll if my cursor is on
 * a question content"). The card sits in the composer's dock, under the messages and not inside their scroller, so a
 * wheel over it reached no scrolling box (`dock-wheel.ts`). A card that really overflows keeps its own wheel. Only a
 * drawn page scrolls, so this runs in a browser.
 *
 * Screenshots under `plugins/threads/artifacts/question-wheel/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }
const asked = 'Ship the release?'
const form = '[data-part="composer-dock"] [data-question="open"]'

const script = JSON.stringify([
  {
    match: 'Ask about the release',
    toolCalls: [
      {
        name: 'questions_ask',
        params: { questions: [{ question: asked, header: 'Release', options: [{ label: 'Yes' }, { label: 'No' }], allowCustom: true }] },
      },
    ],
  },
  { match: 'Ask about the release', text: ['Noted.'] },
])

const Created = Schema.Struct({ id: Schema.String })

/** The thread's scroller: how far it stands from its foot (a `column-reverse` box reads 0 there, negative above). */
const scrolled = (page: Page) =>
  Effect.promise(() => page.evaluate(() => Math.round(document.querySelector<HTMLElement>('[data-part="thread-scroll"]')?.scrollTop ?? Number.NaN)))

/** The wheel turned over a part of the card: by default the question's own words, the owner's pointer on the card. */
const wheelOverCard = (page: Page, distance: number, part = page.locator(form).getByText(asked).first()) =>
  Effect.promise(async () => {
    const box = await part.boundingBox()
    if (box === null) throw new Error('that part of the card has no box to point at')
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.wheel(0, distance)
  })

/** Waits for the thread to stand more than 100 px above `foot`, and reads where it stands either way. */
const movedFrom = (page: Page, foot: number) =>
  Effect.andThen(
    Effect.promise(() =>
      page
        .waitForFunction(at => (document.querySelector<HTMLElement>('[data-part="thread-scroll"]')?.scrollTop ?? at) < at - 100, foot, { timeout: 3_000 })
        .catch(() => undefined),
    ),
    scrolled(page),
  )

describe('web: the wheel over a question card', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'scrolls the thread when the card has nothing to scroll, and scrolls the card when it overflows',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const { open, pageErrors, invoke, paths } = yield* openSession(script, { artifacts: path.resolve(import.meta.dirname, '..', 'artifacts') })
          yield* fs.makeDirectory(path.join(paths.artifacts, 'question-wheel'), { recursive: true })
          yield* invoke('config.set', { key: 'agent-loop.agents', value: [{ id: 'default', tools: ['questions.ask'] }] })
          yield* invoke('config.set', { key: 'web.theme', value: { mode: 'light', name: 'default' }, scope: 'installation' })
          // A thread long enough to scroll, then the turn that asks.
          const threadId = Schema.decodeUnknownSync(Created)(yield* invoke('threads.create', { title: 'A long thread that asks' })).id
          for (let index = 1; index <= 16; index += 1)
            yield* invoke('messages.send', {
              thread: threadId,
              parts: [{ _tag: 'Text', text: `Note ${index}.\n\n${'A line of the earlier conversation.\n\n'.repeat(6)}` }],
            })
          yield* invoke('messages.send', { thread: threadId, parts: [{ _tag: 'Text', text: 'Ask about the release' }] })
          yield* invoke('agent.run', { threadId, agent: 'default' })
          const show = (target: Page) =>
            Effect.promise(() => target.goto(`${target.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(threadId)}`, { timeout: 120_000 }))

          const page = yield* open(desktop)
          yield* show(page)
          yield* seeVisible(page, form, 45_000)
          yield* seeText(page, form, asked)
          yield* seeText(page, '[data-part="thread-scroll"]', 'Note 16.')
          const foot = yield* scrolled(page)
          yield* paths.shoot(page, 'question-wheel/desktop-01-before-wheel.png')
          yield* wheelOverCard(page, -600)
          const afterUp = yield* movedFrom(page, foot)
          yield* paths.shoot(page, 'question-wheel/desktop-02-after-wheel.png')
          assert.isBelow(afterUp, foot - 100, `a wheel up over the card scrolls the thread up (from ${foot}, now ${afterUp})`)

          // A short window: the card holds more than it shows, and a wheel over its choices scrolls the card, not the thread.
          yield* Effect.promise(() => page.setViewportSize({ width: 1280, height: 440 }))
          const choice = page.locator(`${form} [data-question-choice="Yes"]`).first()
          const overflows = yield* Effect.promise(() =>
            choice.evaluate(node => {
              for (let box = node.parentElement; box !== null; box = box.parentElement) {
                const overflow = getComputedStyle(box).overflowY
                if ((overflow === 'auto' || overflow === 'scroll') && box.scrollHeight > box.clientHeight + 1) {
                  box.setAttribute('data-wheel-own', '')
                  box.scrollTop = 0
                  return true
                }
                if (box.matches('[data-part="composer-dock"]')) return false
              }
              return false
            }),
          )
          assert.isTrue(overflows, 'at 440 px a box around the choices has more than it shows')
          yield* Effect.promise(() => choice.scrollIntoViewIfNeeded())
          const threadBefore = yield* scrolled(page)
          yield* wheelOverCard(page, 200, choice)
          yield* Effect.promise(() =>
            page.waitForFunction(() => (document.querySelector('[data-wheel-own]')?.scrollTop ?? 0) > 0, undefined, { timeout: 3_000 }),
          )
          assert.strictEqual(yield* scrolled(page), threadBefore, 'the thread stays where it was while the card scrolls')

          const narrow = yield* open(phone)
          yield* show(narrow)
          yield* seeVisible(narrow, form, 45_000)
          yield* seeText(narrow, form, asked)
          const phoneFoot = yield* scrolled(narrow)
          yield* paths.shoot(narrow, 'question-wheel/phone-01-before-wheel.png')
          yield* wheelOverCard(narrow, -600)
          yield* movedFrom(narrow, phoneFoot)
          yield* paths.shoot(narrow, 'question-wheel/phone-02-after-wheel.png')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // A dev server and a browser boot, then two pages open on a thread of 17 messages.
      240_000,
    )
  })
})
