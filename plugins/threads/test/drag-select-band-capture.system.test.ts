import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { listOption, liveTimeout, openSession, platform, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * The round-2 evidence of ask00076's band: six rows of two state sections (two pinned, four earlier) with the mouse
 * button still held down, light and dark on desktop. Two state sections are what the round-1 picture lacked: the drawn
 * order is the state order, so a band that takes its rows from the list's model rather than from the screen can take a
 * row drawn somewhere else, and only a list with more than one section shows it. The same file runs on today's
 * `main@origin`, where the press draws no band and selects nothing.
 */
const desktop: Viewport = { name: 'desktop', width: 1280, height: 800, colorScheme: 'light' }

const Created = Schema.Struct({ id: Schema.String })

/** The rows, top to bottom: two pinned (`bravo`, `delta`), then the four that are only idle. */
const titles = ['Band alpha', 'Band bravo', 'Band charlie', 'Band delta', 'Band echo', 'Band foxtrot'] as const
const pinned = ['Band bravo', 'Band delta'] as const

const rowOf = (page: Page, title: string) => page.locator('#threads [data-thread]').filter({ hasText: title }).first()

describe('the band evidence', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'shoots the band held down over six rows of two state sections, light and dark on desktop',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors, invoke } = yield* openSession('[]')
          // Six rows through the app's own operations, and two of them pinned: a pin is the one mark the list draws a
          // section of its own for without a turn to run.
          const ids = new Map<string, string>()
          for (const title of titles) {
            const created = yield* invoke('threads.create', { title }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Created)))
            yield* invoke('messages.send', { thread: created.id, parts: [{ _tag: 'Text', text: title }] })
            ids.set(title, created.id)
          }
          for (const title of pinned) yield* invoke('threads.mark', { thread: ids.get(title) ?? '', pinned: true })

          /** One cell: the list as it is drawn, then a real press and drag held down while the picture is taken. */
          const cell = (scheme: 'light' | 'dark', name: string) =>
            Effect.gen(function* () {
              const page = yield* open({ ...desktop, colorScheme: scheme })
              yield* Effect.promise(() => page.locator('[data-wb-root]:not([data-wb-loading])').waitFor({ timeout: 0 }))
              // The two state sections, and every row of them: the picture is only worth taking with both drawn.
              yield* Effect.promise(() => page.locator('#section-pinned').waitFor({ state: 'attached', timeout: 0 }))
              yield* Effect.promise(() => page.locator('#section-earlier').waitFor({ state: 'attached', timeout: 0 }))
              yield* Effect.promise(() =>
                page
                  .locator('#threads [data-thread]')
                  .nth(titles.length - 1)
                  .waitFor({ state: 'attached', timeout: 0 }),
              )
              yield* listOption(page, 'select')
              const from = yield* Effect.promise(() => rowOf(page, 'Band bravo').boundingBox())
              const to = yield* Effect.promise(() => rowOf(page, 'Band charlie').boundingBox())
              if (from === null || to === null) throw new Error('the rows are drawn')
              const x = from.x + from.width / 2
              yield* Effect.promise(async () => {
                await page.mouse.move(x, from.y + from.height / 2)
                await page.mouse.down()
                await page.mouse.move(x, from.y + from.height / 2 + 10, { steps: 2 })
                await page.mouse.move(x, to.y + to.height / 2, { steps: 8 })
              })
              // Held down: the band is what the release would take, and it is this frame the picture must show.
              yield* paths.shoot(page, `drag-select-band-${name}.png`)
              yield* Effect.promise(() => page.mouse.up())
              yield* Effect.promise(() => page.close())
            })

          yield* cell('light', 'light-desktop')
          yield* invoke('config.set', { key: 'web.theme', value: { mode: 'dark', name: 'default' }, scope: 'installation' })
          yield* cell('dark', 'dark-desktop')

          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      liveTimeout,
    )
  })
})
