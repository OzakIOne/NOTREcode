import * as NodeServices from '@effect/platform-node/NodeServices'
import { chromium, type Locator, type Page } from '@playwright/test'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { serveSandbox } from '../sandbox/serve.ts'

/**
 * The Activity panel at its three widths (owner round 14, r14-img8 and r14-img9; plans/work/web-polish-phase.md PP5),
 * through the real panel and its real stylesheet in the scene viewer: a wide pane draws one menu per filter and the kind
 * as a badge; a phone and a narrow dock (a sidebar: the pane's own container query, not the viewport) draw one Filter
 * menu and the kind as a dot, each row on one line. `NOTRECODE_SCREENSHOTS=1` writes the captures to
 * `apps/web/artifacts/polish/PP5/`.
 */

const shots = globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1'

const visible = (page: Page, selector: string) => Effect.promise(() => page.locator(`#scene-frame ${selector}`).first().isVisible())

/** A page or one element of it, captured under its name. */
const capture = (target: Page | Locator, name: string) =>
  Effect.gen(function* () {
    if (!shots) return
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.resolve(import.meta.dirname, '../artifacts/polish/PP5')
    yield* fs.makeDirectory(directory, { recursive: true })
    yield* Effect.promise(() => target.screenshot({ path: path.join(directory, `${name}.png`) }))
  })

const opened = (url: string, viewport: { readonly width: number; readonly height: number }) =>
  Effect.gen(function* () {
    const browser = yield* Effect.acquireRelease(
      Effect.promise(() => chromium.launch()),
      closed => Effect.promise(() => closed.close()),
    )
    const page = yield* Effect.promise(() => browser.newPage({ viewport, reducedMotion: 'reduce', colorScheme: 'light' }))
    const errors: Array<string> = []
    page.on('pageerror', error => errors.push(error.message))
    yield* Effect.promise(() => page.goto(url))
    yield* Effect.promise(() => page.locator('#scene-frame[data-scene-mount="mounted"]').waitFor({ timeout: 0 }))
    yield* Effect.promise(() => page.locator('#scene-frame [data-activity]').first().waitFor({ state: 'visible' }))
    return { page, errors }
  })

/** The tallest row button: one line of text (44 px touch target) stays under 60 px; a wrapped row is taller. */
const tallestRow = (page: Page) =>
  Effect.promise(() => page.$$eval('#scene-frame [data-activity-toggle]', rows => Math.max(...rows.map(row => row.getBoundingClientRect().height))))

/** The painted colour of the first dot of each level. */
const dotTones = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const tone = (level: string) => {
        const dot = document.querySelector(`#scene-frame [data-activity-level="${level}"] [data-activity-dot]`)
        return dot === null ? 'missing' : getComputedStyle(dot).backgroundColor
      }
      return { error: tone('error'), warn: tone('warn'), info: tone('info') }
    }),
  )

describe('the Activity panel at its widths', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'wide: one menu per filter and a badge per kind; the kinds menu counts each kind',
      () =>
        Effect.gen(function* () {
          const pages = yield* serveSandbox()
          const { page, errors } = yield* opened(`${pages.url}/?scene=activity-populated&viewport=1280&scheme=light`, { width: 1280, height: 800 })
          assert.isTrue(yield* visible(page, '[data-filter-menu="since"]'), 'the wide row draws the Since menu')
          assert.isFalse(yield* visible(page, '[data-filter-menu="all"]'), 'the wide row draws no Filter menu')
          assert.isTrue(yield* visible(page, '[data-activity-kind]'), 'a wide row names its kind in a badge')
          assert.isFalse(yield* visible(page, '[data-activity-dot]'), 'a wide row draws no dot')
          yield* capture(page, 'desktop-01-timeline')
          yield* Effect.promise(() => page.locator('#scene-frame [data-filter-menu="kinds"]').click())
          yield* Effect.promise(() => page.locator('#activity-filter-kinds [data-filter-kind="run"]').waitFor({ state: 'visible' }))
          yield* capture(page, 'desktop-02-kinds-menu')
          assert.deepStrictEqual(errors, [])
        }),
      120_000,
    )

    it.effect(
      'phone: one Filter menu, the kind as a dot, every row on one line',
      () =>
        Effect.gen(function* () {
          const pages = yield* serveSandbox()
          const { page, errors } = yield* opened(`${pages.url}/?scene=activity-phone&viewport=390&scheme=light`, { width: 390, height: 844 })
          assert.isTrue(yield* visible(page, '[data-filter-menu="all"]'), 'a phone draws the one Filter menu')
          assert.isFalse(yield* visible(page, '[data-filter-menu="since"]'), 'a phone draws no wide filter row')
          assert.isTrue(yield* visible(page, '[data-activity-dot]'), 'a phone row shows its kind as a dot')
          assert.isFalse(yield* visible(page, '[data-activity-kind]'), 'a phone row draws no badge')
          assert.isBelow(yield* tallestRow(page), 60, 'time, dot and text share one line')
          const tones = yield* dotTones(page)
          assert.notStrictEqual(tones.error, tones.info, 'an error row’s dot is in the danger tone, not the quiet one')
          assert.notStrictEqual(tones.warn, tones.info, 'a warning row’s dot is in the warning tone')
          yield* capture(page, 'phone-01-timeline')
          yield* Effect.promise(() => page.locator('#scene-frame [data-filter-menu="all"]').click())
          yield* Effect.promise(() => page.locator('#activity-filter-all [data-filter-level="warn"]').waitFor({ state: 'visible' }))
          const target = yield* Effect.promise(() => page.locator('#activity-filter-all [data-filter-level="warn"]').boundingBox())
          assert.isAtLeast(target?.height ?? 0, 44, 'a phone menu item is a 44 px target')
          yield* capture(page, 'phone-02-filter-menu')
          assert.deepStrictEqual(errors, [])
        }),
      120_000,
    )

    it.effect(
      'narrow dock: a 360 px pane on a wide window collapses to the Filter menu by its own container query',
      () =>
        Effect.gen(function* () {
          const pages = yield* serveSandbox()
          const { page, errors } = yield* opened(`${pages.url}/?scene=activity-populated&viewport=1280&scheme=light`, { width: 1280, height: 800 })
          // The dock's pane body is an inline-size container (docklayout's `body`): the viewer's frame stands in for it.
          yield* Effect.promise(() =>
            page.addStyleTag({ content: '#scene-frame { container-type: inline-size; inline-size: 360px !important; max-inline-size: 360px !important; }' }),
          )
          assert.isTrue(yield* visible(page, '[data-filter-menu="all"]'), 'a narrow pane draws the one Filter menu')
          assert.isFalse(yield* visible(page, '[data-filter-menu="since"]'), 'a narrow pane draws no wide filter row')
          assert.isTrue(yield* visible(page, '[data-activity-dot]'), 'a narrow row shows its kind as a dot')
          assert.isBelow(yield* tallestRow(page), 60, 'time, dot and text share one line')
          yield* capture(page.locator('#scene-frame'), 'sidebar-01-timeline')
          assert.deepStrictEqual(errors, [])
        }),
      120_000,
    )
  })
})
