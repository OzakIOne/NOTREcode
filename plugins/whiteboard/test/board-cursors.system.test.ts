import { assert, describe, it } from '@effect/vitest'
import { desktop, phone, platform, servedSession, shootInto } from '@notrecode/web-plugin/testing'
import type { Page } from '@playwright/test'
import { Deferred, Effect, Option, Path, Schedule, Schema } from 'effect'

const Created = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))
const Read = Schema.fromJsonString(Schema.Struct({ scene: Schema.Struct({ elements: Schema.Array(Schema.Struct({ type: Schema.String })) }) }))
const rectanglesIn = (text: string) => Schema.decodeUnknownSync(Read)(text).scene.elements.filter(element => element.type === 'rectangle').length

/**
 * Two people of one thread open its board: what one points at and selects shows on the other's screen, with their name
 * and colour, and the shape one draws is on the other's board, on a desktop and on a phone. Each person is drawn once,
 * at the view they used last, so a second device never doubles a cursor. A real `notre serve`, presence on with its
 * default: people show where they are. Pictures under `plugins/whiteboard/artifacts/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const waitFor = (page: Page, selector: string, state: 'visible' | 'attached' = 'visible') =>
  Effect.promise(() => page.locator(selector).first().waitFor({ state, timeout: 60_000 }))

const openBoard = (page: Page, link: string) =>
  Effect.gen(function* () {
    yield* Effect.promise(() => page.goto(link))
    // A phone draws the connection dot in the Search screen's App group, parked while that screen is shut: there, not visible.
    yield* waitFor(page, '#connection[data-status="connected"]', 'attached')
    yield* Effect.promise(() => page.goto(new URL('/?view=whiteboard', link).href))
    yield* waitFor(page, '[data-board-action="open"]')
    yield* Effect.promise(() => page.locator('[data-board-action="open"]').first().click())
    yield* waitFor(page, '[data-board-canvas] canvas')
  })

/**
 * Every frame this page hears, taken before it opens the board: a page is told where somebody else is only in the frame
 * that carries it, so the test marks the frames it already has and reads what came after the mark.
 */
const framesHeard = (page: Page) => {
  const heard: Array<string> = []
  page.on('websocket', socket => socket.on('framereceived', frame => heard.push(String(frame.payload))))

  return heard
}

/** Where somebody else is, as the board's presence feed says it: who came, or one view that moved, with their point. */
const anotherPlace = (text: string) => (text.includes('"_tag":"People"') || text.includes('"_tag":"Moved"')) && text.includes('"point"')

/** A shape of the board as it reaches a page: the frame that carries the one somebody else drew. */
const aDrawnShape = (text: string) => text.includes('"type":"rectangle"')

/**
 * Waits until this page heard, after `mark`, every frame the tests ask for, then lets two frames of paint pass and the
 * cursors come to rest: a cursor eases in over a tenth of a second, so the picture is of what presence said, where the
 * canvas drew it, and never of a board still catching up.
 */
const heardAfter = (options: {
  readonly page: Page
  readonly heard: ReadonlyArray<string>
  readonly mark: number
  readonly step: string
  readonly tests: ReadonlyArray<(text: string) => boolean>
}) =>
  Effect.gen(function* () {
    for (const test of options.tests) {
      const there = Effect.sync(() => options.heard.slice(options.mark).some(test))
      const reached = yield* there.pipe(
        Effect.repeat({ until: (found: boolean) => found, schedule: Schedule.spaced('100 millis') }),
        Effect.timeoutOption('60 seconds'),
      )
      if (Option.isNone(reached)) return yield* Effect.die(new Error(`${options.step}: the page never heard it`))
    }
    yield* Effect.promise(() => options.page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))))
    yield* Effect.promise(() => options.page.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => undefined)))))
  })

/** A rectangle drawn at `across` of the board's width and `down` of its height, in the empty part a person picks. */
const drawBox = (page: Page, across: number, down: number) =>
  Effect.gen(function* () {
    yield* Effect.promise(() => page.locator('[data-board-canvas] [data-testid="toolbar-rectangle"]').first().click())
    const box = yield* Effect.promise(() => page.locator('[data-board-canvas]').boundingBox())
    assert.isNotNull(box)
    const [x, y] = [box.x + box.width * across, box.y + box.height * down]
    yield* Effect.promise(async () => {
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + 90, y + 40, { steps: 4 })
      await page.mouse.up()
    })
  })

/**
 * How the name's pill reads on the white a board starts on: the contrast a person needs to see whose cursor it is, in the
 * colour the board draws, not the pale one the editor painted by itself before it.
 */
const onWhite = (page: Page) =>
  Effect.promise(() =>
    page
      .locator('[data-board-cursor] .board-cursor-name')
      .first()
      .evaluate(name => {
        const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
        if (probe === null) return 0
        probe.fillStyle = getComputedStyle(name).backgroundColor
        probe.fillRect(0, 0, 1, 1)
        const [red = 0, green = 0, blue = 0] = probe.getImageData(0, 0, 1, 1).data
        const channel = (value: number) => {
          const at = value / 255
          return at <= 0.03928 ? at / 12.92 : ((at + 0.055) / 1.055) ** 2.4
        }
        return 1.05 / (0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue) + 0.05)
      }),
  )

describe('web: the people on a shared board', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'shows where the other person points and what they selected, and the shape they draw, at 1280 and 390 px',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const shoot = shootInto({ directory: path.resolve(import.meta.dirname, '..', 'artifacts') })
          const { call, loginLink, open, pageErrors } = yield* servedSession({
            guests: ['mate'],
            // Presence comes on once the installation has people; this scratch one is turned on by hand.
            plugins: {
              whiteboard: { enabled: true, config: {} },
              'shared-panels': { enabled: true, config: {} },
              presence: { enabled: true, config: {} },
            },
          })
          yield* call('owner', 'participants.set', { name: 'Sam' })
          yield* call('mate', 'participants.set', { name: 'Lee' })
          // The board belongs to a thread shared with Lee: both may draw on it.
          const thread = Schema.decodeUnknownSync(Created)(yield* call('owner', 'threads.create', { title: 'Login' })).id
          yield* call('owner', 'threads.share', { thread, with: 'mate' })
          const board = Schema.decodeUnknownSync(Created)(
            yield* call('owner', 'whiteboard.create', {
              thread,
              title: 'Login flow',
              shapes: [
                { kind: 'rectangle', id: 'client', text: 'Client' },
                { kind: 'rectangle', id: 'server', text: 'Server' },
                { kind: 'arrow', from: 'client', to: 'server' },
              ],
            }),
          )
          /** Waits until the board holds `count` rectangles: the shape somebody drew reached the board everybody reads. */
          const stored = (count: number) =>
            call('owner', 'whiteboard.read', { boardId: board.id }).pipe(
              Effect.map(rectanglesIn),
              Effect.repeat({ until: (shown: number) => shown === count, schedule: Schedule.spaced('100 millis') }),
              Effect.timeout('15 seconds'),
            )

          const samDesktop = yield* open(desktop, 'sam desktop')
          const heardSam = framesHeard(samDesktop)
          yield* openBoard(samDesktop, yield* loginLink('owner'))

          const lee = yield* open(desktop, 'lee desktop')
          const heardLee = framesHeard(lee)
          yield* openBoard(lee, yield* loginLink('mate'))
          // Lee selects the server box and rests the pointer next to it. The canvas draws its text, so it is found by
          // place: the board is fitted the same way on every 1280 px screen, the server box on the right.
          const at = { x: 1090, y: 460 }
          yield* Effect.promise(() => lee.mouse.click(at.x, at.y))
          yield* Effect.promise(() => lee.mouse.move(at.x + 60, at.y + 50, { steps: 8 }))

          // Sam's editor lists Lee among the people here: a face with the initial, the full name on the cursor.
          yield* waitFor(samDesktop, '.UserList__collaborator')
          assert.strictEqual(yield* Effect.promise(() => samDesktop.locator('.UserList .Avatar').first().innerText()), 'L')
          // The cursor and the name beside it are the board's own, in the palette's colour, which reads on white.
          yield* waitFor(samDesktop, '[data-board-cursor] .board-cursor-name')
          assert.strictEqual(yield* Effect.promise(() => samDesktop.locator('[data-board-cursor] .board-cursor-name').first().innerText()), 'Lee')
          assert.isAtLeast(yield* onWhite(samDesktop), 3, 'the name reads on white')
          yield* shoot(samDesktop, 'wb-cursors-desktop.png')

          // A phone's editor has no list of faces: it is shot once the server told it where Lee is and it drew that.
          const samPhone = yield* open(phone, 'sam phone')
          const heardSamPhone = framesHeard(samPhone)
          const placed = yield* Deferred.make<void>()
          samPhone.on('websocket', socket =>
            socket.on('framereceived', frame => {
              const text = String(frame.payload)
              if (anotherPlace(text)) Deferred.doneUnsafe(placed, Effect.void)
            }),
          )
          yield* openBoard(samPhone, yield* loginLink('owner'))
          yield* Deferred.await(placed).pipe(Effect.timeout('60 seconds'))
          yield* Effect.promise(() => samPhone.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))))
          yield* shoot(samPhone, 'wb-cursors-phone.png')

          // Drawing together on two desktops: Sam points at the board and Lee draws a rectangle on it, so each picture
          // holds the other person's one cursor with their name, the faces here, and the shape as it landed. Sam's point
          // is on the board's own surface, beside the shape, not up in the empty strip under the toolbar.
          const leeMark = heardLee.length
          yield* Effect.promise(() => samDesktop.mouse.move(560, 620, { steps: 8 }))
          yield* heardAfter({ page: lee, heard: heardLee, mark: leeMark, step: 'wb-together-one-desktop', tests: [anotherPlace] })
          const samMark = heardSam.length
          yield* drawBox(lee, 0.45, 0.72)
          yield* stored(3)
          yield* heardAfter({ page: samDesktop, heard: heardSam, mark: samMark, step: 'wb-together-two-desktop', tests: [anotherPlace, aDrawnShape] })
          yield* shoot(lee, 'wb-together-one-desktop.png')
          yield* shoot(samDesktop, 'wb-together-two-desktop.png')

          // The same on two phones: Sam's phone points, Lee's phone draws, and each picture shows the other person once.
          const leePhone = yield* open(phone, 'lee phone')
          const heardLeePhone = framesHeard(leePhone)
          yield* Effect.promise(() => samPhone.mouse.move(150, 420, { steps: 8 }))
          yield* openBoard(leePhone, yield* loginLink('mate'))
          yield* heardAfter({ page: leePhone, heard: heardLeePhone, mark: 0, step: 'wb-together-one-phone', tests: [anotherPlace] })
          const phoneMark = heardSamPhone.length
          yield* drawBox(leePhone, 0.5, 0.68)
          yield* stored(4)
          yield* heardAfter({ page: samPhone, heard: heardSamPhone, mark: phoneMark, step: 'wb-together-two-phone', tests: [anotherPlace, aDrawnShape] })
          yield* shoot(leePhone, 'wb-together-one-phone.png')
          yield* shoot(samPhone, 'wb-together-two-phone.png')

          assert.deepStrictEqual([...pageErrors], [])
        }),
      300_000,
    )
  })
})
