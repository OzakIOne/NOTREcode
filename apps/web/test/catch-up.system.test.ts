import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@maocode/kernel-test/child'
import { Effect, FileSystem, Path, Schedule, Schema } from 'effect'
import type { Page } from '@playwright/test'
import { fill, openSession, platform, press, seeAttached, seeText, type Viewport } from './dev-session.ts'

/**
 * The catch-up plugin (on by default): a thread with turns that ran while no page showed it opens on the "Since
 * you left" line, not at its end; a row pinned to the pane's foot says what happened (turns, tool calls, how it ended,
 * the last answer's first line); Jump to latest goes to the end and J comes back to the line.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

const Seen = Schema.Struct({ seq: Schema.Number })

const long = (title: string) => [title, ...Array.from({ length: 18 }, (_, line) => `${title}, line ${String(line + 1)}.`)].join('\n\n')

const awayTurns = (round: string) => [
  { toolCalls: [{ id: `${round}-1`, name: 'fs_read', params: { path: 'package.json', limit: 3 } }] },
  { text: [long(`Wrote the first notes (${round})`)] },
  { toolCalls: [{ id: `${round}-2`, name: 'fs_read', params: { path: 'package.json', limit: 3 } }] },
  { text: [long(`Wrote the second notes (${round})`)] },
  { text: [`${round}: all three turns are done.\n\nDetails below.`] },
]

const script = JSON.stringify([{ text: [long('First answer')] }, ...awayTurns('away'), ...awayTurns('again')])

/** Where the line sits in its pane, and whether the pane is at its newest message (the column runs bottom-up). */
const placeOf = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
      const line = document.querySelector('[data-part="since"]')
      if (scroller === null || line === null) return { found: false, offset: 0, atBottom: true }
      return { found: true, offset: line.getBoundingClientRect().top - scroller.getBoundingClientRect().top, atBottom: scroller.scrollTop > -40 }
    }),
  )

describe('web: catch-up', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'opens a thread with three unseen turns on the "Since you left" line, with the recap row, Jump to latest and J',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const project = path.resolve(import.meta.dirname, '..')
          const { open, openAt, pageErrors, paths } = yield* openSession(script, { devArgs: ['--project', project, '--core-tools'] })
          if (globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1') {
            const fs = yield* FileSystem.FileSystem
            yield* fs.makeDirectory(path.join(paths.artifacts, 'poc-2026-12-05', 'catch-up'), { recursive: true })
          }
          const first = yield* open(desktop)
          yield* fill(first, '#message-draft', 'First question')
          yield* press(first, '#message-draft', 'Enter')
          yield* seeText(first, '#messages', 'First answer, line 18.')
          const server = yield* Effect.promise(() => first.locator('meta[name="maocode-server"]').getAttribute('content'))
          const token = yield* Effect.promise(() => first.locator('meta[name="maocode-token"]').getAttribute('content'))
          const thread = new URL(first.url()).searchParams.get('thread') ?? ''
          if (server === null || token === null || thread === '') return assert.fail('the page carries its transport URL, token and thread')
          const invoke = (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
          const seen = invoke('threads.seen', { thread }).pipe(Effect.flatMap(body => Schema.decodeUnknownEffect(Schema.fromJsonString(Seen))(body)))
          const readToEnd = seen.pipe(Effect.repeat({ until: place => place.seq > 1, schedule: Schedule.spaced('100 millis') }), Effect.timeout('10 seconds'))
          yield* readToEnd
          yield* Effect.promise(() => first.close())

          const away = Effect.forEach(['Keep going', 'And the second notes', 'Wrap up'], text =>
            invoke('messages.send', { thread, parts: [{ _tag: 'Text', text }] }).pipe(Effect.andThen(invoke('agent.run', { threadId: thread, wait: true }))),
          )
          yield* away

          const back = yield* openAt(desktop, `/?panel=p1&view=thread&thread=${thread}`)
          yield* seeAttached(back, '[data-catch-up-phase="landed"]')
          yield* seeText(back, '[data-catch-up="recap"]', '3 turns · 2 tool calls')
          yield* seeText(back, '[data-catch-up="recap"]', 'away: all three turns are done.')
          const landed = yield* placeOf(back)
          assert.isTrue(landed.found, 'the line is drawn')
          assert.isFalse(landed.atBottom, 'the pane did not open at its end')
          assert.isTrue(landed.offset >= 0 && landed.offset < 120, `the line sits at the top of the pane (${String(landed.offset)} px)`)
          yield* paths.shoot(back, 'poc-2026-12-05/catch-up/desktop-landed.png')

          yield* Effect.promise(() => back.locator('[data-catch-up="latest"]').click())
          yield* Effect.promise(() => back.waitForFunction(() => (document.querySelector<HTMLElement>('[id^="thread-scroll"]')?.scrollTop ?? -1) > -40))
          yield* seeAttached(back, '[data-catch-up="new"]')
          yield* paths.shoot(back, 'poc-2026-12-05/catch-up/desktop-latest.png')
          yield* Effect.promise(() => back.locator('body').click({ position: { x: 5, y: 400 } }))
          yield* Effect.promise(() => back.keyboard.press('j'))
          yield* Effect.promise(() =>
            back.waitForFunction(() => {
              const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
              const line = document.querySelector('[data-part="since"]')
              if (scroller === null || line === null) return false
              const offset = line.getBoundingClientRect().top - scroller.getBoundingClientRect().top
              return offset >= 0 && offset < 120
            }),
          )
          yield* Effect.promise(() => back.close())

          // Three more turns while away, then the phone opens on the newer line.
          yield* away
          const onPhone = yield* openAt(phone, `/?panel=p1&view=thread&thread=${thread}`)
          yield* seeAttached(onPhone, '[data-catch-up-phase="landed"]')
          yield* seeText(onPhone, '[data-catch-up="recap"]', '3 turns')
          const phoneLanded = yield* placeOf(onPhone)
          assert.isFalse(phoneLanded.atBottom, 'the phone opens on the line too')
          yield* paths.shoot(onPhone, 'poc-2026-12-05/catch-up/phone-landed.png')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, three page opens and seven scripted turns.
      120_000,
    )
  })
})
