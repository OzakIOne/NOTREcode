import { assert, describe, it } from '@effect/vitest'
import { prefetchScreens } from '@notrecode/web-plugin/reach-edge'
import { Effect, Schema } from 'effect'
import { notreCli, openSession, platform, seeAttached, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * Paged lists read their next page well before the reader reaches its end (owner round 21, item 2): one rule,
 * `prefetchScreens`, for every list that pages on scroll. A long thread opens on its last page; with the row that reads
 * the earlier page still a screen and a half above the reader, the earlier page is already on its way.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

const turns = 120
const human = { id: 'local', kind: 'human', installation: null } as const
const agent = { id: 'agent', kind: 'agent', installation: null } as const

/** A `threads.export` document of `turns` questions and answers, a minute apart. */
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
    messages: Array.from({ length: turns }, (_, turn) => [message(turn, human, `Question ${turn + 1}?`), message(turn, agent, `Answer ${turn + 1}.`)]).flat(),
  }
}

const Imported = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))

describe('web: paged lists read ahead', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the earlier page of a long thread is read while its row is still a screen and a half above the reader',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors, home } = yield* openSession('[]')
          const imported = yield* Schema.decodeEffect(Imported)(
            yield* notreCli(home, ['ops', 'run', 'threads.import', JSON.stringify({ document: exported(Date.UTC(2026, 11, 1, 18)), asNew: true }), '--json']),
          )
          const page = yield* open(desktop)
          yield* Effect.promise(() => page.goto(`${page.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(imported.id)}`))
          yield* seeVisible(page, `#messages [data-turn="agent"]:has-text("Answer ${turns}.")`, 15_000)
          yield* seeAttached(page, '#timeline-earlier')
          const first = yield* Effect.promise(() => page.locator('#messages [data-turn="user"]').count())

          // Scroll until the "earlier" row sits a screen and a half above the scroll box's top: inside the read-ahead,
          // nowhere near on screen.
          const screens = 1.5
          assert.isBelow(screens, prefetchScreens)
          const gap = yield* Effect.promise(() =>
            page.evaluate(screens => {
              const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
              const earlier = document.getElementById('timeline-earlier')
              if (scroller === null || earlier === null) return Number.NaN
              const above = () => scroller.getBoundingClientRect().top - earlier.getBoundingClientRect().bottom
              scroller.scrollTop -= above() - screens * scroller.clientHeight
              return above() / scroller.clientHeight
            }, screens),
          )
          assert.approximately(gap, screens, 0.05, 'the row is a screen and a half above the reader')
          yield* Effect.promise(() =>
            page.waitForFunction(count => document.querySelectorAll('#messages [data-turn="user"]').length > count, first, { timeout: 5_000 }),
          )
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: one dev process and a 240-message import.
      90_000,
    )
  })
})
