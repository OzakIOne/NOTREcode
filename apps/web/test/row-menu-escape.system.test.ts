import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, platform, seeText, type Viewport, waitStep } from '@notrecode/web-testing'

/**
 * Dogfood 2026-12-05 d-web #8: Tab to a thread row's ⋯, Enter, Escape. The menu closed and the focus fell to `body`,
 * while the filters menu gave it back to its trigger. Escape now closes the row's menu and the focus is on that row's ⋯
 * again, so a keyboard user keeps their place in the list.
 */
const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

/** The focused element, as a short description a failure can name. */
const activeElement = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const active = document.activeElement
      return active === null ? 'none' : `${active.tagName.toLowerCase()}${active.id === '' ? '' : `#${active.id}`}`
    }),
  )

describe('a thread row menu and Escape', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      "Escape closes the row's ⋯ menu and gives the focus back to that ⋯",
      () =>
        Effect.gen(function* () {
          const { open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['First answer.'] }]))
          const page = yield* open(desktop)
          yield* Effect.promise(() => page.locator('#message-draft').click())
          yield* Effect.promise(() => page.keyboard.type('Ship the login fix'))
          yield* Effect.promise(() => page.getByRole('button', { name: 'Send', exact: true }).click())
          yield* seeText(page, '#messages', 'First answer.')
          yield* seeText(page, '#threads [data-thread]', 'Ship the login fix')
          const trigger = page.locator('#threads [data-thread]').filter({ hasText: 'Ship the login fix' }).first().locator('[data-row-actions]')
          const id = (yield* Effect.promise(() => trigger.getAttribute('id'))) ?? ''
          yield* Effect.promise(() => trigger.focus())
          yield* Effect.promise(() => page.keyboard.press('Enter'))
          yield* waitStep({ page, step: 'the row menu opens', locator: page.locator('#thread-row-menu [data-row-menu-item]').first() })
          yield* Effect.promise(() => page.keyboard.press('Escape'))
          yield* waitStep({ page, step: 'the row menu closes', locator: page.locator('#thread-row-menu [data-row-menu-item]'), state: 'detached' })
          const focused = yield* Effect.promise(() =>
            page
              .waitForFunction(expected => document.activeElement?.id === expected, id, { timeout: 5_000 })
              .then(
                () => true,
                () => false,
              ),
          )
          assert.isTrue(focused, `the focus is back on the row's ⋯ (#${id}), not ${yield* activeElement(page)}`)
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // One dev process, one Chromium page and one scripted turn.
      90_000,
    )
  })
})
