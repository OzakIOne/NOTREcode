import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { listOption, openThreads, platform, seeText, type Viewport } from '@notrecode/web-testing'
import { liveTimeout } from '@notrecode/web-testing/live'
import { openLiveSession } from './fixtures/live-app.ts'

/**
 * The before/after evidence of ask00076 (drag selection, the fold and the one toast): the four cells of one fixture —
 * desktop and phone, light and dark — of the two screens the change moves, "two of three rows picked" and "what the
 * list says once they were archived". It runs on today's `main@origin` as well as on the change, which is what makes a
 * pair a pair: the same seeds, the same ordered steps, the same sizes, and only the notice's host differs (the list's
 * own `#batch-notice` before, the page's `#toast` after). Pictures land in `apps/web/artifacts` under
 * `NOTRECODE_SCREENSHOTS=1`.
 */
const titles = ['Capture alpha', 'Capture beta', 'Capture gamma'] as const

const rowOf = (page: Page, title: string) => page.locator('#threads [data-thread]').filter({ hasText: title }).first()
const desktop: Viewport = { name: 'desktop', width: 1280, height: 800, colorScheme: 'light' }
const phone: Viewport = { name: 'phone', width: 390, height: 844, colorScheme: 'light', touch: true }

/** One thread per title, from the sidebar head's New thread button: three rows to pick from. */
const threeThreads = (page: Page) =>
  Effect.gen(function* () {
    for (const [index, title] of titles.entries()) {
      yield* Effect.promise(() => page.locator('#sidebar-new-thread').click())
      yield* Effect.promise(() => page.locator('#message-draft').fill(title))
      yield* Effect.promise(() => page.locator('#message-draft').press('Enter'))
      yield* seeText(page, '#messages', ['First answer.', 'Second answer.', 'Third answer.'][index] ?? '')
      yield* seeText(page, '#threads [data-thread]', title)
    }
  })

describe('the drag selection evidence', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'shoots two picked rows and what the list says once they were archived, on four cells',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors, invoke } = yield* openLiveSession(
            JSON.stringify([{ text: ['First answer.'] }, { text: ['Second answer.'] }, { text: ['Third answer.'] }]),
          )
          const seeded = yield* open(desktop)
          yield* threeThreads(seeded)
          yield* Effect.promise(() => seeded.close())

          /** One cell: the picked screen, what the list says once those two rows were archived, then the rows back. */
          const cell = (viewport: Viewport, scheme: 'light' | 'dark', name: string) =>
            Effect.gen(function* () {
              const page = yield* open({ ...viewport, colorScheme: scheme })
              yield* Effect.promise(() => page.locator('[data-wb-root]:not([data-wb-loading])').waitFor({ timeout: 0 }))
              if (viewport.touch === true) yield* openThreads(page, viewport)
              yield* Effect.promise(() => page.locator('#threads [data-thread]').first().waitFor({ timeout: 0 }))
              yield* listOption(page, 'select')
              // The ids the cell archives, read from the rows it picks: the next cell puts exactly those back.
              const picked: Array<string> = []
              for (const title of ['Capture alpha', 'Capture beta']) {
                const box = page.getByRole('checkbox', { name: `Select ${title}`, exact: true })
                picked.push((yield* Effect.promise(() => rowOf(page, title).getAttribute('data-thread'))) ?? '')
                yield* Effect.promise(() => box.click())
              }
              yield* seeText(page, '#selection-count', '2 selected')
              yield* paths.shoot(page, `drag-select-picked-${name}.png`)
              yield* Effect.promise(() => page.locator('#archive-selected').click())
              // The list's own notice before, the page's toast after: one per side, never both.
              yield* Effect.promise(() => page.locator('#toast, #batch-notice').first().waitFor({ state: 'visible', timeout: 0 }))
              yield* paths.shoot(page, `drag-select-archived-${name}.png`)
              yield* Effect.promise(() => page.close())
              // The next cell archives the same two rows: the fixture is the same on every cell and on both sides.
              for (const thread of picked) if (thread !== '') yield* invoke('threads.unarchive', { thread })
            })

          yield* cell(desktop, 'light', 'light-desktop')
          yield* cell(phone, 'light', 'light-phone')
          yield* invoke('config.set', { key: 'web.theme', value: { mode: 'dark', name: 'default' }, scope: 'installation' })
          yield* cell(desktop, 'dark', 'dark-desktop')
          yield* cell(phone, 'dark', 'dark-phone')

          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      liveTimeout,
    )
  })
})
