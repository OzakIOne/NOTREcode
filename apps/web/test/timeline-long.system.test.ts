import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { notreCli, openSession, platform, runPageCommand, seeAttached, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * A long thread in the browser (owner rounds 10 and 52): 400 messages imported in one call, so the page opens on its last
 * page. There is no "Show earlier messages" button: an unseen mark two screens above the oldest row reads the page before
 * while the reader still scrolls, and the first message on screen keeps its offset as the page lands above it. A jump to
 * the thread's third message (page.timeline.message.reveal) reads every page down to it and shows it; a
 * person's 40-line message folds behind "Show all 40 lines"; every message carries its time from the
 * timestamps plugin, and the turn rail's card names the turn's time.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const turns = 200
/** When the last answer was posted: fixed, so the stamps read the same on every run. */
const postedUntil = Date.UTC(2026, 11, 1, 18, 0)
const longLines = 40
const human = { id: 'local', kind: 'human', installation: null } as const
const agent = { id: 'agent', kind: 'agent', installation: null } as const

/** A `threads.export` document: turn `n` is a person's question and an answer, one minute apart; one answer reads a file. */
const exported = (now: number) => {
  const start = now - turns * 2 * 60_000
  const messages = Array.from({ length: turns }, (_, turn) => {
    const at = start + turn * 2 * 60_000
    const question =
      turn === turns - 2
        ? Array.from({ length: longLines }, (_, line) => `- point ${line + 1} of the long brief`).join('\n')
        : `Question ${turn + 1}: what changed in step ${turn + 1}?`
    const answer =
      turn === turns - 1
        ? [
            { _tag: 'ToolCall', callId: `call-${turn}`, tool: 'fs.read', input: { path: 'notes.txt' } },
            { _tag: 'ToolResult', callId: `call-${turn}`, output: 'hello', isError: false },
            { _tag: 'Text', text: `Answer ${turn + 1}: read the notes.` },
          ]
        : [{ _tag: 'Text', text: `Answer ${turn + 1}: step ${turn + 1} renamed a helper.` }]
    return [
      {
        id: `q${turn}`,
        thread: 'long',
        seq: turn * 2 + 1,
        parts: [{ _tag: 'Text', text: question }],
        author: human,
        onBehalfOf: null,
        correlationId: `q${turn}`,
        at,
      },
      { id: `a${turn}`, thread: 'long', seq: turn * 2 + 2, parts: answer, author: agent, onBehalfOf: null, correlationId: `a${turn}`, at: at + 60_000 },
    ]
  }).flat()
  return {
    format: 'notrecode.threads.export',
    version: 1,
    exportedAt: now,
    thread: {
      id: 'long',
      title: 'A long thread',
      project: null,
      createdBy: human,
      createdAt: start,
      updatedAt: now,
      archivedAt: null,
      forkedFrom: null,
      importedFrom: null,
    },
    messages,
  }
}

const Imported = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))
const Listed = Schema.fromJsonString(Schema.Struct({ messages: Schema.Array(Schema.Struct({ id: Schema.String })) }))

/**
 * Scrolls so the oldest drawn row sits `screens` screens above the scroll box's top, inside the read-ahead and nowhere
 * near on screen, and reports the first message on screen and its offset, read in the same task.
 */
const scrollNearTop = (page: Page, screens: number) =>
  Effect.promise(() =>
    page.evaluate(screens => {
      const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
      const earlier = document.getElementById('timeline-earlier')
      if (scroller === null || earlier === null) return { id: '', top: 0 }
      const box = scroller.getBoundingClientRect()
      scroller.scrollTop -= box.top - earlier.getBoundingClientRect().bottom - screens * scroller.clientHeight
      const first = [...document.querySelectorAll<HTMLElement>('#messages [data-turn][id]')].find(row => row.getBoundingClientRect().bottom > box.top + 1)
      return { id: first?.id ?? '', top: first?.getBoundingClientRect().top ?? 0 }
    }, screens),
  )

/** At least one element matches: the stamps are on every row, so the first is enough. */
const seeAny = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().waitFor({ state: 'attached', timeout: 15_000 }))

const userRows = (page: Page) => Effect.promise(() => page.locator('#messages [data-turn="user"]').count())

/**
 * Scrolls the transcript to its top and reports where the oldest loaded message sits on screen, read in the same task, so
 * before the observer can draw the page above it.
 */
const scrollToTop = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
      const oldest = document.querySelector<HTMLElement>('#messages [data-turn="user"]')
      if (scroller === null || oldest === null) return { id: '', top: 0 }
      // The transcript scrolls from its end (column-reverse): its top is the most negative scrollTop.
      scroller.scrollTop = -(scroller.scrollHeight - scroller.clientHeight)
      return { id: oldest.id, top: oldest.getBoundingClientRect().top }
    }),
  )

const topOf = (page: Page, id: string) =>
  Effect.promise(() => page.evaluate(target => document.getElementById(target)?.getBoundingClientRect().top ?? Number.NaN, id))

/** Waits until more of the person's messages are drawn than `before`. */
const morePast = (page: Page, before: number) =>
  Effect.promise(() => page.waitForFunction(count => document.querySelectorAll('#messages [data-turn="user"]').length > count, before, { timeout: 15_000 }))

describe('web: a long thread', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'reads earlier pages ahead of the top with no button and no jump, jumps to an old message, folds a long message, and stamps every message',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors, home } = yield* openSession('[]')
          const imported = yield* Schema.decodeEffect(Imported)(
            yield* notreCli(home, ['ops', 'run', 'threads.import', JSON.stringify({ document: exported(postedUntil), asNew: true }), '--json']),
          )
          const listed = yield* Schema.decodeEffect(Listed)(
            yield* notreCli(home, ['ops', 'run', 'messages.list', JSON.stringify({ thread: imported.id, order: 'asc', limit: 3 }), '--json']),
          )
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `timeline/${name}-${viewport.name}.png`)
            yield* Effect.promise(() => page.goto(`${page.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(imported.id)}`))
            yield* seeVisible(page, `#messages [data-turn="agent"]:has-text("Answer ${turns}:")`, 15_000)

            // The open draws the last page only; what reads the rest is an unseen mark, not a button (owner round 52).
            yield* seeAttached(page, '#timeline-earlier')
            const first = yield* userRows(page)
            assert.isBelow(first, turns, 'the first page holds fewer than every message')
            assert.strictEqual(yield* Effect.promise(() => page.getByText('Show earlier messages').count()), 0, 'no button to press')
            const mark = yield* Effect.promise(() => page.locator('#timeline-earlier').boundingBox())
            assert.isAtMost(mark?.height ?? 0, 1, 'the read-ahead mark takes no room')

            // Every message carries its time; the plugin draws it, not the timeline. A tool row is one line with no clock
            // of its own (owner round 52): its message has the time.
            yield* seeAny(page, '#messages [data-turn="user"] [data-part="timestamp"]')
            yield* seeAny(page, '#messages [data-turn="agent"] [data-part="timestamp"]')
            assert.strictEqual(yield* Effect.promise(() => page.locator('#messages [data-part="tool"] [data-part="timestamp"]').count()), 0)
            const datetime = yield* Effect.promise(() => page.locator('#messages [data-turn="user"] [data-part="timestamp"]').last().getAttribute('datetime'))
            assert.match(datetime ?? '', /^\d{4}-\d{2}-\d{2}T/u, 'the stamp carries a machine-readable time')

            // The 40-line brief folds behind "Show all 40 lines", and opens to "Show less".
            const lines = page.locator('[data-part="message-lines"]')
            yield* Effect.promise(() => lines.evaluate(element => element.scrollIntoView({ block: 'center' })))
            assert.strictEqual(yield* Effect.promise(() => lines.textContent()), `Show all ${longLines} lines`)
            yield* seeAttached(page, '[data-part="message-folded"]')
            if (viewport.touch !== true) yield* Effect.promise(() => page.locator('[data-turn="user"]', { has: lines }).hover())
            yield* shoot('long-message-folded')
            yield* Effect.promise(() => lines.focus())
            yield* Effect.promise(() => page.keyboard.press('Enter'))
            yield* Effect.promise(() => page.locator('[data-part="message-lines"][aria-expanded="true"]').waitFor({ state: 'attached', timeout: 5_000 }))
            assert.strictEqual(yield* Effect.promise(() => lines.textContent()), 'Show less')
            assert.strictEqual(yield* Effect.promise(() => page.locator('[data-part="message-folded"]').count()), 0)
            yield* Effect.promise(() => lines.evaluate(element => element.scrollIntoView({ block: 'center' })))
            yield* shoot('long-message-open')

            // The turn rail's card names the turn's time.
            if (viewport.touch !== true) {
              const mark = page.locator('[data-turn-mark]').last()
              yield* Effect.promise(() => mark.hover())
              yield* seeAttached(page, '[data-turn-mark]:last-child [data-part="turn-card"] [data-part="timestamp"]')
              yield* shoot('rail-card')
            }

            // A screen and a half below the oldest row, inside the read-ahead: the page before arrives with no press, and the
            // first message on screen keeps its offset while the page lands above it (scroll anchoring, no jump).
            if (viewport.touch !== true) yield* Effect.promise(() => page.mouse.move(640, 400))
            const before = yield* userRows(page)
            const pinned = yield* scrollNearTop(page, 1.5)
            assert.notStrictEqual(pinned.id, '', 'a message is on screen')
            yield* morePast(page, before)
            const drift = (yield* topOf(page, pinned.id)) - pinned.top
            assert.isBelow(Math.abs(drift), 1, `the first message on screen moved by ${drift}px as the page landed`)

            // At the very top too, the oldest message drawn stays where it was.
            const atTop = yield* userRows(page)
            const anchor = yield* scrollToTop(page)
            yield* morePast(page, atTop)
            const moved = (yield* topOf(page, anchor.id)) - anchor.top
            assert.isBelow(Math.abs(moved), 1, `the message under the eye moved by ${moved}px`)
            yield* shoot('earlier-loaded')

            // Up to the thread's first message, page by page; the mark leaves once nothing is left to read.
            for (let round = 0; round < 20 && (yield* userRows(page)) < turns; round += 1) {
              const count = yield* userRows(page)
              yield* scrollToTop(page)
              yield* morePast(page, count)
            }
            assert.strictEqual(yield* userRows(page), turns, 'every message of the thread is drawn')
            yield* Effect.promise(() => page.locator('#timeline-earlier').waitFor({ state: 'detached', timeout: 5_000 }))

            yield* Effect.promise(() => page.close())

            // Jump to message on a fresh page: the third message is pages above the last one, read and shown.
            const fresh = yield* open(viewport)
            yield* Effect.promise(() => fresh.goto(`${fresh.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(imported.id)}`))
            yield* seeVisible(fresh, `#messages [data-turn="agent"]:has-text("Answer ${turns}:")`, 15_000)
            const third = listed.messages[2]?.id ?? ''
            yield* runPageCommand({ page: fresh, command: 'page.timeline.message.reveal', input: { messageId: third } })
            yield* seeVisible(fresh, `#messages [data-message-id="${third}"]`, 30_000)
            yield* paths.shoot(fresh, `timeline/jumped-${viewport.name}.png`)
            yield* Effect.promise(() => fresh.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, imports a 400-message thread through the CLI, then two
      // viewports that each read it page by page and jump back to its start.
      240_000,
    )
  })
})
