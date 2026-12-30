import type { Page } from '@playwright/test'
import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { closeStatus, fill, openSession, platform, press, seeAttached, seeGone, seeText, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * Where Your messages stands (owner, 2026-12-27: "im wondering if the 'your messages' could be moved on the left side of
 * the rich composer? … cause it taking a whole row kinda annoys me"): in the message box's own row after its last item, in
 * the free margin left of the box, or in the row above the box — and unless it stands above, that row takes no height at
 * all, its buttons floating over the messages, with the composer and the messages not moving as they come and go.
 *
 * The button is the box's own control: the list icon and how many messages it lists, the whole sentence as its name. A
 * pane too narrow for the margin and a side chat take the row. Phones put both row placements in More.
 * A thread the person never wrote in draws no button.
 *
 * `NOTRECODE_SCREENSHOTS=1` writes `plugins/threads/artifacts/your-messages/{desktop,phone}-01-row.png`,
 * `-02-row-away.png`, `-03-above.png`, `desktop-04-left.png`, `-05-narrow-pane.png` and `-06-dark.png`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

/** Six turns of the person's, so the thread has a list of its own and enough to scroll back through. */
const asked = ['Plan the change', 'Start with the settings', 'The row is still there', 'Which place is the default?', 'Show me the margin', 'And the phone']

/** The first answer runs on for two screens, so the thread can be scrolled back from (a wheel needs somewhere to go). */
const script = JSON.stringify([
  {
    text: ['Here is the plan.', ...Array.from({ length: 40 }, (_, line) => `\n\nStep ${String(line + 1)}: read the file, change it, then run its check.`)],
  },
  ...asked.slice(1).map((_, index) => ({
    text: [`Step ${String(index + 2)} is done.`, '', 'The change is small and the page still loads as fast as before.'],
  })),
])

const button = '[data-part="messages-open"]'
const row = '[data-part="jumps"]'
const edge = '[data-part="thread-edge"]'
const scroller = '[id^="thread-scroll"]'
const list = '[data-part="message-list"]'

/** What can be drawn, measured: the row above the box, the box, the button and where in the markup each one stands. */
const drawn = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const box = (element: Element | null | undefined) => {
        if (element === null || element === undefined) return null
        const { left, right, top, bottom, width, height } = element.getBoundingClientRect()
        return { left, right, top, bottom, width, height }
      }
      const find = (selector: string) => document.querySelector(selector)
      const messages = find('[data-part="messages-open"]')
      const target = box(messages)
      const region = find('[data-ui-region="thread.composer.start"]')
      const panelNode = find('[data-thread-panel]')
      const seat = messages?.parentElement ?? null
      return {
        // Where the pane puts the button's seat and what the pane measures: a container query that never meets its
        // condition is the one way this button stays in the row where the margin has room.
        seat: seat === null ? null : { position: getComputedStyle(seat).position, display: getComputedStyle(seat).display },
        pane:
          panelNode === null
            ? null
            : {
                width: panelNode.getBoundingClientRect().width,
                type: getComputedStyle(panelNode).containerType,
                name: getComputedStyle(panelNode).containerName,
              },
        card: box(find('[data-part="composer-card"]')),
        // The box's column: what the margin beside it is measured against.
        column: box(find('[data-part="composer-card"]')?.parentElement ?? null),
        row: box(find('[data-part="jumps"]')),
        panel: box(find('[data-thread-panel]')),
        button: target,
        // The smallest side of what a press lands on.
        target: target === null ? 0 : Math.min(target.width, target.height),
        item: messages?.closest('[data-ui-item]')?.getAttribute('data-ui-item') ?? '',
        items: [...(region?.children ?? [])].map(child => child.getAttribute('data-ui-item') ?? ''),
        count: find('[data-messages-count]')?.textContent ?? '',
        label: messages?.getAttribute('aria-label') ?? '',
        // Folded into ⋯, a seat keeps a box: what says it is drawn is that its words may be seen.
        drawn: messages !== null && messages.getClientRects().length > 0 && getComputedStyle(messages).visibility !== 'hidden',
        inRow: messages !== null && messages.closest('[data-part="jumps"]') !== null,
        inCard: messages !== null && messages.closest('[data-part="composer-card"]') !== null,
        // The floats over the messages: the buttons' own bottom edge, and one of them for a press.
        edge: box(find('[data-part="thread-edge"]')),
        newest: box(find('[id$="to-bottom"]')),
        messages: box(find('[id^="thread-scroll"]')),
        last: box([...document.querySelectorAll('#messages [data-turn="agent"]')].at(-1)),
      }
    }),
  )

/** The pointer off everything it could light up, for a picture. */
const still = (page: Page) => Effect.promise(() => page.mouse.move(0, 0))

/**
 * What is wrong with the box's row, both of its groups: a control outside the box (Send past its right edge is the fault
 * an owner met), or the model's name cut where it draws its words.
 */
const rowFaults = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const bar = document.querySelector('[data-part="composer-bar"]')
      const card = bar?.closest('[data-part="composer-card"]')
      if (bar === null || card === null || card === undefined) throw new Error('the message box has no row')
      const bounds = card.getBoundingClientRect()
      const shown = (element: Element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden'
      const wrong = [...bar.querySelectorAll('button')].filter(shown).flatMap(control => {
        const box = control.getBoundingClientRect()
        const name = control.getAttribute('aria-label') ?? control.textContent.trim()
        return box.left < bounds.left - 1 || box.right > bounds.right + 1
          ? [
              `${name} leaves the box (${String(Math.round(box.left))}–${String(Math.round(box.right))} of ${String(Math.round(bounds.left))}–${String(Math.round(bounds.right))})`,
            ]
          : []
      })
      // The row never grows wider than the box it stands in: what does not fit shows as a sliver at the box's edge.
      if (bar.scrollWidth > bar.clientWidth + 1) wrong.push(`the row is wider than the box: ${String(bar.scrollWidth)} px in ${String(bar.clientWidth)}`)
      // The model keeps a readable name beside Send, the floor the row's own rule sets (`barStart`): a long name ends in …
      // above it, and that floor is what no button may take.
      const label = [...bar.querySelectorAll('[data-part="chip-label"], [data-part="chip-short"]')].find(shown)
      if (label !== undefined && label.clientWidth < 40) wrong.push(`the model’s name has ${String(label.clientWidth)} px`)
      return wrong
    }),
  )

/** The pane as wide as a dock beside another one: the panel itself is what narrows. */
const paneWide = (page: Page, width: number | null) =>
  Effect.promise(() =>
    page.evaluate(wide => {
      const panel = document.querySelector('[data-thread-panel]')
      if (panel instanceof HTMLElement) panel.style.width = wide === null ? '' : `${String(wide)}px`
      return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    }, width),
  )

describe('web: where Your messages stands', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect.each(viewports)(
      '$name: Your messages placement, phone jumps to last sent and earlier messages, Agent, Status and Share in More',
      viewport =>
        Effect.gen(function* () {
          const { open, pageErrors, paths } = yield* openSession(script, { artifacts: `${import.meta.dirname}/../artifacts` })
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          yield* fs.makeDirectory(path.join(paths.artifacts, 'your-messages'), { recursive: true })
          const phone = viewport.touch === true
          const page = yield* open(viewport)
          const attr = (selector: string, name: string) => Effect.promise(() => page.locator(selector).first().getAttribute(name))
          const server = yield* attr('meta[name="notrecode-server"]', 'content')
          const token = yield* attr('meta[name="notrecode-token"]', 'content')
          if (server === null || token === null) return assert.fail('the page names its server and its token')
          const call = (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
          // Waits for the page to show the place, not for the button: the button above the box would pass a plain visibility wait at once.
          const setPlace = (place: string) =>
            Effect.gen(function* () {
              yield* call('config.set', { key: 'web.threadMarksPlace', value: place })
              yield* seeAttached(page, `[data-thread-panel][data-thread-marks="${place}"]`)
            })

          // The person asks six things and the agent answers each: six messages of the person, six turns.
          yield* fill(page, '#message-draft', asked[0] ?? 'Plan the change')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'run its check.')
          const thread = yield* attr('[data-thread-panel]', 'data-thread-panel')
          if (thread === null) return assert.fail('the page opened a thread')
          for (const [index, words] of asked.entries()) {
            if (index === 0) continue
            yield* call('messages.send', { thread, parts: [{ _tag: 'Text', text: words }] })
            // A free thread starts the turn on its own: `agent.run` then answers `NothingToRun`, and the answer the page
            // waits for below is what proves the turn ran, whichever of the two started it.
            yield* call('agent.run', { threadId: thread, wait: true }).pipe(Effect.catchDefect(() => Effect.void))
            yield* seeText(page, '#messages', `Step ${String(index + 1)} is done.`)
          }

          // The setting says where; the button itself is the row's last item, by default (owner, 2026-12-27). A phone
          // folds it into ⋯ (`messagesSeat`), so there it stands in the markup and its words are not drawn.
          yield* call('config.set', { key: 'web.threadMarks', value: 'both' })
          if (phone) yield* seeAttached(page, button)
          else yield* seeVisible(page, button, 20_000)
          const inRow = yield* drawn(page)
          assert.strictEqual(inRow.item, 'core:messages', 'the button is the row’s own item')
          assert.strictEqual(inRow.items.at(-1), 'core:messages', 'after the row’s last control')
          assert.isTrue(inRow.inCard, 'in the message box')
          assert.isFalse(inRow.inRow, 'not in the row above it')
          assert.strictEqual(inRow.count, String(asked.length), 'the number of messages it lists')
          assert.strictEqual(inRow.label, `Sent: your messages, ${String(asked.length)}`)
          if (inRow.card === null || inRow.row === null || inRow.messages === null) return assert.fail('the box and the row above it are drawn')
          // The row takes its room from the messages above it: it ends where the box begins, and the messages reach the box,
          // so no new height is asked of the column and the messages are 32 px taller than with the row given its own.
          assert.closeTo(inRow.row.bottom, inRow.card.top, 0.6, 'the row above the box ends on the box')
          assert.closeTo(inRow.messages.bottom, inRow.card.top, 0.6, 'the messages reach down to the box')
          if (phone) {
            // Folded into ⋯: the row is 356 px wide at 390 and the Send seat needs 88 of them, so the button leaves the
            // row to Send and the model's name (owner, 2026-12-27). Its press is the ⋯ entry's, checked below.
            assert.isFalse(inRow.drawn, 'a phone folds it into ⋯')
          } else {
            assert.isAtLeast(inRow.button?.left ?? 0, inRow.card.left, 'inside the box')
            assert.isAtMost(inRow.button?.bottom ?? 0, inRow.card.bottom, 'inside the box')
          }
          const boxWidth = inRow.card.width

          // Nothing moves as the buttons come and go: the message box and the messages keep their place.
          const stays = (before: typeof inRow, after: typeof inRow, when: string) => {
            assert.closeTo(after.card?.top ?? -1, before.card?.top ?? -2, 0.6, `the message box holds its place ${when}`)
            assert.closeTo(after.messages?.bottom ?? -1, before.messages?.bottom ?? -2, 0.6, `the messages hold their place ${when}`)
          }
          const messagesBox = yield* Effect.promise(() => page.locator(scroller).boundingBox())
          if (messagesBox === null) return assert.fail('the messages are drawn')
          yield* Effect.promise(() => page.mouse.move(messagesBox.x + messagesBox.width / 2, messagesBox.y + messagesBox.height / 2))
          if (!phone) yield* still(page)
          yield* paths.shoot(page, `your-messages/${viewport.name}-01-row.png`)
          // The pointer went off the content for the picture: the wheel needs it back over the messages.
          yield* Effect.promise(() => page.mouse.move(messagesBox.x + messagesBox.width / 2, messagesBox.y + messagesBox.height / 2))
          yield* Effect.promise(() => page.mouse.wheel(0, -900))
          yield* seeVisible(page, `${edge}[data-away]`, 20_000)
          const away = yield* drawn(page)
          stays(inRow, away, 'as the buttons came')
          // The buttons float over the messages, just above the box, and cover none of its edge.
          assert.isAtMost(away.newest?.bottom ?? 0, (away.card?.top ?? 0) + 1, 'the buttons stay above the box')
          assert.isAtLeast(away.newest?.bottom ?? 0, (away.card?.top ?? 0) - 40, 'and just above it')
          if (!phone) yield* still(page)
          yield* paths.shoot(page, `your-messages/${viewport.name}-02-row-away.png`)

          // The list opens from the button wherever it stands, and by G then M as ever: on a phone it opens from the ⋯
          // entry the row folded it into, and that entry is the same press.
          const opens = Effect.gen(function* () {
            if (phone) {
              yield* Effect.promise(() => page.locator('#composer-more').click())
              yield* seeVisible(page, '[data-more-entry="page:messages"]')
              yield* Effect.promise(() => page.locator('[data-more-entry="page:messages"]').click())
            } else yield* Effect.promise(() => page.locator(button).click())
            yield* seeVisible(page, list, 20_000)
            const popup = yield* Effect.promise(() => page.locator('[data-part="messages"]').boundingBox())
            assert.isNotNull(popup, 'the list is drawn')
            assert.isAtLeast(popup.x, 0, 'inside the window')
            assert.isAtMost(popup.x + popup.width, viewport.width, 'inside the window')
            assert.isAtMost(popup.y + popup.height, viewport.height, 'inside the window')
            yield* Effect.promise(() => page.keyboard.press('Escape'))
            yield* seeGone(page, list)
          })
          yield* opens
          yield* Effect.promise(() => page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined)))
          yield* Effect.promise(() => page.keyboard.press('g'))
          yield* Effect.promise(() => page.keyboard.press('m'))
          yield* seeVisible(page, list, 20_000)
          yield* Effect.promise(() => page.keyboard.press('Escape'))
          yield* seeGone(page, list)

          // Above the box: the row keeps its height, and the button stands in it (as it always did).
          yield* setPlace('above-the-box')
          yield* seeVisible(page, `${row} ${button}`, 20_000)
          const above = yield* drawn(page)
          assert.isTrue(above.inRow, 'in the row above the box')
          assert.strictEqual(above.row?.height, phone ? 52 : 32, 'the row above the box keeps its height')
          if (!phone) yield* still(page)
          yield* paths.shoot(page, `your-messages/${viewport.name}-03-above.png`)

          // Left of the box: the same button out in the margin, level with the box, which keeps its width and its line
          // with the messages. A pane too narrow for that margin takes the box's row (a phone, a dock beside another one).
          yield* setPlace('left-of-the-box')
          if (phone) yield* seeAttached(page, button)
          else yield* seeVisible(page, button, 20_000)
          const left = yield* drawn(page)
          if (phone) {
            // No margin stands beside a phone's box, and its row has no room either: ⋯ holds it, as in the box's row.
            assert.isFalse(left.inRow, 'a phone has no margin to stand in')
            assert.isFalse(left.drawn, 'a phone folds it into ⋯ here too')
          } else {
            assert.isFalse(left.inRow, 'left of the box, not above it')
            // With the context column open the free margin beside the box is 24 px: too narrow for the button, which goes
            // to the box's own row by itself, and the box keeps its width.
            assert.closeTo(left.card?.width ?? -1, boxWidth, 0.6, 'the box keeps its width')
            assert.isAtLeast(
              left.button?.left ?? 0,
              left.card?.left ?? 0,
              `the box’s row, where the margin is too narrow (seat ${JSON.stringify(left.seat)}, pane ${JSON.stringify(left.pane)}, card ${JSON.stringify(left.card)})`,
            )
            // Folded, the column gives that margin the 45 px it needs: the same button out beside the box, level with it.
            yield* Effect.promise(() => page.locator('[data-part="context-fold"]').click())
            yield* Effect.promise(() =>
              page.waitForFunction(() => (document.querySelector('[data-part="composer-card"]')?.getBoundingClientRect().width ?? 0) > 700, undefined, {
                timeout: 20_000,
              }),
            )
            const beside = yield* drawn(page)
            assert.isFalse(beside.inRow, 'beside the box, not above it')
            assert.isAtMost(
              beside.button?.right ?? 0,
              (beside.card?.left ?? 0) - 4,
              `outside the box’s left edge (seat ${JSON.stringify(beside.seat)}, pane ${JSON.stringify(beside.pane)}, card ${JSON.stringify(beside.card)}, button ${JSON.stringify(beside.button)})`,
            )
            assert.isAtLeast(beside.button?.left ?? 0, beside.panel?.left ?? 0, 'inside the pane')
            assert.isAtLeast(beside.button?.top ?? 0, beside.card?.top ?? 0, 'level with the box')
            assert.isAtMost(beside.button?.bottom ?? 1, beside.card?.bottom ?? 0, 'level with the box')
            yield* still(page)
            yield* paths.shoot(page, 'your-messages/desktop-04-left.png')
            // A dock's pane is narrower than any window: the button goes back to the box's row by itself.
            yield* paneWide(page, 800)
            const narrow = yield* drawn(page)
            assert.isFalse(narrow.inRow, 'still the box’s row')
            assert.isAtLeast(narrow.button?.left ?? 0, narrow.card?.left ?? 0, 'inside the box')
            assert.isAtMost(narrow.button?.right ?? 0, narrow.card?.right ?? 0, 'inside the box')
            yield* still(page)
            yield* paths.shoot(page, 'your-messages/desktop-05-narrow-pane.png')
            yield* paneWide(page, null)
            // The dark scheme once, with the button where the road leads back to.
            yield* Effect.promise(() => page.emulateMedia({ colorScheme: 'dark' }))
            yield* Effect.promise(() => page.waitForFunction(() => document.documentElement.style.colorScheme === 'dark', undefined, { timeout: 5_000 }))
            yield* setPlace('in-the-row')
            yield* still(page)
            yield* paths.shoot(page, 'your-messages/desktop-06-dark.png')
            yield* Effect.promise(() => page.emulateMedia({ colorScheme: 'light' }))
          }
          yield* setPlace('in-the-row')
          if (phone) yield* seeAttached(page, button)
          else yield* seeVisible(page, button, 20_000)

          // A phone's row is as full as it gets: a long model's name and the row above the box drawn. There the button folds
          // into ⋯ with its number, where its press is the same press: a 390 px row is 356 px wide and the Send seat needs
          // 88 of them, so a button in the row pushed Send past the box (owner, 2026-12-27). Nothing of the row leaves the
          // box at 390 or 360 px, and the model keeps its name.
          yield* call('models.route.set', {
            target: { _tag: 'Thread', thread },
            route: { model: 'claude-code/sonnet-4-5', account: null, effort: null },
          })
          yield* Effect.promise(() =>
            page.waitForFunction(
              () => [...document.querySelectorAll('[data-part="chip-label"], [data-part="chip-short"]')].some(word => word.textContent.includes('sonnet')),
              undefined,
              { timeout: 15_000 },
            ),
          )
          const wrong: Array<string> = []
          for (const width of phone ? [390, 360] : []) {
            yield* paneWide(page, width)
            const shown = yield* drawn(page)
            wrong.push(...(yield* rowFaults(page)).map(fault => `${String(width)} px: ${fault}`))
            if (shown.drawn) {
              // In the row it takes room the seat needs: Send and the model's name pay for it (owner, 2026-12-27).
              wrong.push(`${String(width)} px: Your messages stands in the row, where the row is full`)
            } else {
              yield* Effect.promise(() => page.locator('#composer-more').click())
              yield* seeVisible(page, '[data-more-entry="page:messages"]')
              assert.strictEqual(
                yield* Effect.promise(() => page.locator('[data-more-entry="page:messages"]').innerText()),
                `Your messages · ${String(asked.length)}`,
                'the folded entry names it with its number',
              )
              yield* Effect.promise(() => page.locator('[data-more-entry="page:messages"]').click())
              yield* seeVisible(page, list, 20_000)
              yield* Effect.promise(() => page.keyboard.press('Escape'))
              yield* seeGone(page, list)
            }
            yield* paneWide(page, null)
          }
          assert.deepStrictEqual(wrong, [], 'every control of the row stays inside the box')

          const click = (selector: string) => Effect.promise(() => page.locator(selector).first().click())
          const escape = Effect.promise(() => page.keyboard.press('Escape'))
          yield* click('#composer-more')
          yield* seeVisible(page, '[data-more-entry] >> nth=0')
          // The folded chip reads "Agent" alone; its entry names the profile the thread runs.
          if (phone) assert.match(yield* Effect.promise(() => page.locator('[data-more-entry="page:agent"]').innerText()), /^Agent: \S/u)
          yield* paths.shoot(page, `your-messages/${viewport.name}-07-more.png`)
          yield* escape
          yield* click('#thread-menu')
          yield* seeVisible(page, '[data-tab-menu-item] >> nth=0')
          yield* paths.shoot(page, `your-messages/${viewport.name}-08-thread.png`)
          if (phone) {
            yield* Effect.promise(() =>
              page
                .locator('[data-tab-menu-item]')
                .filter({ hasText: 'Replay this thread' })
                .first()
                .evaluate(item => item.scrollIntoView({ block: 'start' })),
            )
            yield* paths.shoot(page, 'your-messages/phone-12-thread-scrolled.png')
          }
          yield* escape
          yield* fill(page, '#message-draft', '/')
          yield* seeVisible(page, '#mentions[aria-busy="false"] [data-active="true"]')
          yield* paths.shoot(page, `your-messages/${viewport.name}-09-suggestions.png`)
          yield* escape
          yield* fill(page, '#message-draft', '')

          if (phone) {
            const more = (entry: string) =>
              Effect.gen(function* () {
                yield* click('#composer-more')
                yield* click(`[data-more-entry="page:${entry}"]`)
              })
            yield* more('status')
            yield* seeVisible(page, '[data-part="thread-status"][data-open]')
            yield* closeStatus(page)
            const jump = (words: string) =>
              Effect.gen(function* () {
                yield* more('messages')
                const options = page.locator(`${list} [data-message-row="message"]`)
                yield* seeVisible(page, `${list} [data-message-row="message"] >> nth=0`)
                assert.include(yield* Effect.promise(() => options.first().innerText()), 'And the phone', 'last sent is first')
                if (words === 'And the phone') yield* paths.shoot(page, 'your-messages/phone-10-list.png')
                yield* Effect.promise(() => options.filter({ hasText: words }).first().click())
                yield* seeGone(page, list)
                yield* Effect.promise(() =>
                  page.waitForFunction(text => {
                    const pane = document.querySelector('[id^="thread-scroll"]')?.getBoundingClientRect()
                    const turn = [...document.querySelectorAll('#messages [data-turn="user"]')]
                      .find(item => item.textContent.includes(text))
                      ?.getBoundingClientRect()
                    return pane !== undefined && turn !== undefined && turn.top >= pane.top - 1 && turn.top < pane.bottom
                  }, words),
                )
              })
            yield* jump('Plan the change')
            yield* jump('And the phone')
            yield* more('agent')
            yield* click('[data-agent-option="reviewer"]')
            const reviewer = '[data-thread-agent="reviewer"] [data-thread-tools]'
            yield* seeVisible(page, `${reviewer} [data-agent-glyph]`)
            assert.include((yield* attr(reviewer, 'aria-label')) ?? '', 'Reviewer')
            yield* paths.shoot(page, 'your-messages/phone-11-reviewer.png')
            yield* click('#thread-menu')
            yield* click('[data-tab-menu-item="plugin:plugin-manager/share-thread"]')
            yield* seeVisible(page, '[data-share-entry="sheet"], [data-share="sheet"]')
            yield* escape
          }

          // A thread the person never wrote in draws no button: nobody wrote anything to list.
          // SAFETY: `invokeOperation` answers the operation's own result, which is the created thread as the schema below
          // reads it: only its id is taken, and an answer without one fails the decode here.
          const created = Schema.decodeUnknownSync(Schema.Struct({ id: Schema.String }))(
            JSON.parse(yield* call('threads.create', { title: 'Nothing said yet' })) as unknown,
          )
          const base = yield* Effect.promise(() => page.evaluate(() => globalThis.location.href.split('?')[0] ?? ''))
          yield* Effect.promise(() => page.goto(`${base}?thread=${encodeURIComponent(created.id)}`))
          yield* Effect.promise(() =>
            page.waitForFunction(id => document.querySelector('[data-thread-panel]')?.getAttribute('data-thread-panel') === id, created.id, {
              timeout: 60_000,
            }),
          )
          yield* seeGone(page, button)
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, and six scripted turns.
      180_000,
    )
  })
})
