import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Console, Effect, Schedule, Schema } from 'effect'
import { openSession, platform, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'
import { windowLimit } from '../src/ui/message-window.ts'

/**
 * The turn rail covers the whole thread (owner, 2026-12-22: "it doesnt seem to show everything thats available so i cant rly
 * jump from 12h to 1h du matin easily"). The rail used to be built from the messages the page had loaded, so a thread
 * longer than one page showed marks for its newest turns only. It is built from `threads.turns` now, one light row per
 * turn of the whole thread, and a press on a turn the page has not loaded reads the page around it and lands on it.
 *
 * A thread of `turns` turns across two days: each turn a person's question and an answer, twelve minutes apart.
 */

const artifacts = `${import.meta.dirname}/../artifacts`

const turns = 200
const gap = 12 * 60_000

const human = { id: 'local', kind: 'human', installation: null } as const
const agent = { id: 'agent', kind: 'agent', installation: null } as const

/** A `threads.export` document of `turns` turns: each one is a person's question and an answer, `gap` apart. */
const exported = (now: number, { turns, gap }: { readonly turns: number; readonly gap: number }) => {
  const start = now - turns * gap
  const message = (turn: number, author: typeof human | typeof agent, text: string) => ({
    id: `${author.id}${turn}`,
    thread: 'two-days',
    seq: turn * 2 + (author === human ? 1 : 2),
    parts: [{ _tag: 'Text', text }],
    author,
    onBehalfOf: null,
    correlationId: `${author.id}${turn}`,
    at: start + turn * gap + (author === human ? 0 : 1000),
  })
  return {
    format: 'notrecode.threads.export',
    version: 1,
    exportedAt: now,
    thread: {
      id: 'two-days',
      title: 'Two days of turns',
      project: null,
      createdBy: human,
      createdAt: start,
      updatedAt: now,
      archivedAt: null,
      forkedFrom: null,
      importedFrom: null,
    },
    messages: Array.from({ length: turns }, (_, turn) => [
      message(turn, human, `Question ${turn + 1}: does the rail hold the whole thread?`),
      message(turn, agent, `Answer ${turn + 1}: it does, from the first turn to the last.`),
    ]).flat(),
  }
}

const Imported = Schema.Struct({ id: Schema.String })

/** What the rail drew: one mark per time group, with the day each group falls on. */
interface RailReading {
  readonly marks: number
  readonly days: ReadonlyArray<string>
  /** The first turn's own seq, and whether the rail drew it while the page holds only its newest page. */
  readonly first: boolean
}

const readRail = (page: Page) =>
  Effect.promise(() =>
    page.evaluate((): RailReading => {
      const marks = [...document.querySelectorAll<HTMLElement>('[data-part="turn-rail"] [data-turn-seq]')]
      return {
        marks: marks.length,
        days: [...new Set(marks.map(mark => mark.dataset['turnDay'] ?? ''))],
        first: marks.some(mark => mark.dataset['turnSeq'] === '1'),
      }
    }),
  )

/** Where the row holding `text` sits in the transcript's pane, and where it sits a frame later. */
const landed = (page: Page, text: string) =>
  Effect.promise(() =>
    page.evaluate(async words => {
      const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
      if (scroller === null) return null
      const row = [...scroller.querySelectorAll<HTMLElement>('[data-turn="user"]')].find(each => each.textContent?.includes(words))
      if (row === undefined) return null
      /** The pane's height, and the row's offset in it: what "in view" means for the assertion. */
      const sliver = () => {
        const pane = scroller.getBoundingClientRect()
        const box = row.getBoundingClientRect()
        return { top: Math.round(box.top - pane.top), height: Math.round(pane.height) }
      }
      // The jump lands the row and the rows around it mount a frame or two later: settle on frames, not on a clock, and
      // only once the row has held its place for six of them.
      let held = 0
      let last = Number.NaN
      for (let attempt = 0; attempt < 180; attempt += 1) {
        await frame()
        const box = sliver()
        held = box.top >= 0 && box.top < box.height && Math.abs(box.top - last) <= 1 ? held + 1 : 0
        last = box.top
        if (held >= 6) break
      }
      const first = sliver()
      await frame()
      await frame()
      return { first, after: sliver() }
    }, text),
  )

const TurnsRead = Schema.Struct({ missingBefore: Schema.optionalKey(Schema.Number) })

/** A long thread: fifty hours of turns two minutes apart. Its newest turns alone draw finer marks than the whole of it. */
const long = { turns: 1500, gap: 2 * 60_000 }
/** Where the first turn list the page gets begins: the server answers with the newest turns while it works the others out. */
const cut = 2279

/** An answer to `threads.turns`, wherever a socket message's envelope puts it. */
const isTurnList = Schema.is(Schema.Struct({ thread: Schema.Unknown, turns: Schema.Array(Schema.Struct({ seq: Schema.Number })) }))

/** The page's first turn list lacks the turns before `cut`; the whole one waits until `arrive`. */
const latePast = (page: Page) =>
  Effect.promise(async () => {
    const held: Array<() => void> = []
    let first = true
    await page.routeWebSocket(
      () => true,
      ws => {
        const server = ws.connectToServer()
        if (ws.protocols().includes('vite-hmr')) return
        server.onMessage(message => {
          const text = message.toString()
          if (!text.includes('"turns":[')) return ws.send(message)
          let lists = 0
          const shortened = JSON.stringify(
            JSON.parse(text, (_key, value) => {
              if (!isTurnList(value)) return value
              lists += 1
              return { ...value, turns: value.turns.filter((turn: { readonly seq: number }) => turn.seq >= cut), missingBefore: cut }
            }),
          )
          if (lists === 0) return ws.send(message)
          if (!first) return void held.push(() => ws.send(message))
          first = false
          ws.send(shortened)
        })
      },
    )
    return {
      /** The page asked again and its whole list is on the way. */
      waiting: Effect.suspend(() => (held.length > 0 ? Effect.void : Effect.fail('no second list yet'))).pipe(
        Effect.retry(Schedule.spaced('50 millis')),
        Effect.timeout('20 seconds'),
      ),
      arrive: Effect.sync(() => {
        for (const send of held.splice(0)) send()
      }),
    }
  })

/** A few drawn frames: what a list needs to reach the marks, and short of what makes a held finger a long press. */
const frames = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(async () => {
      for (let index = 0; index < 6; index += 1) await new Promise(resolve => requestAnimationFrame(resolve))
    }),
  )

const seqs = (page: Page) =>
  Effect.promise(() => page.locator('[data-part="turn-rail"] [data-turn-seq]').evaluateAll(marks => marks.map(mark => mark.getAttribute('data-turn-seq'))))

/** The mark in the middle of the rail on screen: where it is, and the turn it and its card name. */
const middleMark = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const track = document.querySelector('[data-part="turn-rail"] [data-turn-seq]')?.parentElement?.getBoundingClientRect()
      if (track === undefined) throw new Error('the rail draws no marks')
      const at = { x: track.left + track.width / 2, y: (Math.max(track.top, 0) + Math.min(track.bottom, innerHeight)) / 2 }
      const marks = [...document.querySelectorAll<HTMLElement>('[data-part="turn-rail"] [data-turn-seq]')]
      const off = (mark: HTMLElement) => {
        const box = mark.getBoundingClientRect()
        return Math.abs(box.top + box.height / 2 - at.y)
      }
      const mark = marks.reduce((near, each) => (off(each) < off(near) ? each : near))
      const box = mark.getBoundingClientRect()
      return { x: at.x, y: box.top + box.height / 2, seq: Number(mark.dataset['turnSeq']) }
    }),
  )

/** The turn the mark at a point stands for now, and what its card says. */
const markAt = (page: Page, { x, y }: { readonly x: number; readonly y: number }) =>
  Effect.promise(() =>
    page.evaluate(
      at => {
        const mark = document.elementFromPoint(at.x, at.y)?.closest<HTMLElement>('[data-turn-seq]')
        return {
          seq: Number(mark?.dataset['turnSeq'] ?? 0),
          card: /Question \d+:/u.exec(mark?.querySelector('[data-part="turn-card"]')?.textContent ?? '')?.[0],
        }
      },
      { x, y },
    ),
  )

const lateHands = [
  { hand: 'mouse', viewport: { name: 'desktop', width: 1280, height: 800 } satisfies Viewport },
  { hand: 'keyboard', viewport: { name: 'desktop', width: 1280, height: 800 } satisfies Viewport },
  { hand: 'finger', viewport: { name: 'phone', width: 390, height: 844, touch: true } satisfies Viewport },
] as const

describe('web: the turn rail over the whole thread', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a thread longer than its loaded page shows every one of its turns, and a press on an old one lands on it',
      () =>
        Effect.gen(function* () {
          const { paths, openAt, pageErrors, invoke } = yield* openSession('[]', { artifacts })
          const imported = Schema.decodeUnknownSync(Imported)(
            yield* invoke('threads.import', { document: exported(Date.UTC(2026, 11, 21, 9, 30), { turns, gap }), asNew: true }),
          )
          // Explicitly enable the rail so the phone viewport tests the rail too (phone defaults to the Messages list).
          yield* invoke('config.set', { key: 'web.threadMarks', value: 'rail' })
          for (const viewport of [
            { name: 'desktop', width: 1280, height: 800 } satisfies Viewport,
            { name: 'phone', width: 390, height: 844, touch: true } satisfies Viewport,
          ]) {
            // The link the thread's Copy link writes: a first load carrying the thread, so no reload can drop it.
            const page = yield* openAt(viewport, `/?panel=p1&view=thread&thread=${encodeURIComponent(imported.id)}`)
            yield* seeVisible(page, `#messages [data-turn="agent"]:has-text("Answer ${turns}:")`, 20_000)
            // The thread's first turn, which the page has not loaded: the rail's read covers it.
            yield* seeVisible(page, '[data-part="turn-rail"] [data-turn-seq="1"]', 20_000)

            const rail = yield* readRail(page)
            // The numbers, for the change's description: what the rail drew on this host and browser.
            yield* Console.log(`rail ${viewport.name}: ${JSON.stringify(rail)}`)
            // The page holds its newest page of messages only, and the thread is forty hours long.
            assert.isTrue(rail.first, 'the rail holds the thread’s first turn, which the page has not loaded')
            assert.isAtLeast(rail.marks, 2, 'the rail drew its time groups')
            assert.isAtLeast(rail.days.length, 2, `the rail spans the thread's two days (drew ${rail.days.join(', ')})`)

            // A mark of several turns names the time it covers inside its card, two days and two times included.
            if (viewport.name === 'desktop') {
              const mark = page.locator('[data-part="turn-rail"] [data-turn-seq="1"]')
              yield* Effect.promise(() => mark.hover())
              const card = mark.locator('[data-part="turn-card"]')
              yield* Effect.promise(() => card.waitFor({ state: 'visible' }))
              assert.match(yield* Effect.promise(() => card.innerText()), /\d+ turns · .*\d+:\d\d.*–.*\d+:\d\d/u)
              const out = yield* Effect.promise(() =>
                card.evaluate(box => {
                  const right = box.getBoundingClientRect().right
                  return [...box.querySelectorAll('span')].filter(each => each.getBoundingClientRect().right > right).map(each => each.textContent)
                }),
              )
              assert.deepStrictEqual(out, [], 'the card holds its own words')
              yield* paths.shoot(page, 'turn-rail/range-card-desktop.png')
            }

            // A press on the oldest group: the page reads the messages around it and lands on the turn.
            yield* Effect.promise(() => page.locator('[data-part="turn-rail"] [data-turn-seq="1"]').click())
            yield* seeVisible(page, '#messages [data-turn="user"]:has-text("Question 1:")', 20_000)
            const landing = yield* landed(page, 'Question 1:')
            assert.notStrictEqual(landing, null, 'the pressed turn is drawn')
            if (landing === null) return
            assert.isAtLeast(landing.first.top, 0, `the turn landed in the pane (top ${String(landing.first.top)})`)
            assert.isBelow(landing.first.top, landing.first.height, `the turn landed in view (top ${String(landing.first.top)})`)
            // The jump reads the page around the turn and draws it, instead of every row between it and the newest message:
            // the whole thread is 400 rows, and the page keeps at most `windowLimit` of them.
            const drawn = yield* Effect.promise(() => page.locator('#messages [data-turn]').count())
            yield* Console.log(`rail ${viewport.name}: landed after ${String(drawn)} drawn rows`)
            assert.isAtMost(drawn, windowLimit, `the jump drew ${String(drawn)} rows for a thread of ${String(turns * 2)}`)
            // No jump afterwards: two frames later the row sits where the press put it.
            assert.isAtMost(Math.abs(landing.after.top - landing.first.top), 1, 'the view stays where the jump landed it')

            // The rail marks the turn the press opened, in its own track, and the track ends above the buttons on the message box.
            yield* seeVisible(page, '[data-part="turn-rail"] [data-turn-seq="1"][data-current]', 5_000)
            const place = yield* Effect.promise(() =>
              page.evaluate(() => {
                const mark = document.querySelector('[data-part="turn-rail"] [data-current]')
                const track = mark?.parentElement?.getBoundingClientRect()
                const box = mark?.getBoundingClientRect()
                const edge = document.querySelector('[data-part="jumps"]')?.getBoundingClientRect()
                if (track === undefined || box === undefined || edge === undefined) throw new Error('the rail or the buttons are missing')
                return {
                  above: Math.round(track.top - box.top),
                  below: Math.round(box.bottom - track.bottom),
                  overButtons: Math.round(track.bottom - edge.top),
                }
              }),
            )
            yield* Console.log(`rail ${viewport.name}: ${JSON.stringify(place)}`)
            assert.isAtMost(place.above, 1, 'the marked turn is not above its track')
            assert.isAtMost(place.below, 1, 'the marked turn is not below its track')
            if (viewport.name === 'phone') assert.isAtMost(place.overButtons, 0, 'the marks end above the buttons')

            yield* paths.shoot(page, `turn-rail/rail-${viewport.name}.png`)
            assert.deepStrictEqual(pageErrors, [], 'no page errors')
            yield* Effect.promise(() => page.close())
          }
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium, imports a 400-message thread over two days, then lands on its first turn.
      240_000,
    )

    // The rail picks how many turns a mark holds from the turns it has, so the older half arriving redrew every mark under
    // the pointer: a press on the mark of row 2,611 opened row 1,381 (2026-12-25).
    it.effect(
      'a press during the late arrival of older turns opens the turn its mark showed, and the marks regroup once the hand is gone',
      () =>
        Effect.gen(function* () {
          const { openAt, pageErrors, invoke } = yield* openSession('[]', { artifacts })
          const imported = Schema.decodeUnknownSync(Imported)(
            yield* invoke('threads.import', { document: exported(Date.UTC(2026, 11, 21, 9, 30), long), asNew: true }),
          )
          // The server has every turn, so the only list that lacks some is the one this test cuts.
          yield* invoke('threads.turns', { thread: imported.id }).pipe(
            Effect.map(Schema.decodeUnknownSync(TurnsRead)),
            Effect.filterOrFail(
              read => read.missingBefore === undefined,
              () => 'older turns are still being added',
            ),
            Effect.retry(Schedule.spaced('200 millis')),
            Effect.timeout('60 seconds'),
          )
          yield* invoke('config.set', { key: 'web.threadMarks', value: 'rail' })
          const failures: Array<string> = []
          for (const { hand, viewport } of lateHands) {
            const page = yield* openAt(viewport, '/')
            const past = yield* latePast(page)
            yield* Effect.promise(() => page.goto(new URL(`/?panel=p1&view=thread&thread=${encodeURIComponent(imported.id)}`, page.url()).href))
            yield* seeVisible(page, `#messages [data-turn="agent"]:has-text("Answer ${long.turns}:")`, 30_000)
            yield* seeVisible(page, `[data-part="turn-rail"] [data-turn-seq="${cut}"]`, 20_000)
            yield* past.waiting

            const drawn = yield* seqs(page)
            const cdp = yield* Effect.promise(() => page.context().newCDPSession(page))
            let mark = yield* middleMark(page)
            if (hand === 'mouse') yield* Effect.promise(() => page.mouse.move(mark.x, mark.y))
            if (hand === 'finger')
              yield* Effect.promise(() => cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: mark.x, y: mark.y }] }))
            if (hand === 'keyboard') {
              yield* Effect.promise(() => page.locator('[data-part="turn-rail"] [data-turn-seq][tabindex="0"]').focus())
              for (let step = 0; step < 5; step += 1) yield* Effect.promise(() => page.keyboard.press('ArrowUp'))
              mark = yield* Effect.promise(() =>
                page.evaluate(() => {
                  const box = document.activeElement?.getBoundingClientRect()
                  if (box === undefined || !(document.activeElement instanceof HTMLElement)) throw new Error('no mark has the focus')
                  return { x: box.left + box.width / 2, y: box.top + box.height / 2, seq: Number(document.activeElement.dataset['turnSeq']) }
                }),
              )
            }
            const shown = yield* markAt(page, mark)
            const question = `Question ${String((mark.seq + 1) / 2)}:`
            assert.deepStrictEqual(shown, { seq: mark.seq, card: question }, `${hand}: the mark and its card name one turn`)

            yield* past.arrive
            yield* frames(page)
            const during = yield* seqs(page)
            const still = yield* markAt(page, mark)
            if (hand === 'mouse') yield* Effect.promise(() => page.mouse.click(mark.x, mark.y))
            if (hand === 'keyboard') yield* Effect.promise(() => page.keyboard.press('Enter'))
            if (hand === 'finger') yield* Effect.promise(() => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }))
            // The turn is not on the page yet: the press reads the messages around it first.
            const landing = yield* seeVisible(page, `#messages [data-turn="user"]:has-text("${question}")`, 20_000).pipe(
              Effect.andThen(landed(page, question)),
              Effect.catchCause(() => Effect.succeed(null)),
            )
            yield* Console.log(`late ${hand}: showed ${String(shown.seq)}, after the arrival ${String(still.seq)}, landed ${JSON.stringify(landing)}`)

            // Every hand is tried before the test ends: one red names them all.
            if (during.join() !== drawn.join()) failures.push(`${hand}: the marks changed, ${drawn.length} to ${during.length}`)
            if (still.seq !== mark.seq || still.card !== question)
              failures.push(`${hand}: the mark of row ${mark.seq} became the mark of row ${still.seq} (card ${String(still.card)})`)
            if (landing === null || landing.after.top < 0 || landing.after.top >= landing.after.height)
              failures.push(`${hand}: the press did not land on ${question}`)

            // The hand leaves: the rail draws the whole thread.
            if (hand === 'mouse') yield* Effect.promise(() => page.mouse.move(viewport.width / 3, viewport.height / 2))
            if (hand === 'keyboard') yield* Effect.promise(() => page.locator('#message-draft').focus())
            yield* seeVisible(page, '[data-part="turn-rail"] [data-turn-seq="1"]', 10_000)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(failures, [])
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium, imports a 3,000-message thread, then opens it three times.
      240_000,
    )
  })
})
