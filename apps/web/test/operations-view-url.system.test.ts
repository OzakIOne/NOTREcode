import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { panelsOf, stateOf } from './all-kinds-session.ts'
import { openSession, platform, seeAttached, type Viewport, webmcpBrowser } from './dev-session.ts'
import { pairedTools } from './paired-page.ts'

/**
 * Two Operations panels keep their own Table | Graph view (golden rule 7) in the address bar, on the real dev app at
 * 1280 and 390 px: the frame asks the page to keep its pick (`mao.url`), the page writes it under that panel's own name
 * (`p.compositions.<panel>.view`, the default Table left out), and a reload hands each frame its own view back.
 * `NOTRECODE_SCREENSHOTS=1` writes `apps/web/artifacts/operations-view-url-<viewport>.png`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const viewOf = (page: Page, panel: string) => new URL(page.url()).searchParams.get(`p.compositions.${panel}.view`)

/** Opens one plan in a panel's frame and waits for it drawn as `view` (a graph, or the table). */
const seePlan = (page: Page, panel: string, view: 'table' | 'graph') =>
  Effect.promise(async () => {
    const frame = page.frameLocator(`[data-wb-body="${panel}"] iframe`)
    await frame.locator('[data-namespace="threads"] .group-head').click({ timeout: 30_000 })
    await frame.locator('[data-operation="threads.create"] .op').click()
    await frame.locator(`[data-operation="threads.create"] .plan ${view === 'graph' ? '.graph' : 'table'}`).waitFor({ timeout: 30_000 })
  })

describe('web: Operations keeps each panel’s Table | Graph view in the address bar', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'two Operations panels: switching one to Graph leaves the other a table, and a reload restores both',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([]), {
            browserArgs: webmcpBrowser,
            env: { NOTRECODE_WEB_ENABLE: 'compositions' },
          })
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const { call } = yield* pairedTools(page, viewport)
            const show = (panel: string) =>
              Effect.gen(function* () {
                yield* call('page.layout.activate', { panel })
                yield* seeAttached(page, `[data-wb-body="${panel}"] iframe`)
              })
            const opened = yield* call('page.layout.open', { kind: 'compositions.operations', params: {} })
            assert.isFalse(opened.isError, opened.content[0]?.text ?? '')
            const first = panelsOf(stateOf(opened)).find(each => each.kind === 'compositions.operations')?.id ?? ''
            const copied = yield* call('page.layout.move', { panel: first, to: { _tag: 'Root', edge: 'right' }, copy: true })
            assert.isFalse(copied.isError, copied.content[0]?.text ?? '')
            const second = panelsOf(stateOf(copied)).find(each => each.kind === 'compositions.operations' && each.id !== first)?.id ?? ''
            assert.notStrictEqual(second, '', 'a second Operations panel')

            yield* show(first)
            yield* seePlan(page, first, 'table')
            yield* Effect.promise(() =>
              page
                .frameLocator(`[data-wb-body="${first}"] iframe`)
                .locator('[data-operation="threads.create"] .plan-head')
                .getByRole('button', { name: 'Graph', exact: true })
                .click(),
            )
            yield* Effect.promise(() => page.waitForFunction(name => new URL(location.href).searchParams.get(name) === 'graph', `p.compositions.${first}.view`))
            assert.isNull(viewOf(page, second), 'the other panel keeps the default, left out of the address')
            yield* show(second)
            yield* seePlan(page, second, 'table')

            // The layout reaches the kernel before the reload, so both panels come back (`docklayout.set`).
            yield* Effect.promise(() => page.locator('[data-wb-root][data-wb-saved="true"]').waitFor({ timeout: 30_000 }))
            yield* Effect.promise(() => page.reload())
            yield* seeAttached(page, '#connection[data-status="connected"]')
            const again = yield* pairedTools(page, viewport)
            const restored = panelsOf(stateOf(yield* again.call('page.layout.activate', { panel: first })))
            assert.includeMembers(
              restored.map(each => each.id),
              [first, second],
              `both Operations panels come back: ${restored.map(each => `${each.id}:${each.kind}`).join(' ')}`,
            )
            yield* again.call('page.layout.activate', { panel: first })
            yield* seeAttached(page, `[data-wb-body="${first}"] iframe`)
            yield* seePlan(page, first, 'graph')
            yield* paths.shoot(page, `operations-view-url-${viewport.name}.png`)
            yield* again.call('page.layout.activate', { panel: second })
            yield* seeAttached(page, `[data-wb-body="${second}"] iframe`)
            yield* seePlan(page, second, 'table')
            assert.strictEqual(viewOf(page, first), 'graph')
            yield* again.call('page.layout.reset', {})
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process, then two frames opened, driven and reloaded in two viewports.
      240_000,
    )
  })
})
