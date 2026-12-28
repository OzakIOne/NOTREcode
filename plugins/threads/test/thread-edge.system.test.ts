import { expect, type Page } from '@playwright/test'
import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { fill, openSession, platform, press, seeGone, seeText, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * The buttons on the composer's top edge (plans/work/web-thread-ux.md RM-6) in a real browser: a reader back in the
 * messages reads how many are below and what needs them, over the message box and never over it, and the way back ends at the
 * newest message, which the buttons cover no word of. They float: the messages run on behind them, and between two of them
 * a press and the wheel are the messages'.
 *
 * With every button there at once they stay whole and apart, down to a 360 px pane. The number on "Needs you" is the one the
 * thread's line says, for one question, for seven and after an answer.
 *
 * `NOTRECODE_SCREENSHOTS=1` writes `plugins/threads/artifacts/thread-edge/{desktop,phone}-01-new-and-needs.png`,
 * `-02-all-five.png`, `-04-dark.png` and `desktop-03-narrow-pane.png`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const longAnswer = ['Here is the plan.', ...Array.from({ length: 40 }, (_, line) => `\n\nStep ${line + 1}: read the file, change it, then run its check.`)]

const script = JSON.stringify([{ text: longAnswer }, ...Array.from({ length: 8 }, () => ({ text: ['The check is green.'] }))])

const edge = '[data-part="thread-edge"]'
const own = '[data-part="thread-own"]'

/** The row's buttons as drawn, from left to right, with what is wrong with them: cut words, one over another, off the row, over the message box, or not floating over the messages. */
const drawnRow = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const jumps = document.querySelector('[data-part="jumps"]')
      const card = document.querySelector('[data-part="composer-card"]')?.getBoundingClientRect()
      const transcript = document.querySelector('[id^="thread-scroll"]')?.getBoundingClientRect()
      if (jumps === null || card === undefined || transcript === undefined) throw new Error('the row, the message box or the messages are missing')
      const place = jumps.getBoundingClientRect()
      const seeThrough = (element: Element) => /^(?:transparent|rgba\(.*, 0(?:\.\d+)?\)|.* \/ 0(?:\.\d+)?\))$/u.test(getComputedStyle(element).backgroundColor)
      const grounds = [jumps, ...jumps.querySelectorAll('[data-part="thread-edge"]')].filter(each => !seeThrough(each)).length
      const buttons = [...jumps.querySelectorAll('button')]
        .filter(button => button.getClientRects().length > 0)
        .map(button => {
          const { left, right, top, bottom, width, height } = button.getBoundingClientRect()
          // A phone's way down and its messages are circles without a word.
          const round =
            getComputedStyle(button).borderTopLeftRadius === '9999px' || Number.parseFloat(getComputedStyle(button).borderTopLeftRadius) >= height / 2
          const word = [...button.querySelectorAll('[data-word]')].find(each => each.getClientRects().length > 0)
          const line = word?.parentElement
          const count = button.querySelector('[data-part="needs-count"]')
          const at = count?.getBoundingClientRect()
          const overlaps = (other: DOMRect | undefined) =>
            at !== undefined &&
            other !== undefined &&
            at.left < other.right - 0.5 &&
            other.left < at.right - 0.5 &&
            at.top < other.bottom - 3 &&
            other.top < at.bottom - 3
          return {
            count: at === undefined || at.width === 0 ? '' : (count?.textContent ?? ''),
            countAstray:
              at !== undefined &&
              at.width > 0 &&
              (at.left < left ||
                at.right > right ||
                at.top < top ||
                at.bottom > bottom ||
                overlaps(word?.getBoundingClientRect()) ||
                overlaps(button.querySelector('[aria-hidden]')?.getBoundingClientRect())),
            name: button.getAttribute('aria-label') ?? '',
            word: word?.textContent ?? '',
            round,
            cut: !round && (line === null || line === undefined || line.scrollWidth > line.clientWidth + 1),
            // How far a finger's target reaches, whatever is drawn of it.
            target: [-21, 21].every(
              by =>
                button.contains(document.elementFromPoint((left + right) / 2 + by, (top + bottom) / 2)) &&
                button.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2 + by)),
            ),
            solid: !seeThrough(button),
            edge:
              button.matches(':focus-visible') || getComputedStyle(button).outlineStyle === 'none'
                ? 0
                : Number.parseFloat(getComputedStyle(button).outlineWidth),
            hit: button.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2)),
            left,
            right,
            top,
            bottom,
            width,
            height,
          }
        })
        .toSorted((one, other) => one.left - other.left)
      const messagesAt = (x: number, y: number) => document.elementFromPoint(x, y)?.closest('[id^="thread-scroll"]') !== null
      const wrong = buttons.flatMap((button, index) => {
        const next = buttons[index + 1]
        return [
          button.word === '' && !button.round && `${button.name} has no word`,
          button.cut && `${button.name} is cut`,
          button.countAstray && `${button.name} has its number over something or outside`,
          !button.hit && `${button.name} is under something`,
          (button.left < place.left - 1 || button.right > place.right + 1) && `${button.name} leaves the row`,
          button.bottom > card.top + 1 && `${button.name} covers the message box`,
          // The message box's focus ring takes the 4 px above it.
          button.edge > 0 && button.bottom + button.edge > card.top - 4 && `${button.name} cuts the message box's focus ring`,
          !button.solid && `${button.name} lets the words behind it through`,
          transcript.bottom < button.bottom && `the messages end above ${button.name}`,
          // The two circles stand so near that a finger's room around one meets the other's.
          next !== undefined &&
            !(button.round && next.round) &&
            !messagesAt((button.right + next.left) / 2, (button.top + button.bottom) / 2) &&
            `${button.name} and ${next.name} have something between them`,
          next !== undefined && button.right > next.left && `${button.name} is over ${next.name}`,
        ].filter(each => each !== false)
      })
      return { buttons, wrong: grounds === 0 ? wrong : ['the line has a ground of its own', ...wrong] }
    }),
  )

/** How far the newest message's last line ends above the row of buttons, in px. */
const clearance = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const row = document.querySelector('[data-part="jumps"]')?.getBoundingClientRect()
      const words = document.querySelector('[data-part="thread-line"]') ?? [...document.querySelectorAll('#messages [data-message-id]')].at(-1)
      if (row === undefined || words === null || words === undefined) throw new Error('the row or the messages are missing')
      return row.top - words.getBoundingClientRect().bottom
    }),
  )

/** What the button says is below, and what is: the messages whose first drawn row starts under the messages' bottom edge. */
const belowNow = (page: Page) =>
  page.evaluate(() => {
    const label = document.querySelector('[data-part="thread-edge"] button[aria-label$="back to the newest message"]')?.getAttribute('aria-label')
    const scroller = document.querySelector('[id^="thread-scroll"]')
    if (scroller === null) throw new Error('the messages are missing')
    const end = scroller.getBoundingClientRect().bottom
    const tops = new Map<string | null, number>()
    for (const row of scroller.querySelectorAll('[data-message-id]')) {
      const id = row.getAttribute('data-message-id')
      if (!tops.has(id)) tops.set(id, row.getBoundingClientRect().top)
    }
    return { said: Number(/(\d+) messages? below/u.exec(label ?? '')?.[1] ?? 0), drawn: [...tops.values()].filter(top => top >= end - 1).length }
  })

/** The count once it says what is drawn: the browser reports a row that crossed the edge a frame later. */
const settledBelow = (page: Page) =>
  Effect.promise(() =>
    expect
      .poll(
        async () => {
          const { said, drawn } = await belowNow(page)
          return said - drawn
        },
        { timeout: 5_000 },
      )
      .toBe(0),
  ).pipe(
    Effect.andThen(Effect.promise(() => belowNow(page))),
    Effect.map(({ said }) => said),
  )

describe("web: the composer's edge", () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect.each(viewports)(
      '$name: back in the messages, one button counts what is below and one names what needs the person',
      viewport =>
        Effect.gen(function* () {
          const { open, pageErrors, paths } = yield* openSession(script, { artifacts: `${import.meta.dirname}/../artifacts` })
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          yield* fs.makeDirectory(path.join(paths.artifacts, 'thread-edge'), { recursive: true })
          const page = yield* open(viewport)
          yield* fill(page, '#message-draft', 'Plan the change')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'Step 40:')

          const attr = (selector: string, name: string) => Effect.promise(() => page.locator(selector).first().getAttribute(name))
          const server = yield* attr('meta[name="notrecode-server"]', 'content')
          const token = yield* attr('meta[name="notrecode-token"]', 'content')
          const thread = yield* attr('[data-thread-panel]', 'data-thread-panel')
          if (server === null || token === null || thread === null) return assert.fail('the page names its server, token and thread')
          const call = (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })

          // One round and no more: the goal stops and waits for the person.
          yield* call('goals.create', { threadId: thread, objective: 'Ship the change', maxRounds: 1 })
          const line = page.locator('[data-part="thread-line"]', { hasText: 'Goal at its round limit' })
          yield* Effect.promise(() => line.waitFor({ timeout: 60_000 }))
          yield* seeGone(page, `${edge} button:visible`)

          const scroller = page.locator('[id^="thread-scroll"]')
          assert.isAtLeast(yield* clearance(page), -1, 'at the newest message the row covers no word')
          const box = yield* Effect.promise(() => scroller.boundingBox())
          if (box === null) return assert.fail('the messages are drawn')
          yield* Effect.promise(() => page.mouse.move(box.x + box.width / 2, box.y + box.height / 2))
          yield* Effect.promise(() => page.mouse.wheel(0, -900))
          yield* seeVisible(page, `${edge}[data-away]`, 10_000)
          yield* seeVisible(page, `${edge} [data-band="goals.goal"][aria-label="Needs you: Goal at its round limit"]`)

          // Newest becomes a count as messages arrive: the button beside it stays where it is. A phone has the round arrow alone.
          const phone = viewport.touch === true
          const besides = phone ? `${edge} [data-band="goals.goal"]` : own
          const ownLeft = Effect.promise(() => page.locator(besides).evaluate(button => button.getBoundingClientRect().left))
          const before = yield* ownLeft
          assert.strictEqual(yield* Effect.promise(() => page.locator(own).isVisible()), !phone, 'one way down on a phone, and no way to the own message')
          yield* call('messages.send', { thread, parts: [{ _tag: 'Text', text: 'Run the check again' }] })
          yield* call('agent.run', { threadId: thread, wait: true })
          const back = page.locator(`${edge} button[aria-label$="back to the newest message"]`)
          yield* Effect.promise(() => back.and(page.locator('[aria-label*="2 new since"]')).waitFor({ timeout: 20_000 }))
          assert.match((yield* Effect.promise(() => back.getAttribute('aria-label'))) ?? '', /^Newest, [1-9]\d* messages? below, 2 new since/u)
          const [drawn, card] = yield* Effect.promise(() =>
            Promise.all([page.locator(edge).boundingBox(), page.locator('[data-part="composer-card"]').boundingBox()]),
          )
          assert.isNotNull(drawn, 'the edge is drawn')
          assert.isNotNull(card, 'the message box is drawn')
          assert.isAtMost(drawn.y + drawn.height, card.y + 1, 'the buttons do not cover the message box')
          assert.isAtMost(drawn.x + drawn.width, viewport.width, 'the buttons fit the screen')
          assert.closeTo(yield* ownLeft, before, 0.5, 'the button beside the count did not move')
          yield* paths.shoot(page, `thread-edge/${viewport.name}-01-new-and-needs.png`)

          // How many need the person: the button and the thread's line say one number. One question is said without it.
          const ask = (count: number) =>
            call('questions.ask', {
              threadId: thread,
              wait: false,
              questions: Array.from({ length: count }, (_, index) => ({
                question: `Ship part ${String(index + 1)} of ${String(count)}?`,
                options: [{ label: 'Yes' }, { label: 'No' }],
              })),
            })
          const needs = page.locator(`${edge} [data-band="agent-loop.questions"]`)
          const number = needs.locator('[data-part="needs-count"]')
          const waits = (words: string) =>
            Effect.gen(function* () {
              yield* Effect.promise(() => page.locator(`${edge} [data-band][aria-label="Needs you: ${words}"]`).waitFor({ timeout: 20_000 }))
              const said = yield* Effect.promise(() => page.locator('[data-part="thread-line"]').textContent())
              assert.include(said ?? '', words, "the thread's line says the same")
            })
          yield* ask(1)
          yield* waits('1 question to answer')
          assert.strictEqual(yield* Effect.promise(() => number.count()), 0, 'one is said without a number')
          yield* ask(4)
          yield* ask(2)
          yield* waits('7 questions to answer')
          assert.strictEqual(yield* Effect.promise(() => number.textContent()), '7')

          // Every button at once: the setting adds Your messages, a jump adds the way back from it.
          yield* call('config.set', { key: 'web.threadMarks', value: 'both' })
          const messages = page.locator('[data-part="messages-open"]')
          yield* Effect.promise(() => messages.waitFor({ timeout: 20_000 }))
          const four = yield* drawnRow(page)
          assert.deepStrictEqual(four.wrong, [], 'the buttons, each whole')
          assert.lengthOf(four.buttons, phone ? 3 : 4)
          // Between two of the buttons the wheel turns the messages.
          const [first, second] = four.buttons
          if (first === undefined || second === undefined) return assert.fail('two buttons to point between')
          const offset = Effect.promise(() => scroller.evaluate(element => element.scrollTop))
          const from = yield* offset
          yield* Effect.promise(() => page.mouse.move((first.right + second.left) / 2, (first.top + first.bottom) / 2))
          yield* Effect.promise(() => page.mouse.wheel(0, -120))
          yield* Effect.promise(() =>
            page.waitForFunction(was => (document.querySelector('[id^="thread-scroll"]')?.scrollTop ?? was) < was, from, { timeout: 5_000 }),
          )
          yield* Effect.promise(() => messages.click())
          yield* Effect.promise(() => page.locator('[data-part="message-list"] [role="option"]', { hasText: 'Plan the change' }).click())
          yield* seeVisible(page, '[data-part="jump-back"]', 20_000)
          yield* Effect.promise(() => page.locator('[data-part="thread-going"]').waitFor({ state: 'detached', timeout: 20_000 }))
          // The list hangs in the row's own markup: while it closes, its Close button would be measured as one of the row's.
          yield* seeGone(page, '[data-part="messages"]')
          const five = yield* drawnRow(page)
          assert.deepStrictEqual(five.wrong, [], 'five buttons, each whole')
          assert.deepStrictEqual(
            five.buttons.map(({ word }) => word.replace(/ · \d+$/u, '')),
            phone ? ['Needs you', 'Go back', '', ''] : ['Go back', 'Needs you', 'Last sent', 'Newest', 'Sent'],
            'Sent ends the row',
          )
          assert.match(five.buttons.at(-1)?.name ?? '', /^Sent: your messages/u, 'the messages end the row')
          assert.deepStrictEqual(
            five.buttons.map(({ count }) => count).filter(count => count !== ''),
            ['7'],
            'the number is drawn once, on Needs you',
          )
          yield* paths.shoot(page, `thread-edge/${viewport.name}-02-all-five.png`)
          yield* Effect.promise(() => page.emulateMedia({ colorScheme: 'dark' }))
          yield* Effect.promise(() => page.waitForFunction(() => document.documentElement.style.colorScheme === 'dark', undefined, { timeout: 5_000 }))
          assert.deepStrictEqual((yield* drawnRow(page)).wrong, [], 'five buttons, each whole and solid in the dark')
          yield* paths.shoot(page, `thread-edge/${viewport.name}-04-dark.png`)
          yield* Effect.promise(() => page.emulateMedia({ colorScheme: 'light' }))
          // A number of two digits has room as well.
          yield* ask(3)
          yield* waits('10 questions to answer')
          // Panes beside each other get smaller than any window: the panel itself is made as wide as one of them.
          for (const width of phone ? [390, 360] : [900, 840, 760, 672, 640, 520, 448, 440, 400, 360]) {
            yield* Effect.promise(() =>
              page.locator('[data-thread-panel]').evaluate((panel, wide) => {
                if (panel instanceof HTMLElement) panel.style.width = `${String(wide)}px`
                return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
              }, width),
            )
            const { buttons, wrong } = yield* drawnRow(page)
            assert.deepStrictEqual(wrong, [], `five buttons, each whole in ${String(width)} px`)
            assert.lengthOf(buttons, phone ? 4 : 5)
            if (phone) for (const { name, target } of buttons) assert.isTrue(target, `${name}: a 44 px target`)
            if (phone) {
              const circles = buttons.slice(-2)
              assert.deepStrictEqual(
                circles.map(circle => [Math.round(circle.width), Math.round(circle.height)]),
                [
                  [36, 36],
                  [36, 36],
                ],
                `two circles in ${String(width)} px`,
              )
              assert.strictEqual(Math.round((circles[1]?.left ?? 0) - (circles[0]?.right ?? 0)), 8, `side by side in ${String(width)} px`)
            }
            if (width === 400) yield* paths.shoot(page, 'thread-edge/desktop-03-narrow-pane.png')
          }

          const Questions = Schema.fromJsonString(Schema.Array(Schema.Struct({ id: Schema.String })))
          const [asked] = yield* call('questions.list', { status: 'open' }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Questions)))
          if (asked === undefined) return assert.fail('a question is open')
          yield* call('questions.answer', { id: asked.id, selected: ['Yes'] })
          yield* waits('9 questions to answer')
          assert.strictEqual(yield* Effect.promise(() => number.textContent()), '9')

          // The count is of what is drawn below, and goes down as the reader comes back.
          const far = yield* settledBelow(page)
          yield* Effect.promise(() =>
            scroller.evaluate(element => {
              const ids = [...new Set([...element.querySelectorAll('[data-message-id]')].map(row => row.getAttribute('data-message-id') ?? ''))]
              element.querySelector(`[data-message-id="${CSS.escape(ids[2] ?? '')}"]`)?.scrollIntoView({ block: 'end' })
            }),
          )
          const nearer = yield* settledBelow(page)
          assert.isAtLeast(nearer, 1, 'messages are still below')
          assert.isBelow(nearer, far, 'fewer than from the top')

          yield* Effect.promise(() => back.click())
          // The edge itself: it holds two buttons until it goes, and a step waits on one element.
          yield* seeGone(page, `${edge}[data-away]`)
          yield* Effect.promise(() =>
            page.waitForFunction(() => document.querySelector('[id^="thread-scroll"]')?.scrollTop === 0, undefined, { timeout: 5_000 }),
          )
          assert.isAtLeast(yield* clearance(page), -1, 'and the row covers no word of the newest message')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, and three scripted turns.
      120_000,
    )
  })
})
