import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Path } from 'effect'
import { composerValue, fill, openSession, platform, press, seeAttached, seeText, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * VISION 4.14 on the real page: typing `@` in a thread's composer opens one ranked list over the field (the project's
 * files, then the other threads, then the agents), `@agent:` narrows it to that kind, Enter inserts the typed token
 * instead of sending, and the token travels with the message. Desktop and phone; `NOTRECODE_SCREENSHOTS=1` writes
 * `artifacts/mentions-{desktop,phone}-0{1,2}-*.png`.
 */
const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
  // A phone whose keyboard is up: the visible viewport is short while the layout is still 390 px wide, and the list must
  // stay above the field instead of running under the keyboard (W10).
  { name: 'phone-short', width: 390, height: 420, touch: true },
]

// Two scripted answers per viewport: the message that opens the thread, then the message that mentions.
const answer = { text: ['Noted: the token reached the turn.'] }
const script = JSON.stringify(viewports.flatMap(() => [answer, answer]))

const field = '#message-draft'
const menu = '#mentions'

/** The first element a selector names, visible: the menu lists several rows of one kind. */
const seeFirst = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().waitFor({ state: 'visible', timeout: 0 }))

/** Where the list and its first row sit on the glass: the list is fixed to the field, inside what the person can see. */
const geometry = (page: Page, selector: string) =>
  Effect.promise(() =>
    page
      .locator(selector)
      .first()
      .evaluate(node => {
        const box = node.getBoundingClientRect()
        const style = getComputedStyle(node)
        const at = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
        return {
          top: box.top,
          bottom: box.bottom,
          height: box.height,
          visible: style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.99,
          painted: !/rgba\(0, 0, 0, 0\)|transparent/u.test(style.backgroundColor),
          hits: at === node || node.contains(at),
        }
      }),
  )

/** The composer's value, once it holds the token the person picked. */
const waitForValue = (page: Page, pattern: string) =>
  Effect.promise(() =>
    page.waitForFunction(
      ([selector, matched]) => new RegExp(matched).test(document.querySelector<HTMLTextAreaElement>(selector)?.value ?? ''),
      [field, pattern] as const,
      { timeout: 0 },
    ),
  )

describe('web: the composer @ mentions', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'typing @ offers files, threads and agents, @agent: narrows it, the picked token sends with the message, and a mid-draft mention keeps what follows the caret',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          // The session runs as this repository, so the thread's workspace is a real one and `@` has files to offer.
          const project = path.resolve(import.meta.dirname, '..', '..')
          const { paths, open, pageErrors } = yield* openSession(script, { devArgs: ['--project', project] })
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `mentions-${viewport.name}-${name}.png`)

            // The composer belongs to a thread once the first message made one: `@` then reads that thread's workspace.
            yield* seeAttached(page, field)
            yield* fill(page, field, `Mentions on the ${viewport.name}`)
            yield* press(page, field, 'Enter')
            yield* Effect.promise(() => page.locator('#messages', { hasText: 'Noted: the token reached the turn.' }).waitFor({ timeout: 0 }))

            yield* fill(page, field, 'read ')
            yield* press(page, field, '@')
            yield* seeVisible(page, menu)
            yield* seeFirst(page, `${menu} [data-mention="file"]`)
            assert.strictEqual(
              yield* Effect.promise(() => page.locator(menu).getAttribute('role')),
              'listbox',
              'the list is one listbox over the field it completes',
            )
            yield* shoot('01-open')

            // The list is fixed to the field and stays inside what the person can see: the keyboard shrinks the visible
            // viewport, not the layout, and a list in the flow would run under it.
            const list = yield* geometry(page, menu)
            assert.isTrue(list.visible, 'the list is drawn')
            assert.isTrue(list.painted, 'the list paints its own background: the field behind it never shows through')
            assert.isAtLeast(list.top, 0, `the list starts inside the visible viewport (${viewport.name})`)
            assert.isAtMost(list.bottom, viewport.height, `the list ends inside the visible viewport (${viewport.name})`)
            const firstBelowSecond = yield* Effect.promise(() =>
              page.locator(`${menu} [role="option"]`).evaluateAll(rows => {
                const [first, second] = rows
                if (first === undefined || second === undefined) throw new Error('Two suggestions must be present')
                return first.getBoundingClientRect().top > second.getBoundingClientRect().top
              }),
            )
            assert.strictEqual(firstBelowSecond, viewport.touch === true, 'the first suggestion is nearest the phone field')
            const row = yield* geometry(page, `${menu} [role="option"]`)
            assert.isAtLeast(row.top, 0, `the first row starts inside the visible viewport (${viewport.name})`)
            assert.isAtMost(row.bottom, viewport.height, `the whole first row stays inside the visible viewport (${viewport.name})`)
            assert.isTrue(row.hits, `a tap at the first row lands on the row itself (${viewport.name})`)
            if (viewport.touch === true) assert.isAtLeast(row.height, 44, 'a touch row is a 44 px target')

            // A typed kind narrows the list: `@agent:` offers the agents and nothing else.
            yield* Effect.promise(() => page.locator(field).type('agent:', { delay: 20 }))
            // The list narrows as the kind is typed: no row of another kind survives it.
            const onlyAgents = `${menu} [role="option"]:not([data-mention="agent"])`
            yield* Effect.promise(() => page.waitForFunction(selector => document.querySelectorAll(selector).length === 0, onlyAgents, { timeout: 0 }))
            yield* seeFirst(page, `${menu} [data-mention="agent"]`)
            assert.strictEqual(yield* Effect.promise(() => page.locator(onlyAgents).count()), 0, 'a typed @agent: lists the agents only')

            // Enter inserts the token and closes the list; it never sends the message.
            yield* press(page, field, 'Enter')
            yield* waitForValue(page, '^read @agent:[-\\w.:]+ $')
            yield* Effect.promise(() => page.locator(menu).waitFor({ state: 'detached', timeout: 0 }))
            // Taking a row is not a send: nothing of the draft is posted, and the caret stays in the field it completes.
            assert.strictEqual(yield* Effect.promise(() => page.locator('#messages [data-mention-chip]').count()), 0, 'the pick posts nothing')
            assert.isTrue(
              yield* Effect.promise(() => page.evaluate(selector => document.activeElement === document.querySelector(selector), field)),
              'the pick leaves the caret in the field',
            )
            yield* shoot('02-inserted')

            // The token is the message: it travels as typed, and the sent message draws it as the agent's chip.
            yield* press(page, field, 'Enter')
            yield* Effect.promise(() => page.locator('#messages [data-turn="user"] [data-mention-chip="agent"]').waitFor({ timeout: 0 }))
            // The posted message can draw before the composer takes its cleared draft back: wait for it, bounded.
            yield* Effect.promise(() =>
              page
                .waitForFunction(selector => document.querySelector<HTMLTextAreaElement>(selector)?.value === '', field, { timeout: 5_000 })
                .catch(() => undefined),
            )
            assert.strictEqual(yield* Effect.promise(() => composerValue(page.locator(field))), '', 'the composer empties once the message is sent')
            yield* Effect.promise(() => page.close())
          }
          for (const viewport of viewports.slice(0, 2)) {
            const page = yield* open(viewport)
            yield* seeAttached(page, field)
            // A line break as Shift+Enter types it: the editor's own, where a filled "\n" would be markup of the browser's.
            yield* fill(page, field, 'first line')
            yield* press(page, field, 'Shift+Enter')
            yield* Effect.promise(() => page.keyboard.type('ask  about it'))
            // The caret goes between the two spaces of the second line, as a click or the arrows put it there.
            yield* Effect.promise(() =>
              page.evaluate(selector => {
                const node = document.querySelector<HTMLElement & { setSelectionRange(start: number, end: number): void }>(selector)
                node?.focus()
                node?.setSelectionRange(15, 15)
              }, field),
            )
            yield* Effect.promise(() => page.keyboard.type('@agent:planner', { delay: 20 }))
            yield* seeVisible(page, menu, 30_000)
            yield* seeFirst(page, `${menu} [data-mention="agent"][data-target="planner"]`)
            yield* paths.shoot(page, `mentions-caret-${viewport.name}-01-open.png`)
            yield* press(page, field, 'Enter')
            yield* waitForValue(page, '^first line\\nask @agent:planner about it$')
            yield* Effect.promise(() => page.locator(menu).waitFor({ state: 'detached', timeout: 0 }))
            assert.strictEqual(
              yield* Effect.promise(() => page.locator(field).evaluate(node => ('selectionEnd' in node ? Number(node.selectionEnd) : -1))),
              'first line\nask @agent:planner '.length,
              'the caret stands after the token and its space, before the text that followed it',
            )
            yield* paths.shoot(page, `mentions-caret-${viewport.name}-02-inserted.png`)
            yield* Effect.promise(() => page.close())
          }
          // A mention typed mid-draft, after a line break, opens the list at the caret and keeps what follows it.
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then opens a thread and types a mention in three viewports.
      90_000,
    )

    it.effect(
      'an Enter that commits an IME composition never sends the draft',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const project = path.resolve(import.meta.dirname, '..', '..')
          const { open, pageErrors } = yield* openSession(JSON.stringify([answer]), { devArgs: ['--project', project] })
          const page = yield* open({ name: 'desktop', width: 1280, height: 800 })
          yield* seeAttached(page, field)
          yield* fill(page, field, 'half')
          // The browser says this Enter belongs to a composition: the field takes the committed text and the page sends
          // nothing (the composer's own guard, `composer-component.ts`). A Japanese, Chinese or Korean person presses
          // Enter to commit every day, and a turn per commit is a turn nobody asked for.
          const composing = yield* Effect.promise(() =>
            page.evaluate(selector => {
              const fieldNode = document.querySelector(selector)
              if (fieldNode === null) return 'no field'
              const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true })
              fieldNode.dispatchEvent(event)
              return event.defaultPrevented ? 'prevented' : 'seen'
            }, field),
          )
          assert.strictEqual(composing, 'seen', 'the composer reads the composing key and sends nothing')
          // The draft it left is still the draft: typing on and sending posts the whole of it, once.
          yield* Effect.promise(() => page.locator(field).focus())
          yield* Effect.promise(() => page.keyboard.type(' really'))
          yield* press(page, field, 'Enter')
          yield* seeText(page, '#messages', 'half really')
          assert.strictEqual(yield* Effect.promise(() => page.getByText('half', { exact: true }).count()), 0, 'the composing Enter posted nothing')
          assert.deepStrictEqual(pageErrors, [])
          yield* Effect.promise(() => page.close())
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, one composing keydown on a fresh composer.
      60_000,
    )
  })
})
