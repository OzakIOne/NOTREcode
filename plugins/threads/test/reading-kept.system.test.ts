import { assert, describe, it, vi } from '@effect/vitest'
import type { Page, WebSocketRoute } from '@playwright/test'
import { Config, Console, Deferred, Effect, Fiber, Schedule, Schema } from 'effect'
import { fill, onCalls, openSession, platform, press, seeAttached, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * Text on screen is never replaced by the grey rows that stand for messages not read yet, whatever happens to the
 * connection, and older messages arrive, or a line says why not and offers a retry (owner, 2026-12-24: "sometimes im
 * reading older messages and then i randomly get this", "still waiting to finally be able to see older messages").
 *
 * The page's own socket goes through a proxy: the test cuts it, holds back pages, has the server refuse them, or has it
 * answer as it does after a restart.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844 }
const narrow: Viewport = { name: 'narrow-phone', width: 360, height: 740 }
/** `READING_MESSAGES=60000` is the size of the thread the owner reads; the suite proves the same on a thread that imports fast. */
const messages = Effect.runSync(Config.withDefault(Config.Int('READING_MESSAGES'), 3000))
/** More than the newest page (80), so the page read after a reconnect no longer reaches the rows on screen. */
const missed = 120

const human = { id: 'local', kind: 'human', installation: null } as const
/** The person the test page is signed in as (`devParticipant` in apps/web): only their messages are "your" messages. */
const reader = { ...human, id: 'web-dev' } as const
const agent = { id: 'agent', kind: 'agent', installation: null } as const

/** What the thread holds at each place: who wrote it, and its parts. */
type Layout = (index: number) => {
  readonly author: { readonly id: string; readonly kind: string; readonly installation: null }
  readonly parts: ReadonlyArray<{ readonly _tag: 'Text'; readonly text: string }>
}

const said = (index: number, lines: number) => ({ _tag: 'Text' as const, text: `Row ${index + 1}.${'\n\nmore'.repeat(lines)}` })

/** Rows of about the same height, each a part of the pane; the reader wrote every other one up to `lastOwn`, or another person did. */
const evenRows =
  (lastOwn: number): Layout =>
  index => ({
    author: index % 2 === 1 || (lastOwn > 0 && index >= lastOwn) ? agent : lastOwn > 0 ? reader : human,
    parts: [said(index, 4 + (index % 5))],
  })

/**
 * Even rows, with a NOTREui card at the foot of the answer above the reader's own newest one, `own`: they wrote past it. The
 * thread's newest answer holds another, so the page has loaded what draws a card, as in any thread that uses them; the same
 * program there would be the same card, still open.
 */
const cardAbove =
  (own: number): Layout =>
  index => {
    const row = evenRows(own)(index)
    if (index + 2 !== own && index + 1 !== messages) return row
    return {
      ...row,
      parts: [
        {
          _tag: 'Text',
          text: `Row ${index + 1}.\n\n<!--notreui\nroot = Card("${index + 2 === own ? 'Region' : 'Newest'}", [pick])\npick = Actions([Button("Europe"), Button("America")])\n-->`,
        },
      ],
    }
  }

/** Rows from one line to several screens, as answers are; the reader's own one, `own`, is taller than any pane. */
const unevenRows =
  (own: number): Layout =>
  index => ({ author: index + 1 === own ? reader : agent, parts: [said(index, index + 1 === own ? 70 : ([1, 60, 3, 110, 8, 2, 30][index % 7] ?? 1))] })

const exported = (now: number, layout: Layout) => ({
  format: 'notrecode.threads.export',
  version: 1,
  exportedAt: now,
  thread: {
    id: 'reading',
    title: 'A long night',
    project: null,
    createdBy: human,
    createdAt: now - messages * 60_000,
    updatedAt: now,
    archivedAt: null,
    forkedFrom: null,
    importedFrom: null,
  },
  messages: Array.from({ length: messages }, (_, index) => ({
    id: `b${index + 1}`,
    thread: 'reading',
    seq: index + 1,
    ...layout(index),
    onBehalfOf: null,
    correlationId: `b${index + 1}`,
    at: now - (messages - index) * 60_000,
  })),
})

const WithId = Schema.Struct({ id: Schema.String })

/** What the proxy does to the page's socket. */
interface Link {
  down: boolean
  /** The next `agent.events` watch resumes past the end of the log, as every watch does after the server restarted. */
  restarted: boolean
  /** Pages of messages: passed on, never answered, asked of a thread that is not there, or only the next one never answered. */
  pages: 'pass' | 'hold' | 'refuse' | 'lose one'
  /** The watch that carries the thread's newest messages is asked in a way the server cannot read, so it fails: a thread that is not there has its own screen. */
  watchRefused: boolean
  /** The newest page is asked for without a cursor: a test that loses it names it. */
  tail: boolean
  /** What an ask must hold to be meant, `''` for every one: a page read ahead of the scroll must not be lost in place of a jump's. */
  only: string
  /** The page asks that got no answer. */
  lost: number
  /** The watches changed that way: none means the restart was never played. */
  hits: number
  /**
   * Set, the answers to the pages beside a jump wait here by the way they read, for a test that says when each lands. The
   * page asks again after 8 s without an answer, so every answer of a way waits until that way was `sent`: the last one is kept.
   */
  beside: { readonly held: Map<'asc' | 'desc', string | Buffer>; readonly sent: Set<'asc' | 'desc'> } | undefined
  besideAsked: Map<string, 'asc' | 'desc'>
  /** The snapshots the server sent, those that hold no message included: one opens every message stream it starts again. */
  snapshots: number
  client: WebSocketRoute | undefined
  onSnapshot: () => void
}

const proxied = (page: Page, link: Link) =>
  Effect.promise(() =>
    page.routeWebSocket(
      () => true,
      ws => {
        if (ws.protocols().includes('vite-hmr')) {
          ws.connectToServer()
          return
        }
        if (link.down) {
          void ws.close({ code: 1011, reason: 'the network is down' })
          return
        }
        link.client = ws
        const server = ws.connectToServer()
        onCalls(ws, message => {
          const text = message.toString()
          if (link.restarted && text.includes('"agent.events"') && text.includes('"threadId"')) {
            server.send(text.replace(/"after":\d+,?/u, '').replace('"threadId"', '"after":999999999,"threadId"'))
            link.hits += 1
            return
          }
          if (link.watchRefused && text.includes('"messages.watch"')) {
            server.send(text.replace(/"thread":"[^"]+"/u, '"thread":0'))
            return
          }
          if (link.pages !== 'pass' && text.includes('"messages.list"') && text.includes(link.only) && (link.tail || text.includes('"cursor"'))) {
            if (link.pages === 'refuse') server.send(text.replace(/"thread":"[^"]+"/u, '"thread":"gone"'))
            if (link.pages !== 'refuse') link.lost += 1
            if (link.pages === 'lose one') link.pages = 'pass'
            return
          }
          // A page of the window the jump leaves is not beside the message jumped to.
          const cursor = Number(/"cursor":"?(\d+)/u.exec(text)?.[1])
          if (link.beside !== undefined && text.includes('"messages.list"') && cursor < messages / 2)
            link.besideAsked.set(/"id":"?(\w+)"?/u.exec(text)?.[1] ?? '', text.includes('"asc"') ? 'asc' : 'desc')
          server.send(message)
        })
        server.onMessage(message => {
          const way = link.besideAsked.get(/"id":"?(\w+)"?/u.exec(message.toString())?.[1] ?? 'none')
          if (link.beside !== undefined && way !== undefined && !link.beside.sent.has(way)) {
            link.beside.held.set(way, message)
            return
          }
          ws.send(message)
          if (message.toString().includes('"_tag":"Snapshot"')) link.snapshots += 1
          if (/"_tag":"Snapshot".*"messages":\[\{/u.test(message.toString())) link.onSnapshot()
        })
      },
    ),
  )

/** The messages in the pane, and whether grey rows show in it. */
const seen = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
      if (scroller === null) throw new Error('the timeline drew no scroll box')
      const pane = scroller.getBoundingClientRect()
      const within = (element: Element) => {
        const box = element.getBoundingClientRect()
        return box.height > 0 && box.bottom > pane.top + 1 && box.top < pane.bottom - 1
      }
      return {
        rows: [...scroller.querySelectorAll('[data-message-id]')].filter(within).map(row => /Row \d+/u.exec(row.textContent ?? '')?.[0] ?? ''),
        grey: [...scroller.querySelectorAll('[data-part$="-reserve"]')].some(within),
        top: Math.round(scroller.scrollTop),
      }
    }),
  )

const frames = (page: Page, count: number) =>
  Effect.promise(() =>
    page.evaluate(async count => {
      for (let index = 0; index < count; index += 1) await new Promise(resolve => requestAnimationFrame(resolve))
    }, count),
  )

const scrollTo = (page: Page, top: number) =>
  Effect.promise(() =>
    page.evaluate(top => {
      const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
      if (scroller !== null) scroller.scrollTop = top
    }, top),
  )

/** An empty page of its own, which draws while `page` is held. */
const aside = (page: Page) =>
  Effect.gen(function* () {
    const browser = page.context().browser()
    assert.isNotNull(browser)
    return yield* Effect.acquireRelease(
      Effect.promise(() => browser.newPage()),
      each => Effect.promise(() => each.close()),
    )
  })

/** The thread open on its newest message, its socket proxied. */
const openedOn = Effect.fn('thread opened')(function* (viewport: Viewport, layout = evenRows(0), stay = false, anchoring = true) {
  const session = yield* openSession(stay ? '[{"text":["Restart answer"]}]' : '[]', {
    artifacts: new URL('../artifacts', import.meta.url).pathname,
  })
  if (stay) yield* session.invoke('config.set', { key: 'web.afterSend', value: 'stay' })
  const { id } = Schema.decodeUnknownSync(WithId)(
    yield* session.invoke('threads.import', { document: exported(Date.UTC(2026, 11, 24, 6), layout), asNew: true }),
  )
  const page = yield* session.openAt(viewport, `/?panel=p1&view=thread&thread=${encodeURIComponent(id)}`)
  const link: Link = {
    down: false,
    restarted: false,
    pages: 'pass',
    watchRefused: false,
    tail: false,
    only: '',
    lost: 0,
    hits: 0,
    snapshots: 0,
    beside: undefined,
    besideAsked: new Map(),
    client: undefined,
    onSnapshot: () => undefined,
  }
  yield* proxied(page, link)
  if (!anchoring)
    // The page mounts as it does in Safari before 27: no scroll anchoring from the browser.
    yield* Effect.promise(() =>
      page.addInitScript(() => {
        const sheet = new CSSStyleSheet()
        sheet.replaceSync('* { overflow-anchor: none !important }')
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
      }),
    )
  yield* Effect.promise(() => page.reload())
  yield* seeVisible(page, `#messages [data-message-id]:has-text("Row ${messages}.")`, 60_000)
  // The space of the older messages has its measured height: a scroll before that is moved when it gets one.
  yield* Effect.promise(() =>
    page.waitForFunction(() => (document.querySelector<HTMLElement>('[data-part="timeline-history-reserve"]')?.style.height ?? '') !== ''),
  )

  return { ...session, id, page, link }
})

const opened = openedOn(desktop)

/** Cuts the socket, runs `meanwhile`, lets the page back in and waits until it was told the thread's newest page again. */
const reconnected = <E, R>(page: Page, link: Link, meanwhile: Effect.Effect<unknown, E, R>) =>
  Effect.gen(function* () {
    const told = yield* Deferred.make<void>()
    link.down = true
    yield* Effect.promise(async () => link.client?.close({ code: 1011, reason: 'the network is down' }))
    yield* meanwhile
    link.onSnapshot = () => Effect.runFork(Deferred.succeed(told, undefined))
    link.down = false
    yield* seeAttached(page, '#connection[data-status="connected"]')
    yield* Deferred.await(told).pipe(Effect.timeout('30 seconds'))
    yield* frames(page, 20)
  })

/** Looks at every frame from now on: a row lost for the time of one page read is what the reader sees happen. */
const watched = (page: Page, rows: ReadonlyArray<string>) =>
  Effect.promise(() =>
    page.evaluate(rows => {
      const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
      const watch = { frames: 0, bare: 0 }
      Object.assign(globalThis, { readingWatch: watch })
      const look = () => {
        const pane = scroller?.getBoundingClientRect()
        const drawn = [...document.querySelectorAll('#messages [data-message-id]')].flatMap(row => {
          const box = row.getBoundingClientRect()
          const inPane = pane !== undefined && box.height > 0 && box.top < pane.bottom && box.bottom > pane.top
          return inPane ? [/Row \d+/u.exec(row.textContent ?? '')?.[0] ?? ''] : []
        })
        watch.frames += 1
        if (rows.some(row => !drawn.includes(row))) watch.bare += 1
        requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    }, rows),
  )

const Watch = Schema.Struct({ frames: Schema.Number, bare: Schema.Number })
const ReadingGrowth = Schema.Struct({ grown: Schema.Boolean })

/** How many frames were drawn since `watched`, and how many of them lacked a row the reader was reading. */
const looked = (page: Page) => Effect.promise(() => page.evaluate('globalThis.readingWatch')).pipe(Effect.map(Schema.decodeUnknownSync(Watch)))

/** Scrolls further up than the newest page (80 messages), where a reader has something to lose, and says what they read. */
const readingFarUp = (page: Page) =>
  Effect.gen(function* () {
    // The grey rows end half a screen above the last message read, so a reader scrolls on as each page arrives.
    yield* Effect.promise(() =>
      page.waitForFunction(highest => {
        const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
        const first = document.querySelector('#messages [data-message-id]')
        if (scroller === null || first === null) return false
        if (Number(/Row (\d+)/u.exec(first.textContent ?? '')?.[1]) < highest) return true
        scroller.scrollTop -= 1500
        return false
      }, messages - 160),
    )
    // The reader is among messages once no grey is left in the pane.
    yield* Effect.promise(() =>
      page.waitForFunction(() => {
        const pane = document.querySelector('[id^="thread-scroll"]')?.getBoundingClientRect()
        const space = document.querySelector('[data-part="timeline-history-reserve"]')?.getBoundingClientRect()
        return pane !== undefined && space !== undefined && space.bottom < pane.top
      }),
    )
    yield* frames(page, 20)
    const read = yield* seen(page)
    const highest = Number(/\d+/u.exec(read.rows[0] ?? '')?.[0] ?? Number.POSITIVE_INFINITY)
    assert.isBelow(highest, messages - 80, `the reader is further up than the newest page: ${read.rows.join()}`)

    return read
  })

/** Scrolls into the space of the messages not loaded yet. */
const intoGrey = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
      const space = document.querySelector('[data-part="timeline-history-reserve"]')?.getBoundingClientRect()
      const pane = scroller?.getBoundingClientRect()
      if (scroller === null || space === undefined || pane === undefined) throw new Error('no older messages are left to load')
      scroller.scrollTop -= pane.top - space.bottom + 500
    }),
  )

/** Waits until messages stand where the grey rows were, without a touch from the reader. */
const greyGone = (page: Page) =>
  Effect.promise(() =>
    page.waitForFunction(
      () => {
        const pane = document.querySelector('[id^="thread-scroll"]')?.getBoundingClientRect()
        const space = document.querySelector('[data-part="timeline-history-reserve"]')?.getBoundingClientRect()
        return pane !== undefined && space !== undefined && space.bottom <= pane.top
      },
      undefined,
      { timeout: 20_000 },
    ),
  )

/** Scrolls into the space of the newer messages not loaded, short of its end. */
const intoGreyBelow = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
      const space = document.querySelector('[data-part="timeline-later-reserve"]')?.getBoundingClientRect()
      const pane = scroller?.getBoundingClientRect()
      if (scroller === null || space === undefined || pane === undefined || space.height === 0) throw new Error('no newer messages are left to load')
      scroller.scrollTop += space.top - pane.bottom + 300
    }),
  )

const greyGoneBelow = (page: Page) =>
  Effect.promise(() =>
    page.waitForFunction(
      () => {
        const pane = document.querySelector('[id^="thread-scroll"]')?.getBoundingClientRect()
        const space = document.querySelector('[data-part="timeline-later-reserve"]')?.getBoundingClientRect()
        return pane !== undefined && space !== undefined && (space.height === 0 || space.top >= pane.bottom)
      },
      undefined,
      { timeout: 20_000 },
    ),
  )

/** The rail's mark of the thread's first turn: the rail draws the newest turns first, so its first mark may be a later one. */
const firstTurn = (page: Page) => page.locator('[data-turn-mark][data-turn-seq="1"]')

/** Presses "Back to the newest message" and says after how many frames `there` held; null when it did not within 300. */
const pressedNewest = (page: Page, there: 'at the end' | 'at the last message held') =>
  Effect.promise(() =>
    page.evaluate(async there => {
      const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
      const button = document.querySelector<HTMLElement>('[id^="to-bottom"]')
      if (scroller === null || button === null) throw new Error('no way back to the newest message is drawn')
      const arrived = () => {
        if (there === 'at the end') return scroller.scrollTop > -2
        const pane = scroller.getBoundingClientRect()
        const last = [...document.querySelectorAll('#messages [data-message-id]')].at(-1)?.getBoundingClientRect()
        return last !== undefined && last.bottom > pane.top && last.bottom < pane.bottom
      }
      button.click()
      for (let frame = 1; frame <= 300; frame += 1) {
        await new Promise(resolve => requestAnimationFrame(resolve))
        if (arrived()) return frame
      }
      return null
    }, there),
  )

/** Throws the scroll as far as it goes, up or down, and counts the frames that showed no message at all. */
const thrown = (page: Page, direction: 'up' | 'down') =>
  Effect.promise(() =>
    page.evaluate(
      async sign => {
        const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
        if (scroller === null) throw new Error('the timeline drew no scroll box')
        let bare = 0
        for (let frame = 0; frame < 60; frame += 1) {
          scroller.scrollTop += sign * 1500
          await new Promise(resolve => requestAnimationFrame(resolve))
          const pane = scroller.getBoundingClientRect()
          const drawn = [...document.querySelectorAll('#messages [data-message-id]')].some(row => {
            const box = row.getBoundingClientRect()
            return box.height > 0 && box.top < pane.bottom - 1 && box.bottom > pane.top + 1
          })
          if (!drawn) bare += 1
        }
        return bare
      },
      direction === 'up' ? -1 : 1,
    ),
  )

/**
 * Scrolls frame by frame until the message `target` is drawn in the pane, and counts the frames that showed no message.
 * `letGo` is how many messages below were not drawn at the start.
 */
const scrolledTo = (page: Page, target: number, direction: -1 | 1) =>
  Effect.promise(() =>
    page.evaluate(
      async ({ target, direction }) => {
        const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
        if (scroller === null) throw new Error('the timeline drew no scroll box')
        const letGo = Number(document.querySelector<HTMLElement>('[data-part="timeline-later-reserve"]')?.dataset.below ?? 0)
        let bare = 0
        let last = ''
        for (let frame = 1; frame <= 3000; frame += 1) {
          scroller.scrollTop += direction * 600
          await new Promise(resolve => requestAnimationFrame(resolve))
          const pane = scroller.getBoundingClientRect()
          const drawn = [...document.querySelectorAll('#messages [data-message-id]')].filter(row => {
            const box = row.getBoundingClientRect()
            return box.height > 0 && box.top < pane.bottom - 1 && box.bottom > pane.top + 1
          })
          if (drawn.length === 0) bare += 1
          const seqs = drawn.map(row => Number(/Row (\d+)/u.exec(row.textContent ?? '')?.[1]))
          last = seqs.join()
          if (seqs.some(seq => (direction === 1 ? seq >= target : seq <= target))) return { frames: frame, bare, letGo }
        }
        throw new Error(`message ${String(target)} was not reached: the pane shows ${last}`)
      },
      { target, direction },
    ),
  )

/** How far below the pane's top a message starts, in px; null while it is not drawn. */
const offsetOf = (page: Page, row: string) =>
  Effect.promise(() =>
    page.evaluate(row => {
      const pane = document.querySelector('[id^="thread-scroll"]')?.getBoundingClientRect()
      const drawn = [...document.querySelectorAll('#messages [data-message-id]')].find(each => each.textContent?.includes(`${row}.`))
      return pane === undefined || drawn === undefined ? null : Math.round(drawn.getBoundingClientRect().top - pane.top)
    }, row),
  )

describe('web: reading older messages', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'keeps the text on screen when the connection comes back after more than a page of new messages',
      () =>
        Effect.gen(function* () {
          const { id, page, link, invoke, pageErrors } = yield* opened
          yield* scrollTo(page, -4000)
          yield* frames(page, 20)
          const before = yield* seen(page)
          assert.isFalse(before.grey, 'the reader is among messages')
          yield* watched(page, before.rows)
          yield* reconnected(
            page,
            link,
            Effect.forEach(Array.from({ length: missed }), (_, index) =>
              invoke('messages.send', { thread: id, parts: [{ _tag: 'Text', text: `Missed ${index + 1}` }] }),
            ),
          )
          const after = yield* seen(page)
          const watch = yield* looked(page)
          yield* Console.log(`reconnect: ${JSON.stringify({ watch, before, after })}`)
          assert.isAbove(watch.frames, 20)
          assert.strictEqual(watch.bare, 0, 'every row the reader saw was there in every frame')
          assert.isFalse(after.grey, 'no grey row')

          // The messages that came meanwhile are still ahead of the reader, down to the newest.
          yield* Effect.promise(() => page.locator('[id^="to-bottom"]').click())
          yield* seeVisible(page, `#messages :text("Missed ${missed}")`, 20_000)
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium, imports the thread and sends the missed messages one by one.
      240_000,
    )

    it.effect(
      'keeps the text on screen when the server restarted and Stay is selected for a send',
      () =>
        Effect.gen(function* () {
          const { page, link, pageErrors, invoke, id } = yield* openedOn(desktop, evenRows(0), true)
          const before = yield* readingFarUp(page)
          yield* watched(page, before.rows)
          link.restarted = true
          yield* reconnected(page, link, Effect.void)
          yield* frames(page, 60)
          const after = yield* seen(page)
          const watch = yield* looked(page)
          yield* Console.log(`restart: ${JSON.stringify({ hits: link.hits, watch, before, after })}`)
          assert.isAbove(link.hits, 0, 'the event watch was told of the restart')
          assert.isAbove(watch.frames, 20)
          assert.strictEqual(watch.bare, 0, 'every row the reader saw was there in every frame')
          assert.isFalse(after.grey, 'no grey row')
          yield* fill(page, '#message-draft', 'Continue after restart')
          yield* press(page, '#message-draft', 'Enter')
          yield* invoke('messages.list', { thread: id, order: 'desc', limit: 10 }).pipe(
            Effect.repeat({ schedule: Schedule.spaced('100 millis'), until: found => JSON.stringify(found).includes('Restart answer') }),
            Effect.timeout('30 seconds'),
          )
          yield* frames(page, 2)
          assert.deepStrictEqual((yield* seen(page)).rows, before.rows)
          assert.strictEqual((yield* looked(page)).bare, 0)
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      240_000,
    )

    it.effect(
      'keeps the text on screen when a setting changes and the server starts its streams again',
      () =>
        Effect.gen(function* () {
          const { page, link, invoke, pageErrors } = yield* opened
          const changed = Effect.fnUntraced(function* (how: string, days: number) {
            const before = yield* seen(page)
            assert.isFalse(before.grey, 'the reader is among messages')
            yield* watched(page, before.rows)
            link.snapshots = 0
            yield* invoke('config.set', { key: 'leftovers.autoReapAfterDays', value: days })
            yield* Effect.promise(() => vi.waitFor(() => assert.isAbove(link.snapshots, 0, 'the message stream began again'), { timeout: 20_000 }))
            yield* frames(page, 60)
            const after = yield* seen(page)
            const watch = yield* looked(page)
            yield* Console.log(`setting, ${how}: ${JSON.stringify({ snapshots: link.snapshots, watch, before, after })}`)
            assert.isAbove(watch.frames, 20)
            assert.strictEqual(watch.bare, 0, 'every row the reader saw was there in every frame')
            assert.isFalse(after.grey, 'no grey row')
          })
          yield* readingFarUp(page)
          yield* changed('scrolled up', 6)
          // The first turn of the thread, whose page is far from the newest one.
          yield* Effect.promise(() => firstTurn(page).dispatchEvent('click'))
          yield* Effect.promise(() => page.locator('#messages [data-message-id]').filter({ hasText: 'Row 1.' }).waitFor({ state: 'visible', timeout: 20_000 }))
          yield* frames(page, 60)
          yield* changed('after a jump', 5)
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      240_000,
    )

    it.effect(
      'opens on the same message when the page reloads itself onto a newer build',
      () =>
        Effect.gen(function* () {
          const { page, pageErrors } = yield* opened
          const before = yield* readingFarUp(page)
          const first = before.rows[0] ?? ''
          const offset = yield* offsetOf(page, first)
          // What every reload the page decides on runs first (`saveBeforeReload`).
          yield* Effect.promise(() => page.evaluate('globalThis.__notrecodeReloadSave()'))
          yield* Effect.promise(() => page.reload())
          yield* seeVisible(page, '#messages [data-message-id] >> nth=0', 60_000)
          yield* seeVisible(page, `#messages [data-message-id]:has-text("${first}.")`, 20_000)
          yield* frames(page, 60)
          const after = yield* seen(page)
          const landed = yield* offsetOf(page, first)
          yield* Console.log(`reload: ${JSON.stringify({ before, offset, after, landed })}`)
          assert.deepStrictEqual(after.rows, before.rows, 'the same messages are in the pane')
          assert.isAtMost(Math.abs((landed ?? Number.POSITIVE_INFINITY) - (offset ?? 0)), 2, 'at the same height')
          assert.isFalse(after.grey, 'no grey row')

          yield* Effect.promise(() => page.locator('[id^="to-bottom"]').click())
          yield* seeVisible(page, `#messages [data-message-id]:has-text("Row ${messages}.")`, 20_000)
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      240_000,
    )
    it.effect(
      'opens on the same message when the reader reloads the page',
      () =>
        Effect.gen(function* () {
          const { page, pageErrors } = yield* opened
          const before = yield* readingFarUp(page)
          const first = before.rows[0] ?? ''
          const offset = yield* offsetOf(page, first)
          yield* Effect.promise(() => page.reload())
          yield* seeVisible(page, '#messages [data-message-id] >> nth=0', 60_000)
          yield* seeVisible(page, `#messages [data-message-id]:has-text("${first}.")`, 20_000)
          yield* frames(page, 60)
          const after = yield* seen(page)
          const landed = yield* offsetOf(page, first)
          yield* Console.log(`reload by hand: ${JSON.stringify({ before, offset, after, landed })}`)
          assert.deepStrictEqual(after.rows, before.rows, 'the same messages are in the pane')
          assert.isAtMost(Math.abs((landed ?? Number.POSITIVE_INFINITY) - (offset ?? 0)), 2, 'at the same height')
          assert.isFalse(after.grey, 'no grey row')

          yield* Effect.promise(() => page.locator('[id^="to-bottom"]').click())
          yield* seeVisible(page, `#messages [data-message-id]:has-text("Row ${messages}.")`, 20_000)
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      240_000,
    )

    it.effect(
      'reads a page again that the server restarted under',
      () =>
        Effect.gen(function* () {
          const { page, link, pageErrors } = yield* opened
          link.pages = 'hold'
          yield* intoGrey(page)
          yield* frames(page, 20)
          assert.isTrue((yield* seen(page)).grey, 'the reader waits for the page')
          link.restarted = true
          yield* reconnected(
            page,
            link,
            Effect.sync(() => {
              link.pages = 'pass'
            }),
          )
          yield* greyGone(page)
          assert.isAbove(link.hits, 0, 'the event watch was told of the restart')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      240_000,
    )

    it.effect(
      'asks again by itself for a page whose answer was lost, up, down and at the newest message',
      () =>
        Effect.gen(function* () {
          const { page, link, pageErrors } = yield* opened
          const line = page.locator('[data-part="timeline-page-late"]')
          link.pages = 'lose one'
          yield* intoGrey(page)
          yield* Effect.promise(() => vi.waitFor(() => assert.strictEqual(link.lost, 1), { timeout: 5000 }))
          yield* greyGone(page)

          // The first turn's page is far from the newest one: the messages below it are read on the way down.
          link.pages = 'lose one'
          yield* Effect.promise(() => firstTurn(page).dispatchEvent('click'))
          yield* Effect.promise(() => page.locator('#messages [data-message-id]').filter({ hasText: 'Row 1.' }).waitFor({ state: 'visible', timeout: 20_000 }))
          // The page below is asked for as soon as the jump is over, before the reader reaches its space.
          yield* Effect.promise(() => vi.waitFor(() => assert.strictEqual(link.lost, 2), { timeout: 5000 }))
          yield* frames(page, 20)
          yield* intoGreyBelow(page)
          yield* greyGoneBelow(page)

          link.tail = true
          link.pages = 'lose one'
          yield* Effect.promise(() => page.locator('[id^="to-bottom"]').click())
          yield* Effect.promise(() => vi.waitFor(() => assert.strictEqual(link.lost, 3), { timeout: 5000 }))
          yield* seeVisible(page, `#messages [data-message-id]:has-text("Row ${messages}.")`, 30_000)
          yield* Effect.promise(() => line.waitFor({ state: 'detached', timeout: 20_000 }))
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      240_000,
    )

    it.effect(
      'goes back to the newest message it holds at once while the server gives no answer, and on to the newest when it does',
      () =>
        Effect.gen(function* () {
          const { page, link, pageErrors } = yield* opened
          yield* Effect.promise(() => firstTurn(page).dispatchEvent('click'))
          yield* Effect.promise(() => page.locator('#messages [data-message-id]').filter({ hasText: 'Row 1.' }).waitFor({ state: 'visible', timeout: 20_000 }))
          yield* frames(page, 60)
          // As tall as the buttons that lie over the end of the messages on a phone.
          const covered = 52
          yield* Effect.promise(() =>
            page.locator('[id^="thread-scroll"]').evaluate((box: HTMLElement, px) => void (box.style.scrollPaddingBottom = `${px}px`), covered),
          )
          link.tail = true
          link.pages = 'hold'
          const count = yield* pressedNewest(page, 'at the last message held')
          const held = yield* seen(page)
          const inSight = yield* Effect.promise(() =>
            page.evaluate(() => {
              const pane = document.querySelector('[id^="thread-scroll"]')?.getBoundingClientRect()
              const space = document.querySelector('[data-part="timeline-later-reserve"]')?.getBoundingClientRect()
              return pane === undefined || space === undefined ? null : Math.round(pane.bottom - space.top)
            }),
          )
          yield* Console.log(`no answer: ${JSON.stringify({ frames: count, held, inSight })}`)
          assert.strictEqual(inSight, 72 + covered, 'the line on its way stands above what lies over the messages')
          assert.isAtMost(count ?? Number.POSITIVE_INFINITY, 10, 'the press moved the reader before any answer')
          assert.isNotEmpty(held.rows, 'to messages, not to grey rows')
          yield* seeVisible(page, '#messages :text("The newest messages are on their way.")', 5000)
          link.pages = 'pass'
          yield* seeVisible(page, `#messages [data-message-id]:has-text("Row ${messages}.")`, 30_000)
          assert.isFalse((yield* seen(page)).grey, 'no grey row')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      240_000,
    )

    it.effect(
      'goes back to the newest message at once while the page is busy with live messages',
      () =>
        Effect.gen(function* () {
          const { id, page, invoke, pageErrors } = yield* opened
          yield* scrollTo(page, -4000)
          yield* frames(page, 20)
          // The page's own thread works four fifths of the time, as on a machine with many agents.
          yield* Effect.promise(() =>
            page.evaluate(() => {
              setInterval(() => {
                const until = performance.now() + 40
                while (performance.now() < until);
              }, 50)
            }),
          )
          // Messages arrive until the press got there, so it can only get there while they do.
          let sent = 0
          let arrived = false
          const sending = yield* Effect.forkScoped(
            Effect.gen(function* () {
              while (!arrived) {
                sent += 1
                yield* invoke('messages.send', { thread: id, parts: [{ _tag: 'Text', text: `Live ${sent}.` }] })
              }
            }),
          )
          yield* seeAttached(page, '#messages :text("Live 3.")')
          const count = yield* pressedNewest(page, 'at the end')
          arrived = true
          yield* Console.log(`busy: ${JSON.stringify({ frames: count, sent })}`)
          assert.isNotNull(count, 'the press moved the reader, whatever arrives meanwhile')
          yield* Fiber.join(sending)
          yield* seeVisible(page, `#messages :text("Live ${sent}.")`, 20_000)
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      240_000,
    )

    it.effect(
      'never shows a screen of only grey rows, however far the reader throws the scroll while the server gives no answer',
      () =>
        Effect.gen(function* () {
          const { page, link, pageErrors } = yield* opened
          link.pages = 'hold'
          const up = yield* thrown(page, 'up')
          link.pages = 'pass'
          yield* greyGone(page)

          // The first turn's page is far from the newest one: every message below it is still to be read.
          yield* Effect.promise(() => firstTurn(page).dispatchEvent('click'))
          yield* Effect.promise(() => page.locator('#messages [data-message-id]').filter({ hasText: 'Row 1.' }).waitFor({ state: 'visible', timeout: 20_000 }))
          yield* frames(page, 60)
          link.pages = 'hold'
          link.tail = true
          const down = yield* thrown(page, 'down')
          link.pages = 'pass'
          yield* greyGoneBelow(page)
          yield* Console.log(`frames with no message: ${JSON.stringify({ up, down })}`)
          assert.deepStrictEqual({ up, down }, { up: 0, down: 0 }, 'a message stays in view on every frame')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      240_000,
    )

    for (const viewport of [desktop, phone, narrow])
      it.effect(
        `one press goes to the own last message, far back, also when the server gives no answer at first, on a ${viewport.name}`,
        () =>
          Effect.gen(function* () {
            const own = 1001
            const { page, link, pageErrors } = yield* openedOn(viewport, evenRows(own))
            const going = page.locator('[data-part="thread-going"]')
            const button = page.locator('[data-part="thread-own"]')
            const row = page.locator('#messages [data-message-id]').filter({ hasText: `Row ${own}.` })
            yield* scrollTo(page, -4000)
            // A phone does not draw the button; the jump it asks for is the same one Search and the marks ask for.
            yield* Effect.promise(() => button.waitFor({ state: 'attached' }))
            yield* Effect.promise(() => page.screenshot({ path: new URL(`../artifacts/own-last-${viewport.name}.png`, import.meta.url).pathname }))
            // The page around a message is asked for without a cursor.
            link.tail = true
            link.only = '"around"'
            link.pages = 'hold'
            yield* Effect.promise(() => button.evaluate((element: HTMLElement) => element.click()))
            yield* Effect.promise(() => going.filter({ hasText: 'waiting for the server' }).waitFor({ state: 'visible', timeout: 20_000 }))
            yield* Effect.promise(() => page.screenshot({ path: new URL(`../artifacts/own-last-waits-${viewport.name}.png`, import.meta.url).pathname }))
            assert.isAtLeast(link.lost, 1, 'the ask got no answer')
            link.pages = 'pass'
            // Nobody presses again: the next ask is the page's own, 16 seconds after the one before.
            yield* Effect.promise(() => row.waitFor({ state: 'visible', timeout: 40_000 }))
            yield* Effect.promise(() => going.waitFor({ state: 'detached' }))
            yield* Effect.promise(() => page.screenshot({ path: new URL(`../artifacts/own-last-there-${viewport.name}.png`, import.meta.url).pathname }))
            const around = yield* Effect.promise(() => page.locator('#messages').innerText())
            assert.include(around, `Row ${own - 1}.`, 'what led to it is there')
            assert.include(around, `Row ${own + 1}.`, 'and what followed')
            assert.deepStrictEqual(pageErrors, [], 'no page errors')
          }).pipe(Effect.scoped),
        240_000,
      )

    for (const viewport of [desktop, phone])
      it.effect(
        `draws the message jumped to at its place from its first frame, on a ${viewport.name}`,
        () =>
          Effect.gen(function* () {
            const own = 1000
            const { page, link, pageErrors } = yield* openedOn(viewport, unevenRows(own))
            yield* scrollTo(page, -4000)
            yield* Effect.promise(() => page.locator('[data-part="thread-own"]').waitFor({ state: 'attached' }))
            // The pages above and below stay away: only the jump itself moves the message.
            link.only = '"cursor"'
            link.pages = 'hold'
            const places = yield* Effect.promise(() =>
              page.evaluate(async row => {
                const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
                const button = document.querySelector<HTMLElement>('[data-part="thread-own"]')
                if (scroller === null || button === null) throw new Error('the timeline drew no scroll box or no button')
                const places: Array<number> = []
                button.click()
                for (let frame = 0; frame < 1200 && places.length < 60; frame += 1) {
                  await new Promise(resolve => requestAnimationFrame(resolve))
                  const drawn = [...document.querySelectorAll('#messages [data-message-id]')].find(each => each.textContent?.includes(`${row}.`))
                  if (drawn !== undefined) places.push(Math.round(drawn.getBoundingClientRect().top - scroller.getBoundingClientRect().top))
                }
                return places
              }, `Row ${own}`),
            )
            const moves = places.filter((place, index) => index === 0 || place !== places[index - 1])
            const placed = places.findIndex(place => place !== places[0])
            yield* Console.log(`first frames of a jump, ${viewport.name}: ${JSON.stringify({ placed, moves })}`)
            assert.strictEqual(places.length, 60, 'the message was drawn')
            assert.strictEqual(moves.length, 1, 'the reader never sees it anywhere else')
            assert.deepStrictEqual(pageErrors, [], 'no page errors')
          }).pipe(Effect.scoped),
        240_000,
      )

    for (const viewport of [desktop, phone])
      it.effect(
        `keeps a scroll made in the first frame of a jump, on a ${viewport.name}`,
        () =>
          Effect.gen(function* () {
            const own = 1000
            const { page, link, pageErrors } = yield* openedOn(viewport, unevenRows(own))
            yield* scrollTo(page, -4000)
            yield* Effect.promise(() => page.locator('[data-part="thread-own"]').waitFor({ state: 'attached' }))
            link.only = '"cursor"'
            link.pages = 'hold'
            const { from, to } = yield* Effect.promise(() =>
              page.evaluate(async row => {
                const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
                const button = document.querySelector<HTMLElement>('[data-part="thread-own"]')
                if (scroller === null || button === null) throw new Error('the timeline drew no scroll box or no button')
                const place = () => {
                  const drawn = [...document.querySelectorAll('#messages [data-message-id]')].find(each => each.textContent?.includes(`${row}.`))
                  return drawn === undefined ? undefined : Math.round(drawn.getBoundingClientRect().top - scroller.getBoundingClientRect().top)
                }
                const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
                button.click()
                for (let count = 0; count < 1200 && place() === undefined; count += 1) await frame()
                const from = place()
                scroller.scrollTop -= 120
                for (let count = 0; count < 60; count += 1) await frame()
                return { from, to: place() }
              }, `Row ${own}`),
            )
            yield* Console.log(`a scroll in the first frame of a jump, ${viewport.name}: ${JSON.stringify({ from, to })}`)
            assert.isDefined(from, 'the message was drawn')
            assert.isAtMost(Math.abs((to ?? 0) - (from ?? 0) - 120), 2, 'the text moved by the 120 px of the scroll')
            assert.deepStrictEqual(pageErrors, [], 'no page errors')
          }).pipe(Effect.scoped),
        240_000,
      )

    for (const viewport of [desktop, phone, narrow])
      it.effect(
        `keeps the message jumped to in place while the card above it learns that it is closed, on a ${viewport.name}`,
        () =>
          Effect.gen(function* () {
            const own = 1001
            const { page, pageErrors } = yield* openedOn(viewport, cardAbove(own))
            yield* scrollTo(page, -4000)
            yield* Effect.promise(() => page.locator('[data-part="thread-own"]').waitFor({ state: 'attached' }))
            const seen = yield* Effect.promise(() =>
              page.evaluate(
                async ({ target, above }) => {
                  const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
                  const button = document.querySelector<HTMLElement>('[data-part="thread-own"]')
                  if (scroller === null || button === null) throw new Error('the timeline drew no scroll box or no button')
                  const drawn = (said: string) => [...document.querySelectorAll('#messages [data-message-id]')].find(row => row.textContent?.includes(said))
                  const card = () => drawn(above)?.querySelector('[data-notreui-card-island]')
                  const closed = () => card()?.getAttribute('data-notreui-closed') === 'true'
                  /** The message's places before the card drew anything, and from then on. */
                  const before = new Set<number>()
                  const places = new Set<number>()
                  const heights = new Set<number>()
                  // Every change of the card, also two within one frame.
                  const watcher = new MutationObserver(() => {
                    const height = card()?.getBoundingClientRect().height ?? 0
                    if (height > 0) heights.add(Math.round(height))
                  })
                  watcher.observe(scroller, { childList: true, subtree: true, attributes: true, characterData: true })
                  button.click()
                  for (let frame = 0, after = 0; frame < 1200 && after < 10; frame += 1) {
                    await new Promise(resolve => requestAnimationFrame(resolve))
                    const top = drawn(target)?.getBoundingClientRect().top
                    const seenAt = heights.size === 0 ? before : places
                    if (top !== undefined) seenAt.add(Math.round(top - scroller.getBoundingClientRect().top))
                    if (closed() && card()?.getAttribute('aria-busy') === 'false') after += 1
                  }
                  watcher.disconnect()
                  return { closed: closed(), heights: [...heights], before: [...before], places: [...places] }
                },
                { target: `Row ${own}.`, above: `Row ${own - 1}.` },
              ),
            )
            yield* Console.log(`a card above a jump, ${viewport.name}: ${JSON.stringify(seen)}`)
            assert.isTrue(seen.closed, 'the card learned that it is closed')
            assert.lengthOf(seen.heights, 1, 'the card is as tall as it was first drawn')
            assert.isAtMost(Math.max(...seen.places) - Math.min(...seen.places), 2, 'the message stays where the jump put it')
            assert.deepStrictEqual(pageErrors, [], 'no page errors')
          }).pipe(Effect.scoped),
        240_000,
      )

    // The thread changes around a reader in any order: the page before, the page after, heights that come late (a picture, a
    // highlighted code block) and a new message. These orders differ most; each takes long (^prmslw4q), so not all 24 are here.
    // `follows`: whether the browser itself follows a row that grows (scroll anchoring). Safari before 27 does not.
    const readers = [
      { viewport: desktop, follows: true, on: 'a desktop', order: ['older', 'newer', 'late', 'new'] },
      { viewport: desktop, follows: true, on: 'a desktop', order: ['newer', 'older', 'new', 'late'] },
      { viewport: phone, follows: true, on: 'a phone', order: ['newer', 'late', 'older', 'new'] },
      { viewport: phone, follows: false, on: 'a phone without scroll anchoring', order: ['newer', 'older', 'late', 'new'] },
    ]
    for (const { viewport, follows, on, order } of readers)
      it.effect(
        `the message jumped to stays where it is while the thread changes around it, ${order.join(', ')}, on ${on}`,
        () =>
          Effect.gen(function* () {
            const own = 1000
            const layout = unevenRows(own)
            const { id, page, link, invoke, pageErrors } = yield* openedOn(viewport, layout)
            const send = (way: 'asc' | 'desc') =>
              Effect.sync(() => {
                const message = link.beside?.held.get(way)
                link.beside?.sent.add(way)
                if (message !== undefined) link.client?.send(message)
              })
            const wrong: Array<string> = []
            const anchoring = yield* Effect.promise(() =>
              page.evaluate(on => {
                const sheet = new CSSStyleSheet()
                if (!on) sheet.replaceSync('* { overflow-anchor: none !important }')
                document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
                const scroller = document.querySelector('[id^="thread-scroll"]')
                return scroller === null ? '' : getComputedStyle(scroller).overflowAnchor
              }, follows),
            )
            assert.strictEqual(anchoring, follows ? 'auto' : 'none')
            yield* frames(page, 10)
            yield* scrollTo(page, -4000)
            yield* Effect.promise(() => page.locator('[data-part="thread-own"]').waitFor({ state: 'attached' }))
            yield* Effect.promise(() => page.mouse.move(viewport.width / 2, viewport.height / 2))
            link.besideAsked.clear()
            const beside = { held: new Map<'asc' | 'desc', string | Buffer>(), sent: new Set<'asc' | 'desc'>() }
            link.beside = beside
            yield* Effect.promise(() =>
              page.evaluate(row => {
                const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
                const places: Array<number> = []
                const reading = { places, grows: false, grown: 0 }
                const drawn = () => [...document.querySelectorAll<HTMLElement>('#messages [data-message-id]')]
                const under = () => drawn().find(each => scroller !== null && each.getBoundingClientRect().top > scroller.getBoundingClientRect().bottom)
                const grow = (element: HTMLElement | undefined) => {
                  if (element === undefined) return
                  element.style.paddingBottom = '240px'
                  reading.grown += 1
                }
                Object.assign(globalThis, {
                  reading,
                  heightsCome: () => {
                    const above = drawn().filter(each => scroller !== null && each.getBoundingClientRect().bottom < scroller.getBoundingClientRect().top)
                    grow(above.at(-1))
                    grow(under())
                  },
                })
                // Rows are drawn one by one, and what draws one may read the layout: the browser then follows the rows
                // drawn so far, before the timeline has seen any of them.
                const list = document.querySelector('#messages')
                const insert = Node.prototype.insertBefore
                Node.prototype.insertBefore = function <T extends Node>(this: Node, node: T, before: Node | null) {
                  insert.call(this, node, before)
                  if (list?.contains(this) !== true) return node
                  if (reading.grows) {
                    reading.grows = false
                    grow(under())
                  }
                  list.getBoundingClientRect()
                  return node
                }
                const look = () => {
                  requestAnimationFrame(look)
                  const message = drawn().find(each => each.textContent?.includes(`${row}.`))
                  if (message !== undefined && scroller !== null)
                    reading.places.push(Math.round(message.getBoundingClientRect().top - scroller.getBoundingClientRect().top))
                }
                look()
                document.querySelector<HTMLElement>('[data-part="thread-own"]')?.click()
              }, `Row ${own}`),
            )
            yield* Effect.promise(() => page.waitForFunction('globalThis.reading.places.length > 10', undefined, { timeout: 20_000 }))
            for (let count = 0; count < 600 && beside.held.size < 2; count += 1) yield* frames(page, 1)
            assert.sameMembers([...beside.held.keys()], ['asc', 'desc'], `the pages on both sides were asked for: ${order.join(', ')}`)
            const place = Effect.promise(() => page.evaluate('globalThis.reading.places')).pipe(
              Effect.map(Schema.decodeUnknownSync(Schema.Array(Schema.Number))),
            )
            const places = yield* place
            let expected = places[0] ?? Number.NaN
            const check = Effect.fn('place checked')(function* (after: string) {
              const now = (yield* place).at(-1) ?? Number.NaN
              if (!(Math.abs(now - expected) <= 2)) wrong.push(`${order.join(', ')}: ${now - expected} px after ${after}`)
              // Each step is judged on its own.
              expected = now
            })
            yield* check('the jump')
            for (const happening of order) {
              if (happening === 'older') {
                // A turn's clock times come with the page before it, so rows under the reader grow in the same change.
                yield* Effect.promise(() => page.evaluate('globalThis.reading.grows = true'))
                yield* send('desc')
              }
              if (happening === 'newer') yield* send('asc')
              if (happening === 'late') yield* Effect.promise(() => page.evaluate('globalThis.heightsCome()'))
              if (happening === 'new') yield* invoke('messages.send', { thread: id, parts: [{ _tag: 'Text', text: 'One more.' }] })
              yield* frames(page, 8)
              yield* check(happening)
              yield* Effect.promise(() => page.mouse.wheel(0, -30))
              expected += 30
              yield* frames(page, 6)
              yield* check(`the scroll after ${happening}`)
            }
            const rowNumbers = () =>
              Effect.promise(() =>
                page.evaluate(() =>
                  [...document.querySelectorAll('#messages [data-message-id]')].map(row => Number(/Row (\d+)\./u.exec(row.textContent ?? '')?.[1] ?? 0)),
                ),
              )
            let earlierDrawn = false
            for (let count = 0; count < 600 && !earlierDrawn; count += 1) {
              yield* frames(page, 1)
              earlierDrawn = (yield* rowNumbers()).some(row => row > 0 && row < 998)
            }
            if (!earlierDrawn) wrong.push(`${order.join(', ')}: the page before never landed`)
            let laterDrawn = false
            for (let count = 0; count < 600 && !laterDrawn; count += 1) {
              yield* frames(page, 1)
              laterDrawn = (yield* rowNumbers()).some(row => row > 1003)
            }
            if (!laterDrawn) wrong.push(`${order.join(', ')}: the page after never landed`)
            // One row under the reader grew with the older page, and one above and one under when the late heights came:
            // fewer means a change landed outside its step, and the order was not the one named.
            const grown = yield* Effect.promise(() => page.evaluate('globalThis.reading.grown'))
            if (grown !== 3) wrong.push(`${order.join(', ')}: ${String(grown)} rows grew instead of 3`)
            yield* Console.log(`PROMISE ${on}, ${order.join(', ')}: ${JSON.stringify(wrong)}`)
            assert.deepStrictEqual(wrong, [], 'the text moves by what the reader scrolls, and by nothing else')
            assert.deepStrictEqual(pageErrors, [], 'no page errors')
          }).pipe(Effect.scoped),
        120_000,
      )

    /**
     * A height that comes while the reader scrolls must move their text by nothing: what they scrolled is the whole
     * move, wherever in the column the row that grew stands once the scroll has passed it.
     */
    for (const { grows, under } of [
      { grows: 'a row the reader scrolled past', under: false },
      { grows: 'a row under the reader', under: true },
    ])
      it.effect(
        `keeps the text at the scrolled place when ${grows} grows during the scroll, on a phone without scroll anchoring`,
        () =>
          Effect.gen(function* () {
            const { page, pageErrors } = yield* openedOn(phone, evenRows(0), false, false)
            const anchoring = yield* Effect.promise(() =>
              page.evaluate(() => {
                const scroller = document.querySelector('[id^="thread-scroll"]')
                return scroller === null ? '' : getComputedStyle(scroller).overflowAnchor
              }),
            )
            assert.strictEqual(anchoring, 'none')
            yield* scrollTo(page, -4000)
            yield* frames(page, 20)
            const plan = yield* Effect.promise(() =>
              page.evaluate(below => {
                const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
                if (scroller === null) throw new Error('the timeline drew no scroll box')
                const pane = scroller.getBoundingClientRect()
                const rows = [...document.querySelectorAll<HTMLElement>('#messages [data-message-id]')]
                const middle = rows.find(row => {
                  const box = row.getBoundingClientRect()
                  return box.height > 0 && box.top <= pane.top + pane.height / 2 && box.bottom >= pane.top + pane.height / 2
                })
                if (middle === undefined) throw new Error('no row at the middle of the pane')
                const step = Math.ceil((middle.getBoundingClientRect().bottom - pane.top) / 4)
                const scrolled = step * 4
                const after = rows
                  .map(row => {
                    const box = row.getBoundingClientRect()
                    return { row, top: box.top - scrolled, bottom: box.bottom - scrolled }
                  })
                  .filter(each => each.bottom > pane.top + 40 && each.top < pane.bottom - 40)
                const seen = after.find(each => each.top >= pane.top + 40)?.row ?? after[0]?.row
                if (seen === undefined)
                  throw new Error(
                    `no row in the pane after the scroll: pane ${String(Math.round(pane.height))} px, scrolled ${String(scrolled)} px, ${String(rows.length)} rows`,
                  )
                // The row that grows: one the whole scroll leaves under the pane, or the one it leaves above it.
                const target = below
                  ? rows.find(row => {
                      const box = row.getBoundingClientRect()
                      return box.height > 0 && box.top - scrolled >= pane.bottom
                    })
                  : middle
                if (target === undefined)
                  throw new Error(`no row wholly under the pane: bottom ${String(Math.round(pane.bottom))} px, scrolled ${String(scrolled)} px`)
                const from = scroller.scrollTop
                const growth = { grown: false }
                const grow = () => {
                  if (growth.grown) return
                  // The scroll has to have moved, and a row the reader passed has to be out of sight before it grows.
                  if (scroller.scrollTop === from) return
                  if (!below && target.getBoundingClientRect().bottom > scroller.getBoundingClientRect().top + 0.5) return
                  target.style.paddingBottom = '240px'
                  growth.grown = true
                }
                Object.assign(globalThis, { readingGrowth: growth })
                scroller.addEventListener('scroll', grow, { passive: true })
                return {
                  step,
                  readId: seen.getAttribute('data-message-id') ?? '',
                  readTop: Math.round(seen.getBoundingClientRect().top),
                }
              }, under),
            )
            yield* Effect.promise(() => page.mouse.move(phone.width / 2, phone.height / 2))
            const wrong: Array<string> = []
            yield* Effect.all(
              Array.from({ length: 4 }, () => Effect.promise(() => page.mouse.wheel(0, plan.step))),
              { concurrency: 'unbounded' },
            )
            yield* frames(page, 60)
            const growth = yield* Effect.promise(() => page.evaluate('globalThis.readingGrowth')).pipe(Effect.map(Schema.decodeUnknownSync(ReadingGrowth)))
            const landed = yield* Effect.promise(() =>
              page.evaluate(id => {
                const row = document.querySelector(`#messages [data-message-id="${CSS.escape(id)}"]`)
                return row === null ? null : Math.round(row.getBoundingClientRect().top)
              }, plan.readId),
            )
            const scrolled = plan.step * 4
            if (!growth.grown) wrong.push(`${grows} never grew while the scroll moved`)
            if (!(Math.abs((landed ?? Number.POSITIVE_INFINITY) - (plan.readTop - scrolled)) <= 2))
              wrong.push(`the row the reader sees moved ${String((landed ?? 0) - plan.readTop)} px instead of ${String(-scrolled)} px`)
            assert.deepStrictEqual(wrong, [], 'the text moves by what the reader scrolls, and by nothing else')
            assert.deepStrictEqual(pageErrors, [], 'no page errors')
          }).pipe(Effect.scoped),
        120_000,
      )

    for (const viewport of [desktop, phone])
      it.effect(
        `keeps the text in place when a new message comes while the reader is scrolled up, on a ${viewport.name}`,
        () =>
          Effect.gen(function* () {
            const { id, page, invoke, pageErrors } = yield* openedOn(viewport, unevenRows(1000))
            yield* Effect.promise(() => page.mouse.move(viewport.width / 2, viewport.height / 2))
            const wrong: Array<string> = []
            let come = 0
            for (const up of [600, 4000])
              for (const lines of [0, 40])
                for (const turning of [false, true]) {
                  come += 1
                  yield* scrollTo(page, -up)
                  yield* frames(page, 20)
                  const read = yield* Effect.promise(() =>
                    page.evaluateHandle(() => {
                      const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
                      const rows = [...document.querySelectorAll<HTMLElement>('#messages [data-message-id]')]
                      const row = rows.find(each => scroller !== null && each.getBoundingClientRect().bottom > scroller.getBoundingClientRect().top + 100)
                      if (row === undefined) throw new Error('no row in the pane')
                      const from = row.getBoundingClientRect().top
                      return () => Math.round(row.getBoundingClientRect().top - from)
                    }),
                  )
                  const text = `New ${come}.${'\n\nmore'.repeat(lines)}`
                  yield* Effect.all(
                    [
                      invoke('messages.send', { thread: id, parts: [{ _tag: 'Text', text }] }),
                      turning ? Effect.promise(() => page.mouse.wheel(0, -30)) : Effect.void,
                    ],
                    { concurrency: 'unbounded' },
                  )
                  yield* seeAttached(page, `#messages [data-message-id]:has-text("New ${come}.")`)
                  yield* frames(page, 20)
                  const by = yield* Effect.promise(() => read.evaluate(moved => moved()))
                  const off = by - (turning ? 30 : 0)
                  const named = `${up} px up, ${lines === 0 ? 'one line' : 'taller than the pane'}${turning ? ', the wheel turning' : ''}`
                  yield* Console.log(`NEW ${viewport.name}, ${named}: ${off} px`)
                  if (Math.abs(off) > 2) wrong.push(`${named}: ${off} px`)
                }
            assert.deepStrictEqual(wrong, [], 'the text moves by what the reader scrolls, and by nothing else')
            assert.deepStrictEqual(pageErrors, [], 'no page errors')
          }).pipe(Effect.scoped),
        120_000,
      )

    // The browser scrolls beside the page's own work. A turn it has made and the page has not drawn yet is read back against
    // the new height of the list, too far by all that rows drawn above in between are high.
    for (const viewport of [desktop, phone])
      it.effect(
        `a turn of the wheel the page has not drawn yet moves the text by what it turned when rows change, on a ${viewport.name}`,
        () =>
          Effect.gen(function* () {
            const { page, pageErrors } = yield* openedOn(viewport, unevenRows(1000))
            yield* Effect.promise(() => page.mouse.move(viewport.width / 2, viewport.height / 2))
            const clock = yield* aside(page)
            // Answered once the browser has drawn, which it does while the page is held on the request.
            yield* Effect.promise(() =>
              page.route('**/browser-drew', async route => {
                await clock.evaluate(async () => {
                  for (let count = 0; count < 3; count += 1) await new Promise(resolve => requestAnimationFrame(resolve))
                })
                await route.fulfill({ body: '' })
              }),
            )
            yield* Effect.promise(() =>
              page.evaluate(() => {
                const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
                const older = document.querySelector('[data-part="timeline-history-reserve"]')
                if (older === null || scroller === null) throw new Error('the timeline drew no scroll box')
                const drawn = () => [...document.querySelectorAll<HTMLElement>('#messages [data-message-id]')]
                const top = (element: Element | undefined) => element?.getBoundingClientRect().top ?? Number.NaN
                let read: HTMLElement | undefined
                let from = 0
                const changes = {
                  'an older page': () =>
                    older.after(
                      ...drawn()
                        .slice(0, 5)
                        .map(row => row.cloneNode(true)),
                    ),
                  'a row above grows': () => {
                    const late = document.createElement('div')
                    late.style.height = '120px'
                    drawn()
                      .findLast(each => each.getBoundingClientRect().bottom < top(scroller))
                      ?.append(late)
                  },
                  'a new message': () => {
                    const last = drawn().at(-1)
                    last?.after(last.cloneNode(true))
                  },
                }
                Object.assign(globalThis, {
                  readFrom: () => {
                    read = drawn().find(each => each.getBoundingClientRect().bottom > top(scroller) + 100)
                    from = top(read)
                  },
                  moved: () => Math.round(top(read) - from),
                  // Whether the change came before the page drew the turn.
                  change: (what: keyof typeof changes) => {
                    if (Math.abs(top(read) - from) > 1) return false
                    const held = new XMLHttpRequest()
                    held.open('GET', '/browser-drew', false)
                    held.send()
                    const height = scroller.scrollHeight
                    changes[what]()
                    if (scroller.scrollHeight === height) throw new Error(`the list is as high as before: ${what}`)
                    return true
                  },
                })
              }),
            )
            yield* scrollTo(page, -4000)
            const wrong: Array<string> = []
            for (const what of ['an older page', 'a row above grows', 'a new message'])
              for (const time of [1, 2, 3]) {
                let before = false
                for (let tries = 0; tries < 20 && !before; tries += 1) {
                  yield* frames(page, 20)
                  yield* Effect.promise(() => page.evaluate('readFrom()'))
                  yield* Effect.promise(() => page.mouse.wheel(0, -30))
                  before = (yield* Effect.promise(() => page.evaluate(`change(${JSON.stringify(what)})`))) === true
                }
                assert.isTrue(before, `the turn came before the change: ${what}`)
                yield* frames(page, 20)
                const by = Number(yield* Effect.promise(() => page.evaluate('moved()')))
                yield* Console.log(`TURN ${viewport.name}, ${what} ${String(time)}: ${String(by)} px`)
                if (!(Math.abs(by - 30) <= 2)) wrong.push(`${what} ${String(time)}: ${String(by)} px instead of 30`)
              }
            assert.deepStrictEqual(wrong, [], 'the text moves by what the reader scrolls, and by nothing else')
            assert.deepStrictEqual(pageErrors, [], 'no page errors')
          }).pipe(Effect.scoped),
        120_000,
      )

    it.effect(
      'stays at the newest message when it grows in the change that lands an older page',
      () =>
        Effect.gen(function* () {
          const { page, pageErrors } = yield* openedOn(desktop)
          const { grown, top } = yield* Effect.promise(() =>
            page.evaluate(async () => {
              const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
              const rows = [...document.querySelectorAll<HTMLElement>('#messages [data-message-id]')]
              const [first, last] = [rows[0], rows.at(-1)]
              const older = document.querySelector('[data-part="timeline-history-reserve"]')
              if (scroller === null || first === undefined || last === undefined || older === null) throw new Error('no rows at the end')
              const from = last.offsetHeight
              last.style.paddingBottom = '300px'
              older.after(first.cloneNode(true))
              for (let count = 0; count < 5; count += 1) await new Promise(resolve => requestAnimationFrame(resolve))
              return { grown: last.offsetHeight - from, top: Math.round(scroller.scrollTop) }
            }),
          )
          assert.isAtLeast(grown, 250, 'the newest message grew')
          assert.strictEqual(top, 0, 'the pane still ends at the newest message')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      120_000,
    )

    for (const viewport of [desktop, phone])
      it.effect(
        `keeps the text in place when rows under it grow in the change that lands an older page, on a ${viewport.name}`,
        () =>
          Effect.gen(function* () {
            const { page, pageErrors } = yield* openedOn(viewport)
            yield* readingFarUp(page)
            const moved = yield* Effect.promise(() =>
              page.evaluate(async () => {
                const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
                const rows = [...document.querySelectorAll<HTMLElement>('#messages [data-message-id]')]
                const pane = scroller?.getBoundingClientRect()
                const first = rows[0]
                const under = rows.find(row => pane !== undefined && row.getBoundingClientRect().top > pane.bottom + 200)
                const read = rows.find(row => pane !== undefined && row.getBoundingClientRect().top > pane.top)
                const older = document.querySelector('[data-part="timeline-history-reserve"]')
                if (first === undefined || under === undefined || read === undefined || older === null) throw new Error('no rows around the reader')
                const from = read.getBoundingClientRect().top
                // One change, as when a turn's clock times are drawn while the page before it lands. The new row stands right
                // after the space for older messages: behind a line that is no message, it would not be the first row.
                under.style.paddingBottom = '300px'
                older.after(first.cloneNode(true))
                for (let count = 0; count < 5; count += 1) await new Promise(resolve => requestAnimationFrame(resolve))
                return { by: Math.round(read.getBoundingClientRect().top - from), grown: under.style.paddingBottom }
              }),
            )
            assert.strictEqual(moved.grown, '300px', 'the row under the reader grew')
            assert.isAtMost(Math.abs(moved.by), 2, `the text moved by ${String(moved.by)} px`)
            assert.deepStrictEqual(pageErrors, [], 'no page errors')
          }).pipe(Effect.scoped),
        120_000,
      )

    it.effect(
      'a turn of the wheel right after a jump moves the text by what it turned',
      () =>
        Effect.gen(function* () {
          const own = 1000
          const { page, link, pageErrors } = yield* openedOn(desktop, unevenRows(own))
          yield* scrollTo(page, -4000)
          yield* Effect.promise(() => page.locator('[data-part="thread-own"]').waitFor({ state: 'attached' }))
          // The pages above and below stay away: only the jump itself moves the message.
          link.only = '"cursor"'
          link.pages = 'hold'
          yield* Effect.promise(() => page.mouse.move(desktop.width / 2, desktop.height / 2))
          const watched = yield* Effect.promise(() =>
            page.evaluateHandle(async row => {
              const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
              const button = document.querySelector<HTMLElement>('[data-part="thread-own"]')
              if (scroller === null || button === null) throw new Error('the timeline drew no scroll box or no button')
              const place = () => {
                const drawn = [...document.querySelectorAll('#messages [data-message-id]')].find(each => each.textContent?.includes(`${row}.`))
                return drawn === undefined ? undefined : Math.round(drawn.getBoundingClientRect().top - scroller.getBoundingClientRect().top)
              }
              const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
              const turned = new Promise<void>(resolve => scroller.addEventListener('wheel', () => resolve(), { once: true, passive: true }))
              button.click()
              const drawn: Array<number | undefined> = []
              // The first frame the message is not where it was drawn: it was put at its place, or a glide to it began.
              for (let count = 0; count < 1200; count += 1) {
                await frame()
                const at = place()
                if (at !== undefined) drawn.push(at)
                if (drawn.length === 20 || (drawn.length > 1 && drawn.at(-1) !== drawn[0])) break
              }
              const rest = async () => {
                await turned
                for (let count = 0; count < 60; count += 1) await frame()
                // From the last frame before the wheel: by the time its event is heard, the browser may have scrolled already.
                return { drawn, from: drawn.at(-1), to: place() }
              }
              return { rest: rest() }
            }, `Row ${own}`),
          )
          yield* Effect.promise(() => page.mouse.wheel(0, -120))
          const { drawn, from, to } = yield* Effect.promise(() => watched.evaluate(each => each.rest))
          yield* Console.log(`a turn of the wheel in a jump: ${JSON.stringify({ drawn, from, to })}`)
          assert.isDefined(from, 'the message was drawn when the wheel turned')
          assert.isAtMost(Math.abs((to ?? 0) - (from ?? 0) - 120), 2, 'the text moved by the 120 px of the wheel')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      240_000,
    )

    it.effect(
      'scrolls back over every message read before, down and up again, while the server gives no answer',
      () =>
        Effect.gen(function* () {
          const { page, link, pageErrors } = yield* opened
          const far = messages - 480
          yield* scrolledTo(page, far, -1)
          yield* greyGone(page)
          link.pages = 'hold'
          const down = yield* scrolledTo(page, messages, 1)
          const up = yield* scrolledTo(page, far, -1)
          yield* Console.log(`over kept messages: ${JSON.stringify({ down, up })}`)
          assert.deepStrictEqual({ down: down.bare, up: up.bare }, { down: 0, up: 0 }, 'a message stays in view on every frame')
          assert.isAbove(down.letGo, 0, 'the newest messages were let go on the way up')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      240_000,
    )

    it.effect(
      'says why older messages do not come, and reads them once they can be read, pressed or not',
      () =>
        Effect.gen(function* () {
          const { page, link, pageErrors } = yield* opened
          const line = page.locator('[data-part="timeline-page-late"]')
          for (const { trouble, press } of [
            { trouble: 'refuse', press: false },
            { trouble: 'hold', press: true },
          ] as const) {
            link.pages = trouble
            yield* intoGrey(page)
            yield* Effect.promise(() => line.waitFor({ state: 'visible', timeout: 30_000 }))
            yield* Console.log(`${trouble}: ${yield* Effect.promise(() => line.innerText())}`)
            link.pages = 'pass'
            if (press) yield* Effect.promise(() => line.getByRole('button', { name: 'Retry' }).click())
            yield* greyGone(page)
            yield* Effect.promise(() => line.waitFor({ state: 'detached', timeout: 20_000 }))
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      240_000,
    )

    it.effect(
      'says it on a phone too, with a Retry a thumb can press',
      () =>
        Effect.gen(function* () {
          const { page, link, paths, pageErrors } = yield* openedOn(phone)
          const line = page.locator('[data-part="timeline-page-late"]')
          link.pages = 'refuse'
          yield* intoGrey(page)
          yield* Effect.promise(() => line.waitFor({ state: 'visible', timeout: 30_000 }))
          const sizes = yield* Effect.promise(() =>
            line.evaluate(line => {
              const button = line.querySelector('button')?.getBoundingClientRect()
              const own = line.getBoundingClientRect()
              return { width: button?.width ?? 0, height: button?.height ?? 0, left: own.left, right: own.right, screen: window.innerWidth }
            }),
          )
          yield* paths.shoot(page, 'reading-kept-phone-older-messages-late.png')
          assert.isAtLeast(sizes.height, 44, 'Retry is as tall as a thumb needs')
          assert.isAtLeast(sizes.width, 44, 'and as wide')
          assert.isTrue(sizes.left >= 0 && sizes.right <= sizes.screen, `the line fits the screen: ${JSON.stringify(sizes)}`)
          link.pages = 'pass'
          yield* Effect.promise(() => line.getByRole('button', { name: 'Retry' }).click())
          yield* greyGone(page)
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      240_000,
    )

    it.effect(
      'says why the messages of a thread do not come when it opens, and reads them once they can be read, pressed or not',
      () =>
        Effect.gen(function* () {
          const { page, link, paths, pageErrors } = yield* openedOn(phone)
          const line = page.locator('[id^="thread-watch-failed"]')
          for (const press of [true, false]) {
            link.watchRefused = true
            yield* Effect.promise(() => page.reload())
            yield* Effect.promise(() => line.waitFor({ state: 'visible', timeout: 30_000 }))
            const said = yield* Effect.promise(() => line.innerText())
            yield* Console.log(`watch refused: ${said}`)
            assert.include(said, 'Trying again by itself.')
            if (press) {
              const box = yield* Effect.promise(() => line.getByRole('button', { name: 'Retry' }).boundingBox())
              yield* paths.shoot(page, 'reading-kept-phone-messages-failed.png')
              assert.isAtLeast(box?.height ?? 0, 44, 'Retry is as tall as a thumb needs')
              assert.isAtLeast(box?.width ?? 0, 44, 'and as wide')
            }
            link.watchRefused = false
            if (press) yield* Effect.promise(() => line.getByRole('button', { name: 'Retry' }).click())
            // Without a press the page waits its own time before it asks again: 8 s after the first failure.
            yield* Effect.promise(() => line.waitFor({ state: 'detached', timeout: 30_000 }))
            yield* seeVisible(page, `#messages [data-message-id]:has-text("Row ${messages}.")`, 20_000)
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium, imports the thread and waits out one failed watch.
      240_000,
    )
  })
})
