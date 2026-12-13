import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import { Effect, Path, Schedule, Schema } from 'effect'
import { fill, notreCli, openSession, platform, press, seeText, type Viewport } from '@notrecode/web-testing'

/**
 * The "Since you left" line is the thread view's own (Discord's new-messages line, Zulip's "where you land"): with the
 * catch-up plugin off, a thread whose turns ran while no page showed it opens on that line, not at its end. The recap
 * row stays the catch-up plugin's.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

const Seen = Schema.Struct({ seq: Schema.Number })

const long = (title: string) => [title, ...Array.from({ length: 18 }, (_, line) => `${title}, line ${String(line + 1)}.`)].join('\n\n')

const script = JSON.stringify([{ text: [long('First answer')] }, { text: [long('Wrote the notes')] }, { text: [long('Wrote the second notes')] }])

describe('web: the "Since you left" line', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a thread opens on the line after turns ran while nobody looked, with the catch-up plugin off',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const project = path.resolve(import.meta.dirname, '..')
          const { open, openAt, pageErrors, home } = yield* openSession(script, { devArgs: ['--project', project] })
          yield* notreCli(home, ['plugins', 'disable', 'catch-up'])
          const first = yield* open(desktop)
          yield* fill(first, '#message-draft', 'First question')
          yield* press(first, '#message-draft', 'Enter')
          yield* seeText(first, '#messages', 'First answer, line 18.')
          const server = yield* Effect.promise(() => first.locator('meta[name="notrecode-server"]').getAttribute('content'))
          const token = yield* Effect.promise(() => first.locator('meta[name="notrecode-token"]').getAttribute('content'))
          const thread = new URL(first.url()).searchParams.get('thread') ?? ''
          if (server === null || token === null || thread === '') return assert.fail('the page carries its transport URL, token and thread')
          const invoke = (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
          const seen = invoke('threads.seen', { thread }).pipe(Effect.flatMap(body => Schema.decodeUnknownEffect(Schema.fromJsonString(Seen))(body)))
          yield* seen.pipe(Effect.repeat({ until: place => place.seq > 1, schedule: Schedule.spaced('100 millis') }), Effect.timeout('10 seconds'))
          yield* Effect.promise(() => first.close())

          yield* Effect.forEach(['Keep going', 'Wrap up'], text =>
            invoke('messages.send', { thread, parts: [{ _tag: 'Text', text }] }).pipe(Effect.andThen(invoke('agent.run', { threadId: thread, wait: true }))),
          )

          const back = yield* openAt(desktop, `/?panel=p1&view=thread&thread=${thread}`)
          yield* seeText(back, '[data-part="since"]', 'Since you left')
          const landed = yield* Effect.promise(() =>
            back
              .waitForFunction(() => {
                const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
                const line = document.querySelector('[data-part="since"]')
                if (scroller === null || line === null) return null
                const offset = line.getBoundingClientRect().top - scroller.getBoundingClientRect().top
                return offset >= 0 && offset < 120 ? { offset, atBottom: scroller.scrollTop > -40 } : null
              })
              .then(handle => handle.jsonValue())
              .catch(() => null),
          )
          assert.isNotNull(landed, 'the pane opened with the line at its top')
          assert.isFalse(landed?.atBottom ?? true, 'the pane did not open at its end')
          assert.strictEqual(yield* Effect.promise(() => back.locator('[data-catch-up="recap"]').count()), 0, 'the recap row is the plugin’s')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, two page opens and three scripted turns.
      90_000,
    )
  })
})
