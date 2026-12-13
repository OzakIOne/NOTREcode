import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { fill, listOption, openSession, openThreads, platform, press, seeText, type Viewport } from '@notrecode/web-testing'

/**
 * DSH's thread list: Pinned, Active, Idle and Done sections with their counts (the reader's own marks and the run's
 * state from `threads.facts`), each row a state glyph, its title and age, then its project line. Done starts folded.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const script = JSON.stringify([{ text: ['Writing.'], toolCalls: [{ name: 'demo_write', params: { text: 'note' } }] }])

const Created = Schema.Struct({ id: Schema.String })

/** Waits for a section header to read `text`: the rows settle once the page's facts arrive after a remount. */
const sectionIs = (page: Page, name: string, text: string) =>
  Effect.promise(() =>
    page.waitForFunction(
      ([name, text]) => document.querySelector(`[data-section="${name}"] > button`)?.textContent?.replace(/\s+/gu, ' ').trim() === text.replace(/\s+/gu, ''),
      [name, text] as const,
      { timeout: 10_000 },
    ),
  )

/** The kit has placed the open filters popover once it wrote the anchor's size on its positioner. */
const filtersPlaced = (page: Page) =>
  Effect.promise(() =>
    page.waitForFunction(
      () => {
        const popup = document.getElementById('thread-filters-menu')
        const width = popup?.parentElement?.style.getPropertyValue('--anchor-width') ?? ''
        return popup !== null && popup.checkVisibility() && width !== '' && width !== '0px'
      },
      null,
      { timeout: 5_000 },
    ),
  )

const section = (page: Page, name: string) =>
  Effect.promise(() =>
    page
      .locator(`[data-section="${name}"] > button`)
      .innerText()
      .then(text => text.replace(/\s+/gu, ' ').trim()),
  )

describe('web: the thread list sections', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'sorts threads into Pinned, Active, Idle and Done with counts, and draws each row’s state',
      () =>
        Effect.gen(function* () {
          const { open, paths, pageErrors } = yield* openSession(script)
          const page = yield* open(viewports[0] ?? { name: 'desktop', width: 1280, height: 800 })
          const server = (yield* Effect.promise(() => page.locator('meta[name="notrecode-server"]').getAttribute('content'))) ?? ''
          const token = (yield* Effect.promise(() => page.locator('meta[name="notrecode-token"]').getAttribute('content'))) ?? ''
          const invoke = (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
          // A thread with its first message, as a person's threads are (one nothing was sent in is an empty draft).
          const thread = (title: string) =>
            invoke('threads.create', { title }).pipe(
              Effect.flatMap(body => Schema.decodeUnknownEffect(Schema.fromJsonString(Created))(body)),
              Effect.tap(created => invoke('messages.send', { thread: created.id, parts: [{ _tag: 'Text', text: title }] })),
            )
          const pinned = yield* thread('Pinned plan')
          const done = yield* thread('Finished chore')
          yield* thread('Idle idea')
          yield* invoke('threads.mark', { thread: pinned.id, pinned: true })
          yield* invoke('threads.mark', { thread: done.id, done: true })
          // A turn parked on its approval: the Active section's waiting row.
          yield* fill(page, '#message-draft', 'Write a note')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#approval', 'Demo write')

          for (const viewport of viewports) {
            yield* Effect.promise(() => page.setViewportSize({ width: viewport.width, height: viewport.height }))
            yield* openThreads(page, viewport)
            yield* seeText(page, '[data-section="active"]', 'Write a note')
            yield* sectionIs(page, 'pinned', 'Pinned 1')
            yield* sectionIs(page, 'active', 'Active 1')
            yield* sectionIs(page, 'idle', 'Idle 1')
            yield* sectionIs(page, 'done', 'Done 1')
            assert.strictEqual(
              yield* Effect.promise(() => page.locator('[data-section="done"] > button').getAttribute('aria-expanded')),
              'false',
              'Done starts folded',
            )
            // The live chip (agent.events) or the facts' glyph: either way the row says a turn is under way.
            const state = yield* Effect.promise(() =>
              page
                .locator('[data-section="active"] [data-part="run-state"], [data-section="active"] [data-part="row-glyph"]')
                .first()
                .getAttribute('data-state'),
            )
            assert.include(['running', 'waiting', 'working'], state)
            yield* paths.shoot(page, `thread-list/sections-${viewport.name}.png`)
          }
          // The row menu pins the idle thread; hover Done marks a pinned one done.
          yield* Effect.promise(() => page.setViewportSize({ width: 1280, height: 800 }))
          const idle = page.locator('[data-section="idle"] [data-thread]', { hasText: 'Idle idea' })
          yield* Effect.promise(() => idle.hover())
          yield* Effect.promise(() => idle.locator('[data-row-actions]').click())
          yield* Effect.promise(() => page.getByRole('menuitem', { name: 'Pin', exact: true }).click())
          yield* Effect.promise(() =>
            page.waitForFunction(() => document.querySelector('[data-section="pinned"] > button')?.textContent?.includes('2') === true, null, {
              timeout: 10_000,
            }),
          )
          const pinnedRow = page.locator('[data-section="pinned"] [data-thread]', { hasText: 'Pinned plan' })
          yield* Effect.promise(() => pinnedRow.hover())
          yield* Effect.promise(() => pinnedRow.locator('[data-row-done]').click())
          // Pinned wins over done (DSH): the row stays in Pinned, its glyph a check.
          yield* Effect.promise(() => pinnedRow.locator('[data-part="row-glyph"][data-state="done"]').waitFor({ state: 'attached', timeout: 10_000 }))
          assert.strictEqual(yield* section(page, 'pinned'), 'Pinned 2')
          yield* paths.shoot(page, 'thread-list/marks-desktop.png')

          // DSH's filters popover: every preset with every thread's count, and Working narrows to the turn under way.
          yield* Effect.promise(() => page.locator('#thread-filters').click())
          yield* seeText(page, '[data-list-option="filter:working"]', 'Working1')
          yield* seeText(page, '[data-list-option="filter:all"]', 'All threads4')
          yield* filtersPlaced(page)
          // DSH opens it outside the sidebar, on its right, top-aligned with the button: the list stays in view.
          const placement = yield* Effect.promise(() =>
            page.evaluate(() => {
              const popup = document.getElementById('thread-filters-menu')?.getBoundingClientRect()
              const sidebar = document.getElementById('thread-list')?.closest('[data-wb-dock]')?.getBoundingClientRect()
              const button = document.getElementById('thread-filters')?.getBoundingClientRect()
              return { popupLeft: popup?.left ?? 0, popupTop: popup?.top ?? 0, sidebarRight: sidebar?.right ?? Infinity, buttonTop: button?.top ?? 0 }
            }),
          )
          assert.isAtLeast(placement.popupLeft, placement.sidebarRight, 'the filters popover opens right of the sidebar')
          assert.approximately(placement.popupTop, placement.buttonTop, 1, 'its top lines up with the button')
          yield* paths.shoot(page, 'thread-list/filters-desktop.png')
          yield* Effect.promise(() => page.keyboard.press('Escape'))
          // A phone has no room beside the list: the popover falls back below its button, inside the screen.
          const phone = viewports[1] ?? { name: 'phone', width: 390, height: 844, touch: true }
          yield* Effect.promise(() => page.setViewportSize({ width: phone.width, height: phone.height }))
          yield* openThreads(page, phone)
          yield* Effect.promise(() => page.locator('#thread-filters').click())
          yield* filtersPlaced(page)
          const fallback = yield* Effect.promise(() =>
            page.evaluate(() => {
              const popup = document.getElementById('thread-filters-menu')?.getBoundingClientRect()
              const button = document.getElementById('thread-filters')?.getBoundingClientRect()
              return { left: popup?.left ?? -1, right: popup?.right ?? Infinity, top: popup?.top ?? 0, buttonBottom: button?.bottom ?? Infinity }
            }),
          )
          assert.isAtLeast(fallback.left, 0, 'inside the screen on the left')
          assert.isAtMost(fallback.right, phone.width, 'inside the screen on the right')
          assert.isAtLeast(fallback.top, fallback.buttonBottom, 'below its button')
          yield* paths.shoot(page, 'thread-list/filters-phone.png')
          yield* Effect.promise(() => page.keyboard.press('Escape'))
          yield* Effect.promise(() => page.setViewportSize({ width: 1280, height: 800 }))
          yield* listOption(page, 'filter:working')
          yield* Effect.promise(() => page.locator('#threads [data-thread]', { hasText: 'Idle idea' }).waitFor({ state: 'detached', timeout: 10_000 }))
          assert.strictEqual(yield* Effect.promise(() => page.locator('#threads [data-thread]').count()), 1, 'only the working thread')
          assert.include(decodeURIComponent(page.url()), 'filter=working')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, a parked turn, two viewports.
      90_000,
    )
  })
})
