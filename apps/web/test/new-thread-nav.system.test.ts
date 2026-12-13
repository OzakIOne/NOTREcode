import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, platform, seeText, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * Owner round 9: the sidebar head's New thread opens a tab of its own (DSH's), Back from a thread to the new-thread page
 * shows that page again in the tab, and the composer's `+` menu closes on a press outside it.
 */
const desktop: Viewport = { name: 'desktop-light', width: 1280, height: 800, colorScheme: 'light' }
const script = JSON.stringify([{ text: ['First answer.'] }, { text: ['Second answer.'] }])
const tabs = '[data-wb-center] [data-wb-strip] [data-wb-tab]'

const tabTitles = (page: Page) => Effect.promise(() => page.locator(tabs).evaluateAll(found => found.map(tab => tab.textContent?.trim() ?? '')))
const draft = (page: Page) => page.locator('[data-wb-center] [role="tabpanel"]:visible #message-draft').first()

describe('new thread navigation', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'New thread opens its own tab, Back returns the tab to the new-thread page, and the + menu closes on an outside press',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          const page = yield* open(desktop)
          yield* Effect.promise(() => draft(page).waitFor({ timeout: 60_000 }))
          yield* Effect.promise(() => draft(page).fill('Thread one'))
          yield* Effect.promise(() => draft(page).press('Enter'))
          yield* seeText(page, '#messages', 'First answer.')
          const before = (yield* tabTitles(page)).length

          // New thread: a tab of its own, the thread one keeps its own.
          yield* Effect.promise(() => page.locator('#sidebar-new-thread').click())
          yield* Effect.promise(() =>
            page.waitForFunction(([selector, count]) => document.querySelectorAll(selector).length === count, [tabs, before + 1] as const),
          )
          assert.include(yield* tabTitles(page), 'Thread one', 'the thread keeps its tab')
          // Pressing it again on the new-thread page does not stack empty tabs.
          yield* Effect.promise(() => page.locator('#sidebar-new-thread').click())
          assert.strictEqual((yield* tabTitles(page)).length, before + 1)

          // The new tab becomes a thread, then Back shows the new-thread page in that tab again.
          yield* Effect.promise(() => draft(page).fill('Thread two'))
          yield* Effect.promise(() => draft(page).press('Enter'))
          yield* seeText(page, '#messages', 'Second answer.')
          yield* Effect.promise(() => page.locator('#history-back').click())
          yield* Effect.promise(() =>
            page.waitForFunction(() => new URL(location.href).searchParams.get('thread') === null || new URL(location.href).searchParams.get('thread') === ''),
          )

          // The tab itself shows the new-thread page, not the thread it showed before.
          yield* Effect.promise(() =>
            page.waitForFunction(
              () => document.querySelector('[data-wb-center] [role="tab"][aria-selected="true"]')?.textContent?.trim() === 'New thread',
              undefined,
              {
                timeout: 10_000,
              },
            ),
          )
          assert.strictEqual(yield* Effect.promise(() => page.locator('[data-wb-center] [role="tabpanel"]:visible').getByText('Second answer.').count()), 0)
          yield* paths.shoot(page, 'web-thread-ux/back-to-new-thread.png')

          // The composer's + menu closes when the person presses outside it.
          const plus = page.locator('[data-wb-center] [role="tabpanel"]:visible [aria-label="Commands, skills and files"]').first()
          yield* Effect.promise(() => plus.click())
          yield* seeVisible(page, 'body > [id$="mentions"]', 10_000)
          yield* paths.shoot(page, 'web-thread-ux/plus-menu-open.png')
          yield* Effect.promise(() => page.mouse.click(640, 120))
          yield* Effect.promise(() => page.locator('body > [id$="mentions"]').first().waitFor({ state: 'detached', timeout: 5_000 }))
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      180_000,
    )
  })
})
