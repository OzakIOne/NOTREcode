import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { openSession, platform, webmcpBrowser, type Viewport } from './dev-session.ts'
import { pairedTools } from './paired-page.ts'

/**
 * Discover's filter column, on the real app (owner r75, the Steam store's Narrow by …): a checkbox column on the RIGHT,
 * one group per facet with a count by every box, and the boxes are the panel's own URL state, so two Discover panels
 * filter independently (plugin rules 7 and 8). Each card carries its version and the day its source last changed. On a
 * 390 px phone the column becomes a sheet behind the toolbar's Filters button.
 *
 * Screenshots under `apps/web/artifacts/r75-ui/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const Opened = Schema.Struct({
  layout: Schema.Struct({
    groups: Schema.Array(Schema.Struct({ id: Schema.String, panels: Schema.Array(Schema.Struct({ id: Schema.String, kind: Schema.String })) })),
  }),
})

/** A page call's layout, from its structured answer or the JSON text it prints: `page.state` answers both ways. */
const groupsOf = (answer: { readonly content: ReadonlyArray<{ readonly text: string }>; readonly structuredContent?: unknown }) =>
  Schema.decodeUnknownSync(Opened)(answer.structuredContent ?? JSON.parse(answer.content.map(part => part.text).join(''))).layout.groups

const discoverPanels = (answer: Parameters<typeof groupsOf>[0]) =>
  groupsOf(answer)
    .flatMap(group => group.panels)
    .filter(panel => panel.kind === 'discover')
    .map(panel => panel.id)

/** The Discover panels the page has open, and one more: a copy of the first (Open another in a tab, `layout.openCopy`). */
const openDiscover = (page: Page, tools: Effect.Success<ReturnType<typeof pairedTools>>) =>
  Effect.gen(function* () {
    const state = yield* tools.call('page.state')
    const opened = discoverPanels(state)
    if (opened.length === 0) {
      const main = groupsOf(state).find(group => group.panels.some(panel => panel.kind === 'thread'))
      yield* tools.call('page.layout.open', main === undefined ? { kind: 'discover' } : { kind: 'discover', to: { _tag: 'Center', group: main.id } })
    }
    const one = discoverPanels(yield* tools.call('page.state'))
    assert.isAtLeast(one.length, 1, 'the page draws a Discover panel')
    // The focused tab becomes Discover, so Open another in a tab copies it into a second panel with its own state.
    yield* tools.call('page.layout.open', { kind: 'discover' })
    yield* tools.call('page.tab.layout', { action: 'openCopy' })
    const copy = discoverPanels(yield* tools.call('page.state'))
    const id = copy.find(candidate => candidate !== one[0])
    assert.isDefined(id, 'Open another in a tab made a second Discover panel')
    yield* Effect.promise(() =>
      page
        .locator(`[data-wb-body="${id ?? ''}"] #discover-search`)
        .first()
        .waitFor({ timeout: 30_000 }),
    )
    return { first: one[0] ?? '', second: id ?? '' }
  })

const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

/** Waits for the first of a selector's matches: a grid has many cards, a column many boxes. */
const seeAny = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().waitFor({ timeout: 15_000 }))

describe('web: Discover’s filter column', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'two Discover panels keep their own checkboxes in their own URL state, cards carry a version and an updated day, and a phone gets the sheet',
      () =>
        Effect.gen(function* () {
          const { open, paths, pageErrors } = yield* openSession('[]', { browserArgs: webmcpBrowser })
          if (globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1') {
            const fs = yield* FileSystem.FileSystem
            const path = yield* Path.Path
            yield* fs.makeDirectory(path.join(paths.artifacts, 'r75-ui'), { recursive: true })
          }
          const desktop: Viewport = { name: 'desktop', width: 1280, height: 860 }
          const page = yield* open(desktop)
          const tools = yield* pairedTools(page, desktop)
          // The tab, shown: a Discover tab that is not the active one draws no body at all.
          yield* tools.call('page.layout.open', { kind: 'discover' })
          let first = discoverPanels(yield* tools.call('page.state'))[0]
          if (first === undefined) first = (yield* openDiscover(page, tools)).first
          // The whole window for the group Discover sits in: the column needs the room a page has, not a 420 px split.
          yield* tools.call('page.tab.layout', { panel: first, action: 'maximize' })
          const body = (id: string) => `[data-wb-body="${id}"]`

          // One full-width panel: the column on the right, one group per facet, a count by each box.
          const column = `${body(first)} [data-part="discover-filters"]`
          yield* seeAny(page, `${column} [data-filter-group="categories"]`)
          yield* seeAny(page, `${column} [data-filter-group="states"] [data-filter-option="on"]`)
          yield* seeAny(page, `${column} [data-filter-group="sources"] [data-filter-option="builtin"]`)
          // A card carries its version and when its source last changed (this checkout's catalog has a git history).
          yield* seeAny(page, `${body(first)} [data-plugin] [data-plugin-version]`)
          yield* seeAny(page, `${body(first)} [data-plugin] [data-plugin-updated]`)
          const updated = yield* Effect.promise(() =>
            page
              .locator(`${body(first)} [data-plugin] [data-plugin-updated]`)
              .first()
              .innerText(),
          )
          assert.match(updated, /^Updated \d{1,2} [A-Z][a-z]{2} \d{4}$/u, `a card says when its source changed (${updated})`)
          const version = yield* Effect.promise(() =>
            page
              .locator(`${body(first)} [data-plugin] [data-plugin-version]`)
              .first()
              .innerText(),
          )
          assert.match(version, /^v\d/u, `a card says its version (${version})`)
          yield* paths.shoot(page, 'r75-ui/filters-1280.png')

          // A box narrows this panel's grid, and only its own URL state names it.
          const before = yield* Effect.promise(() => page.locator(`${body(first)} [data-plugin]`).count())
          yield* Effect.promise(() => page.locator(`${column} [data-filter-option="off"]`).click())
          yield* Effect.promise(() => page.locator(`${column} [data-filter-option="on"]`).waitFor())
          const after = yield* Effect.promise(() => page.locator(`${body(first)} [data-plugin]`).count())
          assert.isBelow(after, before, 'a checked state box narrows the grid')
          const url = yield* Effect.promise(() => page.evaluate(() => globalThis.location.search))
          assert.include(url, `p.discover.${first}.states=off`, 'the box is this panel’s own URL state')

          // A copy opened from it (Open another in a tab) starts on its own defaults, not on the first panel's boxes:
          // each instance keeps its own under its own URL names (plugin rules 7 and 8).
          const { second } = yield* openDiscover(page, tools)
          yield* seeAny(page, `${body(second)} [data-plugin]`)
          const all = yield* Effect.promise(() => page.locator(`${body(second)} [data-plugin]`).count())
          yield* paths.shoot(page, 'r75-ui/filters-two-1280.png')
          assert.isAbove(all, after, 'the copy draws the whole catalog, not the first panel’s narrowed list')
          const copied = yield* Effect.promise(() => page.evaluate(() => globalThis.location.search))
          assert.include(copied, `p.discover.${first}.states=off`, 'the first panel keeps its box')
          assert.notInclude(copied, `p.discover.${second}.states`, 'the copy writes no box of the first panel’s')
          yield* Effect.promise(() => page.close())

          // A phone: no column, a Filters button, the same boxes in a sheet, and an apply that says what it leaves.
          const small = yield* open(phone)
          const smallTools = yield* pairedTools(small, phone)
          const opened = yield* openDiscover(small, smallTools)
          const only = opened.second
          yield* Effect.promise(() => small.locator(`${body(only)} #discover-filters-toggle`).click())
          yield* seeAny(small, `${body(only)} [data-part="discover-sheet"]`)
          yield* paths.shoot(small, 'r75-ui/filters-390-sheet.png')
          yield* Effect.promise(() => small.locator(`${body(only)} [data-part="discover-sheet"] [data-filter-option="off"]`).click())
          const apply = yield* Effect.promise(() => small.locator(`${body(only)} [data-part="discover-sheet-apply"]`).innerText())
          assert.match(apply, /^Show \d+ plugins?$/u, `the sheet says what it leaves (${apply})`)
          yield* Effect.promise(() => small.locator(`${body(only)} [data-part="discover-sheet-apply"]`).click())
          yield* seeAny(small, `${body(only)} [data-plugin]`)
          const phoneUrl = yield* Effect.promise(() => small.evaluate(() => globalThis.location.search))
          assert.include(phoneUrl, `p.discover.${only}.states=off`, 'the sheet wrote the panel’s own state')
          yield* paths.shoot(small, 'r75-ui/filters-390.png')
          yield* Effect.promise(() => small.close())
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium at two viewports, with two panels read over WebMCP.
      180_000,
    )
  })
})
