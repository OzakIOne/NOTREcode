import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { Page } from '@playwright/test'
import { openSession, platform, pressKey, seeAttached, type Viewport } from '@notrecode/web-testing'

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const focusedId = (page: Page) => Effect.promise(() => page.evaluate(() => document.activeElement?.id ?? ''))
const waitFocused = (page: Page, id: string) =>
  Effect.promise(() => page.waitForFunction(expected => document.activeElement?.id === expected, id, { timeout: 5_000 }))
const activeRow = (page: Page) => Effect.promise(() => page.locator('#palette-list [aria-selected="true"]').getAttribute('data-value'))

describe('web: the command palette is an Effect UI body the shell opens', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      '⌘K focuses its field, the arrows move the highlight, Enter runs the row, Escape closes it and gives the focus back',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Done.'] }]))
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `palette-${viewport.name}-${name}.png`)
            yield* seeAttached(page, '#message-draft')
            // A thread of its own first (the desktop pass makes it): the palette opens on it under Recent threads.
            if (viewport.name === 'desktop') {
              yield* Effect.promise(() => page.locator('#message-draft').first().fill('Plan the palette redesign'))
              yield* pressKey(page, 'Enter')
              yield* seeAttached(page, 'text=Done.')
            }
            yield* Effect.promise(() => page.locator('#message-draft').first().focus())

            yield* pressKey(page, 'ControlOrMeta+k')
            yield* seeAttached(page, '#palette-list [data-value="action:settings.open"]')
            yield* waitFocused(page, 'palette-input')
            const first = yield* activeRow(page)
            yield* pressKey(page, 'ArrowDown')
            const second = yield* activeRow(page)
            assert.notStrictEqual(second, first, 'ArrowDown moves the highlight')
            yield* pressKey(page, 'ArrowUp')
            assert.strictEqual(yield* activeRow(page), first, 'ArrowUp moves it back')
            // DSH's tabs over the rows, the plugins' scopes after Everything; the thread just made is a recent row.
            yield* seeAttached(page, '#palette-tab-everything[aria-selected="true"]')
            yield* seeAttached(page, '#palette-tab-threads-threads')
            yield* seeAttached(page, '#palette-list [data-value^="scope:threads.threads:"]')
            // Linear's 640 px at a laptop width (Raycast 750, VS Code 600), growing to 720 on a wide screen; a phone's full width.
            const width = yield* Effect.promise(() => page.locator('#palette').evaluate(element => element.getBoundingClientRect().width))
            assert.strictEqual(Math.round(width), viewport.name === 'desktop' ? 640 : 374, 'the palette is as wide as the references at this viewport')
            yield* shoot('01-open')

            // `t:` opens the Threads tab with what follows as its query; Backspace in the empty field goes back.
            yield* waitFocused(page, 'palette-input')
            yield* Effect.promise(() => page.keyboard.type('t:'))
            yield* seeAttached(page, '#palette-tab-threads-threads[aria-selected="true"]')
            yield* Effect.promise(() => page.keyboard.type('palette'))
            yield* seeAttached(page, '#palette-list [data-value^="scope:threads.threads:"] mark >> nth=0')
            yield* shoot('03-threads-tab')
            yield* Effect.promise(() => page.locator('#palette-input').fill(''))
            yield* pressKey(page, 'Backspace')
            yield* seeAttached(page, '#palette-tab-everything[aria-selected="true"]')

            // Linear's nested page: Change theme… opens its rows, named beside the field.
            yield* Effect.promise(() => page.locator('#palette-list [data-value="action:theme.choose:page"]').click())
            yield* seeAttached(page, '#palette-tab-page[aria-selected="true"]')
            yield* seeAttached(page, '#palette-list [data-value="action:theme.choose:dark"]')
            yield* shoot('04-theme-page')
            yield* waitFocused(page, 'palette-input')
            yield* pressKey(page, 'Backspace')
            yield* seeAttached(page, '#palette-tab-everything[aria-selected="true"]')

            // VS Code's `?`: every prefix the scopes contribute, and `>`, as rows; the empty field names them on one line.
            yield* seeAttached(page, '#palette-prefix-hint')
            yield* Effect.promise(() => page.keyboard.type('?'))
            yield* seeAttached(page, '#palette-list [data-value="prefix:t"]')
            yield* seeAttached(page, '#palette-list [data-value="prefix:>"]')
            yield* shoot('05-prefixes')
            yield* Effect.promise(() => page.locator('#palette-list [data-value="prefix:t"]').click())
            yield* seeAttached(page, '#palette-tab-threads-threads[aria-selected="true"]')
            yield* waitFocused(page, 'palette-input')
            yield* pressKey(page, 'Backspace')
            yield* seeAttached(page, '#palette-tab-everything[aria-selected="true"]')

            // Escape closes it and the composer it was opened from has the focus again.
            yield* pressKey(page, 'Escape')
            yield* Effect.promise(() => page.locator('#palette-layer').waitFor({ state: 'detached', timeout: 5_000 }))
            yield* waitFocused(page, 'message-draft')
            assert.strictEqual(yield* focusedId(page), 'message-draft')

            // Owner round 35 #8: "plugin" leads with Settings › Plugins, not Open settings.
            yield* pressKey(page, 'ControlOrMeta+k')
            yield* waitFocused(page, 'palette-input')
            yield* Effect.promise(() => page.keyboard.type('plugin'))
            yield* seeAttached(page, '#palette-list [aria-selected="true"][data-value="action:settings.section:plugins"]')
            yield* shoot('06-plugin')
            yield* pressKey(page, 'Escape')
            yield* Effect.promise(() => page.locator('#palette-layer').waitFor({ state: 'detached', timeout: 5_000 }))

            // A query narrows the rows; Enter runs the highlighted one: Settings opens, in the URL as a person would share it.
            yield* pressKey(page, 'ControlOrMeta+k')
            yield* waitFocused(page, 'palette-input')
            yield* Effect.promise(() => page.keyboard.type('settings'))
            yield* seeAttached(page, '#palette-list [aria-selected="true"][data-value="action:settings.open"]')
            yield* shoot('02-query')
            yield* pressKey(page, 'Enter')
            yield* Effect.promise(() => page.locator('#palette-layer').waitFor({ state: 'detached', timeout: 5_000 }))
            yield* Effect.promise(() => page.waitForURL(url => url.searchParams.has('settings'), { timeout: 5_000 }))
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then two viewports of two palette opens.
      60_000,
    )
  })
})
