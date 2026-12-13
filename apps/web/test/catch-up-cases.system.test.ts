import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import { Effect, FileSystem, Path, Schedule, Schema } from 'effect'
import type { Page } from '@playwright/test'
import { fill, openSession, platform, press, seeAttached, seeText, type Viewport } from '@notrecode/web-testing'

/**
 * The catch-up row and the "Since you left" line in the cases a reader meets: a thread with nothing new opens at its end
 * with no row; a reply read as it arrives draws no line and moves nothing; replies that came while the tab was hidden
 * get the line and the row when the tab is back; a reader away for 50 turns (more than the loaded tail) lands on the
 * line read back from older pages; after one more turn, a phone's row quotes the long last answer's first line without
 * overflowing.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

const Seen = Schema.Struct({ seq: Schema.Number })

const longLine = `The last answer is one very long first line ${'that keeps going '.repeat(24)}until it ends.`
const awayCount = 50

const script = JSON.stringify([
  { text: ['First answer.'] },
  { text: ['Read as it arrived.'] },
  { text: ['Arrived while hidden.'] },
  ...Array.from({ length: awayCount }, (_, turn) => ({ text: [`Away answer ${String(turn + 1)}.`] })),
  { text: [`${longLine}\n\nA second line the row never shows.`] },
])

const place = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
      const line = document.querySelector('[data-part="since"]')
      return {
        line: line === null ? null : Number(line.getAttribute('data-seq') ?? '0'),
        offset: line === null || scroller === null ? 0 : line.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
        atBottom: (scroller?.scrollTop ?? 0) > -40,
        rows: document.querySelectorAll('[data-message-id]').length,
      }
    }),
  )

/** The page as a hidden tab sees itself, then back in view (`visibilitychange`, as the browser sends it). */
const setHidden = (page: Page, hidden: boolean) =>
  Effect.promise(() =>
    page.evaluate(value => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (value ? 'hidden' : 'visible') })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden),
  )

describe('web: catch-up in real-world cases', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'nothing new, a reply read live, replies missed while hidden, 50 turns away and a phone with a long answer',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const project = path.resolve(import.meta.dirname, '..')
          const { open, openAt, pageErrors, paths } = yield* openSession(script, { devArgs: ['--project', project] })
          if (globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1') {
            const fs = yield* FileSystem.FileSystem
            yield* fs.makeDirectory(path.join(paths.artifacts, 'poc-2026-12-05', 'catch-up'), { recursive: true })
          }
          const first = yield* open(desktop)
          yield* fill(first, '#message-draft', 'First question')
          yield* press(first, '#message-draft', 'Enter')
          yield* seeText(first, '#messages', 'First answer.')
          const server = yield* Effect.promise(() => first.locator('meta[name="notrecode-server"]').getAttribute('content'))
          const token = yield* Effect.promise(() => first.locator('meta[name="notrecode-token"]').getAttribute('content'))
          const thread = new URL(first.url()).searchParams.get('thread') ?? ''
          if (server === null || token === null || thread === '') return assert.fail('the page carries its transport URL, token and thread')
          const invoke = (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
          const seen = invoke('threads.seen', { thread }).pipe(Effect.flatMap(body => Schema.decodeUnknownEffect(Schema.fromJsonString(Seen))(body)))
          const readTo = (seq: number) =>
            seen.pipe(Effect.repeat({ until: at => at.seq >= seq, schedule: Schedule.spaced('100 millis') }), Effect.timeout('10 seconds'))
          const turn = (text: string) =>
            invoke('messages.send', { thread, parts: [{ _tag: 'Text', text }] }).pipe(Effect.andThen(invoke('agent.run', { threadId: thread, wait: true })))
          yield* readTo(2)

          // Nothing new: the thread reopens at its end, with no line and no row.
          yield* Effect.promise(() => first.reload())
          yield* seeText(first, '#messages', 'First answer.')
          yield* seeAttached(first, '[data-catch-up-phase="quiet"]')
          const quiet = yield* place(first)
          assert.isNull(quiet.line, 'no line')
          assert.isTrue(quiet.atBottom, 'at the end')

          // A reply that arrives while the thread is in view: no line, no row, no scroll.
          yield* turn('Go on')
          yield* seeText(first, '#messages', 'Read as it arrived.')
          yield* readTo(4)
          const live = yield* place(first)
          assert.isNull(live.line, 'a reply read as it arrives draws no line')
          assert.isTrue(live.atBottom, 'the pane stays at its end')
          assert.strictEqual(yield* Effect.promise(() => first.locator('[data-catch-up="recap"]').count()), 0, 'no row')

          // Replies while the tab is hidden: the line and the row are there when it comes back.
          yield* setHidden(first, true)
          yield* turn('Keep going while I am away')
          yield* seeText(first, '#messages', 'Arrived while hidden.')
          yield* setHidden(first, false)
          yield* seeAttached(first, '[data-part="since"]')
          yield* seeText(first, '[data-catch-up="recap"]', '1 turn')
          yield* seeText(first, '[data-catch-up="recap"]', 'Arrived while hidden.')
          yield* Effect.promise(() => first.close())
          const before = yield* seen

          // 50 turns away: more than the loaded tail of 80 messages. The thread opens on the line read back from there.
          yield* Effect.forEach(
            Array.from({ length: awayCount }, (_, at) => `Away ${String(at + 1)}`),
            turn,
            { discard: true },
          )
          const back = yield* openAt(desktop, `/?panel=p1&view=thread&thread=${thread}`)
          const landedFar = yield* Effect.promise(() =>
            back
              .waitForSelector('[data-catch-up-phase="landed"]', { state: 'attached', timeout: 45_000 })
              .then(() => true)
              .catch(() => false),
          )
          if (!landedFar) {
            const state = yield* Effect.promise(() =>
              back.evaluate(() => ({
                phase: [...document.querySelectorAll('[data-catch-up-phase]')].map(host => host.getAttribute('data-catch-up-phase')),
                line: document.querySelector('[data-part="since"]')?.getAttribute('data-seq') ?? null,
                rows: document.querySelectorAll('[data-message-id]').length,
              })),
            )
            return assert.fail(`the far thread did not land: ${JSON.stringify(state)}`)
          }
          yield* seeText(back, '[data-catch-up="recap"]', `${String(awayCount)} turns`)
          yield* Effect.promise(() =>
            back.waitForFunction(() => {
              const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
              const line = document.querySelector('[data-part="since"]')
              if (scroller === null || line === null) return false
              const offset = line.getBoundingClientRect().top - scroller.getBoundingClientRect().top
              return offset >= 0 && offset < 120
            }),
          )
          const far = yield* place(back)
          assert.strictEqual(far.line, before.seq, 'the line marks the place, not the oldest loaded message')
          assert.isAbove(far.rows, 2 * awayCount, 'every row after the line is drawn')
          assert.isFalse(far.atBottom)
          yield* seeText(back, '[data-message-id]', 'Arrived while hidden.')
          yield* paths.shoot(back, 'poc-2026-12-05/catch-up/desktop-far-back.png')
          yield* Effect.promise(() => back.close())

          // One more turn away, then the phone: the row quotes the long first line only and never overflows the pane.
          yield* turn('One last thing')
          const onPhone = yield* openAt(phone, `/?panel=p1&view=thread&thread=${thread}`)
          yield* seeAttached(onPhone, '[data-catch-up-phase="landed"]')
          yield* seeText(onPhone, '[data-catch-up="recap"]', 'The last answer is one very long first line')
          const row = yield* Effect.promise(() =>
            onPhone.locator('[data-catch-up="bar"]').evaluate(bar => ({
              text: bar.textContent ?? '',
              overflow: bar.scrollWidth - bar.clientWidth,
              right: bar.getBoundingClientRect().right,
              height: bar.getBoundingClientRect().height,
            })),
          )
          assert.notInclude(row.text, 'A second line the row never shows')
          assert.isAtMost(row.overflow, 0, 'the row does not scroll sideways')
          assert.isAtMost(row.right, phone.width, 'the row fits the phone')
          assert.isBelow(row.height, 100, 'two lines at most')
          yield* paths.shoot(onPhone, 'poc-2026-12-05/catch-up/phone-long-answer.png')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, four page opens and 54 scripted turns.
      240_000,
    )
  })
})
