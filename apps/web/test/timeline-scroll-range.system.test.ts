import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { notreCli, openSession, platform, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * A long thread's scroll range while pages land (owner round 95). Dragging the thumb fast up a thread used to fight back:
 * each page that landed grew the scroll range by a page's own height (+7,967 px against an opening range of 8,121 px on a
 * 400-message thread), so the thumb's position for the message under the drag moved 248 px back and the thumb's length
 * fell from 37.5 px to 18.9 px in one page. The timeline now reserves the estimated height of the pages it has not loaded
 * yet: its range is the thread's from the first paint, each page replaces its share of the reservation, and the thumb
 * stays where the drag put it. A thread that fits in its first page draws no reservation at all.
 *
 * The thumb is driven where the browser puts it while a drag holds it: at a fraction of the track, re-derived from the
 * range on every frame. Chromium draws overlay scrollbars on macOS (`offsetWidth === clientWidth`), so there is no thumb
 * element to press; the gesture is the same pointer-to-range mapping the scrollbar uses.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const turns = 200
/** Where the drag holds the thumb: nine tenths of the way from the newest message to the thread's first. */
const hold = 0.9
/** How far the thumb may move back while pages land (the measured jump was 248 px; the reservation leaves ~6). */
const backwardTolerance = 8
/**
 * How far the range may move while pages land, as a share of the range the thread opened with. The reservation is pinned,
 * so a page takes exactly the space its share gives up (measured: 0 px); only the last page moves it, by the estimate's
 * own error over the whole thread (measured: 0.5% on the desktop, 4.4% on the phone).
 */
const rangeTolerance = 0.08
/** How far the thumb's length may change while pages land, in px (it fell 18.6 px in the first page before). */
const lengthTolerance = 2
/** How far the range the thread opens with may sit from its true range, as a share: the reservation is an estimate. */
const openingTolerance = 0.06

const human = { id: 'local', kind: 'human', installation: null } as const
const agent = { id: 'agent', kind: 'agent', installation: null } as const

/** A `threads.export` document: turn `n` is a person's question and an answer, a minute apart. */
const exported = (now: number) => {
  const start = now - turns * 2 * 60_000
  const message = (turn: number, author: typeof human | typeof agent, text: string) => ({
    id: `${author.id}${turn}`,
    thread: 'long',
    seq: turn * 2 + (author === human ? 1 : 2),
    parts: [{ _tag: 'Text', text }],
    author,
    onBehalfOf: null,
    correlationId: `${author.id}${turn}`,
    at: start + turn * 2 * 60_000 + (author === human ? 0 : 60_000),
  })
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
    messages: Array.from({ length: turns }, (_, turn) => [
      message(turn, human, `Question ${turn + 1}: what changed in step ${turn + 1}?`),
      message(turn, agent, `Answer ${turn + 1}: step ${turn + 1} renamed a helper and the tests still pass.`),
    ]).flat(),
  }
}

const Imported = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))

/** One reading of the scroll box: what the browser needs to draw the thumb, and the rows drawn so far. */
interface Reading {
  readonly scrollHeight: number
  readonly clientHeight: number
  readonly scrollTop: number
  readonly users: number
  readonly reservation: number
}

/**
 * Holds the thumb `hold` tenths of the way up the track, in the browser's own pointer-to-range mapping, until every page
 * above the drawn rows has landed. Each landing reads the box settled (a landing resizes the box a frame later), so the
 * numbers are what a reader sees rather than a half-applied frame.
 */
const dragThumbUp = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(async hold => {
      const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
      const messages = document.getElementById('messages')
      if (scroller === null || messages === null) return null
      const read = () => ({
        scrollHeight: scroller.scrollHeight,
        clientHeight: scroller.clientHeight,
        scrollTop: scroller.scrollTop,
        users: messages.querySelectorAll('[data-turn="user"]').length,
        reservation: Math.round(document.querySelector('[data-part="timeline-history-reserve"]')?.getBoundingClientRect().height ?? 0),
      })
      const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      const settled = async () => {
        let last = -1
        for (let attempt = 0; attempt < 60; attempt += 1) {
          await frame()
          if (scroller.scrollHeight === last) return
          last = scroller.scrollHeight
        }
      }
      const held = read()
      const landings: Array<{ before: typeof held; after: typeof held; held: number }> = []
      let previous = held
      for (let step = 0; step < 30; step += 1) {
        scroller.scrollTop = -(hold * (scroller.scrollHeight - scroller.clientHeight))
        await settled()
        const now = read()
        if (now.users !== previous.users) landings.push({ before: previous, after: now, held: -previous.scrollTop })
        previous = now
        if (document.getElementById('timeline-earlier') === null) break
      }
      return { opened: held, landings, final: previous }
    }, hold),
  )

/** Where the scrollbar draws the thumb, in px from the track's top (0 = the thread's first message). */
const thumbTop = (reading: Reading, distance: number) => {
  const range = reading.scrollHeight - reading.clientHeight
  const length = thumbLength(reading)
  return range <= 0 ? 0 : (1 - distance / range) * (reading.clientHeight - length)
}

/** How long the scrollbar draws the thumb on the track, in px: the range is what a reader sees as the thumb shrinking. */
const thumbLength = (reading: Reading) => (reading.clientHeight * reading.clientHeight) / reading.scrollHeight

describe('web: a long thread keeps its scroll range while its pages land', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a thumb dragged fast up a long thread stays put while the pages above land',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors, home } = yield* openSession('[]')
          const imported = yield* Schema.decodeEffect(Imported)(
            yield* notreCli(home, ['ops', 'run', 'threads.import', JSON.stringify({ document: exported(Date.UTC(2026, 11, 1, 18)), asNew: true }), '--json']),
          )
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* Effect.promise(() => page.goto(`${page.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(imported.id)}`))
            yield* seeVisible(page, `#messages [data-turn="agent"]:has-text("Answer ${turns}:")`, 15_000)

            const report = yield* dragThumbUp(page)
            assert.notStrictEqual(report, null, 'the timeline drew its scroll box')
            if (report === null) return
            const { opened, landings, final } = report

            assert.isAbove(landings.length, 0, 'pages landed while the thumb was held')

            // The whole complaint: a page landing pushes the thumb back under the drag. Measured 248 px on the first page.
            for (const [index, landing] of landings.entries()) {
              const backward = thumbTop(landing.after, landing.held) - thumbTop(landing.before, landing.held)
              assert.isBelow(backward, backwardTolerance, `page ${String(index + 1)} pushed the thumb back ${backward.toFixed(1)} px`)
              const lengthChange = Math.abs(thumbLength(landing.after) - thumbLength(landing.before))
              assert.isBelow(lengthChange, lengthTolerance, `page ${String(index + 1)} changed the thumb's length by ${lengthChange.toFixed(1)} px`)
              const growth = landing.after.scrollHeight - landing.before.scrollHeight
              assert.isBelow(Math.abs(growth), opened.scrollHeight * rangeTolerance, `page ${String(index + 1)} moved the range by ${String(growth)} px`)
            }

            // The range the thread opened with is the thread's own, not its last page's: the reservation knew the rest.
            const misjudged = Math.abs(final.scrollHeight - opened.scrollHeight) / final.scrollHeight
            assert.isBelow(misjudged, openingTolerance, `the thread opened with a range ${(misjudged * 100).toFixed(1)}% away from its own`)
            assert.isAbove(opened.reservation, 0, 'the thread reserved the height of the pages it has not loaded')

            yield* paths.shoot(page, `timeline/scroll-range-${viewport.name}.png`)
            assert.deepStrictEqual(pageErrors, [], 'no page errors')
            yield* Effect.promise(() => page.close())
          }
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then imports a 400-message thread through the CLI for each
      // viewport, which drags its scrollbar to the top page by page.
      240_000,
    )
  })
})
