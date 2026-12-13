import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Schema } from 'effect'
import { fill, openSession, openThreads, platform, seeText, type Viewport } from '@notrecode/web-testing'

/**
 * DSH's project picker over the thread list: every project, or one chosen from a list the person can search; the choice
 * reads that project's threads (`threads.list { project }`) and stays in the address bar. Opening it puts the caret in
 * its search, the arrows and Enter pick without the mouse, and Escape gives focus back to the button. The list is an
 * opaque card in the top layer: the rows behind it never draw over it (the owner's "text going on top").
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const Created = Schema.Struct({ id: Schema.String })

/** Waits for the caret to reach the element `id`: the kit moves it once the popup has opened or closed. */
const seeFocus = (page: Page, id: string) => Effect.promise(() => page.waitForFunction(id => document.activeElement?.id === id, id, { timeout: 5_000 }))

/** The kit has placed the open popup once it wrote the anchor's size on the positioner; before that it is see-through. */
const placed = (page: Page) =>
  Effect.promise(() =>
    page.waitForFunction(
      () => {
        const popup = document.getElementById('thread-project-menu')
        const width = popup?.parentElement?.style.getPropertyValue('--anchor-width') ?? ''
        return popup !== null && popup.checkVisibility() && width !== '' && width !== '0px'
      },
      null,
      { timeout: 5_000 },
    ),
  )

/** What the page draws at the popup's centre and at each of its rows: the popup itself, never a thread row behind it. */
const coveredByPopup = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const popup = document.getElementById('thread-project-menu')
      if (popup === null) return false
      const points = [popup, ...popup.querySelectorAll('[data-project-option]')].map(element => {
        const rect = element.getBoundingClientRect()
        return [rect.x + rect.width / 2, rect.y + rect.height / 2] as const
      })
      return points.every(([x, y]) => popup.contains(document.elementFromPoint(x, y)))
    }),
  )

describe('web: the thread list project picker', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'searches the projects, narrows the list to the one picked, and goes back to every project',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const alpha = yield* fs.makeTempDirectoryScoped({ prefix: 'alpha-' })
          const beta = yield* fs.makeTempDirectoryScoped({ prefix: 'beta-' })
          const { open, paths, pageErrors } = yield* openSession('[]')
          const page = yield* open(viewports[0] ?? { name: 'desktop', width: 1280, height: 800 })
          const server = (yield* Effect.promise(() => page.locator('meta[name="notrecode-server"]').getAttribute('content'))) ?? ''
          const token = (yield* Effect.promise(() => page.locator('meta[name="notrecode-token"]').getAttribute('content'))) ?? ''
          const invoke = (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
          // A thread with its first message, as a person's threads are (one nothing was sent in is an empty draft).
          const create = (title: string, project: string) =>
            invoke('threads.create', { title, project }).pipe(
              Effect.flatMap(body => Schema.decodeUnknownEffect(Schema.fromJsonString(Created))(body)),
              Effect.tap(created => invoke('messages.send', { thread: created.id, parts: [{ _tag: 'Text', text: title }] })),
            )
          yield* create('Alpha task', alpha)
          yield* create('Beta task', beta)
          yield* seeText(page, '#threads', 'Beta task')
          yield* seeText(page, '#threads', 'Alpha task')

          for (const viewport of viewports) {
            yield* Effect.promise(() => page.setViewportSize({ width: viewport.width, height: viewport.height }))
            yield* openThreads(page, viewport)
            yield* Effect.promise(() => page.locator('#thread-project').click())
            yield* placed(page)
            yield* seeText(page, '#thread-project-menu', beta.split('/').at(-1) ?? beta)
            assert.isTrue(yield* coveredByPopup(page), `the popup is on top of the rows at ${viewport.name} width`)
            yield* paths.shoot(page, `thread-list/project-picker-${viewport.name}.png`)
            yield* Effect.promise(() => page.keyboard.press('Escape'))
          }
          yield* Effect.promise(() => page.setViewportSize({ width: 1280, height: 800 }))
          yield* seeText(page, '#threads', 'Alpha task')

          // Opening it puts the caret in its search, over an opaque card the rows never draw through.
          yield* Effect.promise(() => page.locator('#thread-project').click())
          yield* placed(page)
          yield* seeFocus(page, 'thread-project-search')
          assert.isTrue(yield* coveredByPopup(page), 'the popup is on top at its centre and at every row')
          // Escape closes it and gives the caret back to the button.
          yield* Effect.promise(() => page.keyboard.press('Escape'))
          yield* Effect.promise(() => page.locator('#thread-project-menu').waitFor({ state: 'hidden', timeout: 5_000 }))
          yield* seeFocus(page, 'thread-project')

          // The keyboard alone: ArrowDown opens it, typing narrows, the arrows move, Enter picks.
          yield* Effect.promise(() => page.keyboard.press('ArrowDown'))
          yield* placed(page)
          yield* seeFocus(page, 'thread-project-search')
          yield* Effect.promise(() => page.keyboard.type('beta'))
          yield* Effect.promise(() => page.locator(`[data-project-option="${beta}"][data-highlighted]`).waitFor({ timeout: 5_000 }))
          yield* Effect.promise(() => page.keyboard.press('Enter'))
          yield* seeText(page, '#thread-project', beta.split('/').at(-1) ?? beta)
          yield* Effect.promise(() => page.locator('#threads', { hasText: 'Alpha task' }).waitFor({ state: 'detached', timeout: 10_000 }))

          yield* Effect.promise(() => page.locator('#thread-project').click())
          yield* fill(page, '#thread-project-search', 'alpha')
          yield* Effect.promise(() => page.locator(`[data-project-option="${alpha}"]`).click())
          yield* seeText(page, '#thread-project', alpha.split('/').at(-1) ?? alpha)
          yield* Effect.promise(() => page.locator('#threads', { hasText: 'Beta task' }).waitFor({ state: 'detached', timeout: 10_000 }))
          yield* seeText(page, '#threads', 'Alpha task')
          assert.include(decodeURIComponent(page.url()), `project=${alpha}`, 'the choice is in the address bar')

          yield* Effect.promise(() => page.locator('#thread-project').click())
          yield* Effect.promise(() => page.locator('[data-project-option="all"]').click())
          yield* seeText(page, '#threads', 'Beta task')
          assert.notInclude(page.url(), 'project=')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium.
      60_000,
    )
  })
})
