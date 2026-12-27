import { assert, describe, it } from '@effect/vitest'
import type { Page, WebSocketRoute } from '@playwright/test'
import { Console, Effect, Schema } from 'effect'
import { DevSession, notreCli, SessionLayer, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * The top of a long thread while its pages land. The reserve above the first message stands up to 8 panes tall so a
 * glide can absorb the pages that land into it; at rest inside it, it cuts to half a pane so words stay in view (owner,
 * 2026-12-24: "if i scroll like a BIT too much then i get this crap again"). A thumb held at the top reads page after
 * page up to the thread's first message.
 *
 * Chromium draws overlay scrollbars on macOS (`offsetWidth === clientWidth`), so there is no thumb element to press: the
 * test writes the offset on every frame, like a drag that holds the thumb there.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const turns = 200
/** Where a reader left mid-thread has their message, in px from the pane's top. */
const middleOffset = 120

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

/**
 * How long a page may take to land. The drag starts as the first rows are drawn, while the page still loads the rest of
 * itself: on a loaded host the request was seen leaving 9 s after the scroll and answered within 40 ms.
 */
const landingWait = 40_000

/** What a reader saw while they held the thumb at the top of the track. */
interface Held {
  readonly frames: number
  /** The frames that showed no message at all. */
  readonly bare: number
  /** The most of the pane the grey rows took, as a share. */
  readonly grey: number
  readonly pages: number
  /** The frames whose first visible question was newer than one seen before: the view jumped back. */
  readonly back: ReadonlyArray<string>
  readonly reached: boolean
}

/** Holds the thumb at the top of the track, frame after frame, until the thread's first message is drawn. */
const holdAtTop = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(async (wait): Promise<Held | null> => {
      const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
      const messages = document.getElementById('messages')
      if (scroller === null || messages === null) return null
      const questionOf = (row: Element | undefined) => Number(/Question (\d+):/u.exec(row?.textContent ?? '')?.[1] ?? Number.NaN)
      const questions = () => [...messages.querySelectorAll('[data-turn="user"]')]
      const reserve = () => document.querySelector('[data-part="timeline-history-reserve"]')?.getBoundingClientRect()
      const back: Array<string> = []
      let frames = 0
      let bare = 0
      let grey = 0
      let pages = 0
      let oldest = questionOf(questions()[0])
      let seen = Number.POSITIVE_INFINITY
      for (const from = performance.now(); performance.now() - from < wait;) {
        scroller.scrollTop = -(scroller.scrollHeight - scroller.clientHeight)
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
        frames += 1
        const pane = scroller.getBoundingClientRect()
        const inPane = (row: Element) => {
          const box = row.getBoundingClientRect()
          return box.height > 0 && box.bottom > pane.top && box.top < pane.bottom
        }
        if (![...messages.querySelectorAll('[data-message-id]')].some(inPane)) bare += 1
        const space = reserve()
        if (space !== undefined) grey = Math.max(grey, (Math.min(space.bottom, pane.bottom) - Math.max(space.top, pane.top)) / pane.height)
        const first = questionOf(questions().find(inPane))
        if (first > seen) back.push(`frame ${frames}: question ${first} after ${seen}`)
        if (first < seen) seen = first
        const now = questionOf(questions()[0])
        if (now < oldest) pages += 1
        oldest = now
        if (oldest === 1 && (space === undefined || space.height === 0)) return { frames, bare, grey, pages, back, reached: true }
      }
      return { frames, bare, grey, pages, back, reached: false }
    }, landingWait),
  )

/**
 * Enters the space of the pages not loaded, waits for the page that lands there, then jumps to the very top in one step.
 * The landing put the reader below that space without a scroll. Answers whether the next page came.
 */
const jumpBackIn = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(async wait => {
      const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
      const reserve = document.querySelector<HTMLElement>('[data-part="timeline-history-reserve"]')
      if (scroller === null || reserve === null) return 'nothing to read'
      const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      const oldest = () => document.querySelector('#messages [data-turn="user"]')?.id
      const older = async (than: string | undefined) => {
        for (const from = performance.now(); performance.now() - from < wait;) {
          await frame()
          if (oldest() !== than) return true
        }
        return false
      }
      const first = oldest()
      // Half a screen of the empty space in view.
      scroller.scrollTop += reserve.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top - scroller.clientHeight / 2
      if (!(await older(first))) return 'no page in the empty space'
      // The landing is drawn and measured: the reader is below the space again.
      await frame()
      await frame()
      if (reserve.getBoundingClientRect().bottom > scroller.getBoundingClientRect().top) return 'still in the empty space'
      const second = oldest()
      scroller.scrollTop = -(scroller.scrollHeight - scroller.clientHeight)
      return (await older(second)) ? 'read' : 'no page after the jump'
    }, landingWait),
  )

/** Waits until the space of the pages not loaded is measured: its first height is a guess, the measured one is written on it. */
const reserved = (page: Page) =>
  Effect.promise(() =>
    page.waitForFunction(() => (document.querySelector<HTMLElement>('[data-part="timeline-history-reserve"]')?.style.height ?? '') !== '', undefined, {
      timeout: 5_000,
    }),
  )

/**
 * Watches that space from before the page draws it: the height it joins the page with, and how far the rows on screen
 * moved between the last frame before it was measured and the second frame after.
 */
const watchFirstSpace = (page: Page) =>
  Effect.promise(() =>
    page.addInitScript(() => {
      const space = () => document.querySelector<HTMLElement>('[data-part="timeline-history-reserve"]')
      const joined = new MutationObserver(() => {
        const reserve = space()
        if (reserve === null) return
        joined.disconnect()
        document.documentElement.dataset.firstSpace = String(reserve.getBoundingClientRect().height)
      })
      joined.observe(document, { childList: true, subtree: true })
      const rows = () => {
        const pane = document.querySelector('[id^="thread-scroll"]')?.getBoundingClientRect()
        const tops = new Map<string, number>()
        if (pane === undefined) return tops
        for (const row of document.querySelectorAll('#messages [data-message-id]')) {
          const box = row.getBoundingClientRect()
          if (box.bottom > pane.top && box.top < pane.bottom) tops.set(row.getAttribute('data-message-id') ?? '', box.top)
        }
        return tops
      }
      let before = new Map<string, number>()
      let measured = 0
      const frame = () => {
        const reserve = space()
        if (reserve !== null && reserve.style.height !== '') measured += 1
        else before = rows()
        if (measured < 2) return void requestAnimationFrame(frame)
        const after = rows()
        const moves = [...before].map(([id, top]) => Math.abs((after.get(id) ?? Number.POSITIVE_INFINITY) - top))
        document.documentElement.dataset.firstMove = moves.length === 0 ? 'no row on screen' : String(Math.round(Math.max(...moves)))
      }
      requestAnimationFrame(frame)
    }),
  )

/** What `watchFirstSpace` saw on this load of the page, once it saw it all. */
const firstSpace = (page: Page) =>
  Effect.promise(async () => {
    await page.waitForFunction(() => document.documentElement.dataset.firstMove !== undefined, undefined, { timeout: 5_000 })
    return page.evaluate(() => ({ height: Number(document.documentElement.dataset.firstSpace), moved: document.documentElement.dataset.firstMove }))
  })

/** The id of a message in the middle of the newest page: read while that page is drawn, before a scroll lets go of it. */
const middleOf = (page: Page) =>
  Effect.promise(() => page.evaluate(() => [...document.querySelectorAll('#messages [data-message-id]')].at(-30)?.getAttribute('data-message-id') ?? ''))

/** Has the next reload find the reader at a message: written as the page goes, after the page saved where it really was. */
const leaveAt = (page: Page, thread: string, message: string) =>
  Effect.promise(() =>
    page.evaluate(
      ({ threadId, messageId, offset }) => {
        const place = { top: -1_000, messageId, offset }
        globalThis.addEventListener('pagehide', () =>
          sessionStorage.setItem('notrecode.thread-reload-scroll', JSON.stringify({ threadId, place, savedAt: performance.timeOrigin + performance.now() })),
        )
      },
      { threadId: thread, messageId: message, offset: middleOffset },
    ),
  )

/** Where a message's top sits in the pane, in px from the pane's top. */
const offsetOf = (page: Page, messageId: string) =>
  Effect.promise(() =>
    page.evaluate(id => {
      const pane = document.querySelector('[id^="thread-scroll"]')?.getBoundingClientRect().top ?? Number.NaN
      return (document.querySelector(`#messages [data-message-id="${id}"]`)?.getBoundingClientRect().top ?? Number.NaN) - pane
    }, messageId),
  )

/** Holds back the thread's messages until `release`, as a slow page does: the shell is drawn first, its rows later. */
const holdsMessages = (page: Page) =>
  Effect.promise(async () => {
    const held: Array<() => void> = []
    let holding = true
    await page.routeWebSocket(
      () => true,
      ws => {
        const server = ws.connectToServer()
        if (ws.protocols().includes('vite-hmr')) return
        ws.onMessage(message => server.send(message))
        server.onMessage(message => {
          if (holding && String(message).includes('"_tag":"Snapshot"')) held.push(() => ws.send(message))
          else ws.send(message)
        })
      },
    )
    return () => {
      holding = false
      for (const send of held.splice(0)) send()
    }
  })

/** The page's sockets, cut and refused while the network is `down`: the page itself still loads, its server does not answer. */
const cutsSockets = (page: Page) =>
  Effect.promise(async () => {
    let down = false
    const open = new Set<WebSocketRoute>()
    const refused = { code: 1011, reason: 'the network is down' }
    await page.routeWebSocket(
      () => true,
      ws => {
        if (ws.protocols().includes('vite-hmr')) return void ws.connectToServer()
        if (down) return void ws.close(refused)
        open.add(ws)
        const server = ws.connectToServer()
        ws.onMessage(message => server.send(message))
        server.onMessage(message => ws.send(message))
      },
    )
    return {
      cut: Effect.promise(async () => {
        down = true
        await Promise.all([...open].map(ws => ws.close(refused)))
        open.clear()
      }),
      restore: Effect.sync(() => {
        down = false
      }),
    }
  })

/** Scrolls half a screen into the space of the pages not loaded; answers how many of its placeholder bars are in view. */
const lookAbove = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(async () => {
      const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
      const reserve = document.querySelector<HTMLElement>('[data-part="timeline-history-reserve"]')
      if (scroller === null || reserve === null) return 0
      scroller.scrollTop += reserve.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top - scroller.clientHeight / 2
      for (let frame = 0; frame < 3; frame += 1) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      const pane = scroller.getBoundingClientRect()
      return [...document.querySelectorAll('[data-part="timeline-earlier-placeholder"] span')].filter(bar => {
        const box = bar.getBoundingClientRect()
        return box.height > 0 && box.bottom > pane.top && box.top < pane.bottom
      }).length
    }),
  )

/** The first loaded question, as its number in the thread. */
const oldestQuestion = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => Number(/Question (\d+):/u.exec(document.querySelector('#messages [data-turn="user"]')?.textContent ?? '')?.[1] ?? Number.NaN)),
  )

describe('web: the top of a long thread while its pages land', () => {
  // One dev session for the file: each test imports its own thread and opens its own pages, and the one that cuts a
  // connection cuts its page's alone.
  it.layer(SessionLayer({ script: '[]' }), { excludeTestServices: true, timeout: '90 seconds' })(it => {
    it.effect(
      'a thumb held at the top of a long thread reads page after page, with words beside the grey rows all the way',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors, home } = yield* DevSession
          const imported = yield* Schema.decodeEffect(Imported)(
            yield* notreCli(home, ['ops', 'run', 'threads.import', JSON.stringify({ document: exported(Date.UTC(2026, 11, 1, 18)), asNew: true }), '--json']),
          )
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* watchFirstSpace(page)
            yield* Effect.promise(() => page.goto(`${page.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(imported.id)}`))
            yield* seeVisible(page, `#messages [data-turn="agent"]:has-text("Answer ${turns}:")`, 15_000)

            yield* reserved(page)
            // It is there with the first rows, up to 8 panes (the room a glide absorbs pages into), and measuring it moves
            // nothing at the newest message.
            const space = yield* firstSpace(page)
            assert.isAbove(space.height, 0, 'the space above is there from the first draw')
            assert.isAtMost(space.height, viewport.height * 8 + 1, 'and never more than 8 screens')
            assert.strictEqual(space.moved, '0', 'the space above is measured without moving the newest message')
            const middle = yield* middleOf(page)
            const held = yield* holdAtTop(page)
            yield* Console.log(`${viewport.name}: ${JSON.stringify(held)}`)
            assert.isTrue(held?.reached, 'the first message is reached, with no grey row above it')
            assert.isAbove(held?.pages ?? 0, 0, 'pages landed while the thumb was held')
            assert.strictEqual(held?.bare, 0, 'a message is in view on every frame')
            assert.isAtMost(held?.grey ?? 1, 0.5, 'the grey rows never take more than half the pane')
            assert.deepStrictEqual(held?.back, [], 'the view never jumps back to newer messages')

            yield* paths.shoot(page, `timeline/scroll-range-${viewport.name}.png`)
            assert.deepStrictEqual(pageErrors, [], 'no page errors')

            // A page that landed takes the reader out of the empty space with no scroll; a jump back into it still reads on.
            yield* leaveAt(page, imported.id, middle)
            yield* Effect.promise(() => page.reload())
            yield* seeVisible(page, `#messages [data-turn="agent"]:has-text("Answer ${turns}:")`, 15_000)
            yield* reserved(page)
            // Opened in the middle of the thread: the message under the reader's eye keeps its place too.
            assert.strictEqual((yield* firstSpace(page)).moved, '0', 'the space above is measured without moving the message being read')
            assert.closeTo(yield* offsetOf(page, middle), middleOffset, 1, 'the reader is back at their message')
            assert.strictEqual(yield* jumpBackIn(page), 'read')
            yield* Effect.promise(() => page.close())
          }

          // A slow phone was seen drawing the wide layout first after a reload: the pane that read the saved place left
          // before the rows arrived, and the next one opened at the newest message.
          const page = yield* open({ name: 'desktop', width: 1280, height: 800 })
          yield* Effect.promise(() => page.goto(`${page.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(imported.id)}`))
          yield* seeVisible(page, `#messages [data-turn="agent"]:has-text("Answer ${turns}:")`, 15_000)
          const middle = yield* middleOf(page)
          yield* leaveAt(page, imported.id, middle)
          const release = yield* holdsMessages(page)
          yield* Effect.promise(async () => {
            await page.reload()
            const first = await page.waitForSelector('[id^="thread-scroll"]', { state: 'attached' })
            await page.waitForFunction(() => sessionStorage.getItem('notrecode.thread-reload-scroll') === null)
            assert.strictEqual(await page.locator('#messages [data-message-id]').count(), 0, 'no row is drawn yet')
            await page.setViewportSize({ width: 390, height: 844 })
            await page.waitForFunction(pane => !pane.isConnected && document.querySelector('[id^="thread-scroll"]') !== null, first)
            release()
          })
          yield* seeVisible(page, `#messages [data-turn="agent"]:has-text("Answer ${turns}:")`, 15_000)
          yield* reserved(page)
          assert.closeTo(yield* offsetOf(page, middle), middleOffset, 1, 'the place outlives a pane replaced before its rows arrived')
        }).pipe(Effect.scoped),
      // Imports a 400-message thread through the CLI, then holds its scrollbar at the top page after page at each viewport.
      240_000,
    )

    // A cut connection leaves the space above unread: it shows bars where the reader looks, the card says the page is
    // reconnecting, and the messages come once the server is back. (A page loaded while its server is away draws the
    // offline page instead: `offline-shell.system.test.ts`.)
    it.effect(
      'the space above says it waits for a server that cannot be reached, and its messages come once the server is back',
      () =>
        Effect.gen(function* () {
          const { paths, open, home } = yield* DevSession
          const imported = yield* Schema.decodeEffect(Imported)(
            yield* notreCli(home, ['ops', 'run', 'threads.import', JSON.stringify({ document: exported(Date.UTC(2026, 11, 1, 18)), asNew: true }), '--json']),
          )
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const link = yield* cutsSockets(page)
            yield* Effect.promise(() => page.goto(`${page.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(imported.id)}`))
            yield* seeVisible(page, `#messages [data-turn="agent"]:has-text("Answer ${turns}:")`, 15_000)
            yield* reserved(page)

            yield* link.cut
            const loaded = yield* oldestQuestion(page)
            // Half a pane holds at least three groups of three bars.
            assert.isAtLeast(yield* lookAbove(page), 9, 'the space above shows messages on their way, not an empty space')
            yield* seeVisible(page, '#connection-notice[data-status="reconnecting"]', 15_000)
            assert.strictEqual(yield* oldestQuestion(page), loaded, 'nothing is read while the server is away')
            yield* paths.shoot(page, `timeline/waiting-${viewport.name}.png`)

            yield* link.restore
            yield* Effect.promise(() =>
              page.waitForFunction(
                than => Number(/Question (\d+):/u.exec(document.querySelector('#messages [data-turn="user"]')?.textContent ?? '')?.[1] ?? than) < than,
                loaded,
                { timeout: landingWait },
              ),
            )
            yield* Effect.promise(() => page.close())
          }
        }).pipe(Effect.scoped),
      // The same import as above, then a drop the transport recovers from, for each viewport.
      240_000,
    )
  })
})
