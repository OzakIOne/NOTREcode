import { assert, describe, it } from '@effect/vitest'
import { desktop, phone, platform, servedSession, shootInto } from '@notrecode/web-plugin/testing'
import type { Page } from '@playwright/test'
import { Effect, Path } from 'effect'
import { lookOnlyNotice } from '../src/open-board.ts'

/**
 * Somebody who may read the boards but not draw on them opens one: opening to draw writes the board's first copy, so the
 * server refuses it, and the page still shows the drawing to look at, with the reason above it, never an error alone.
 * A real `notre serve` and a teammate with the viewer role. Pictures under `plugins/whiteboard/artifacts/` with
 * `NOTRECODE_SCREENSHOTS=1`.
 */

const waitFor = (page: Page, selector: string, state: 'visible' | 'attached' = 'visible') =>
  Effect.promise(() => page.locator(selector).first().waitFor({ state, timeout: 60_000 }))

describe('web: a board opened by somebody who may only look', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'shows the drawing and why it takes no strokes, at 1280 and 390 px',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const shoot = shootInto({ directory: path.resolve(import.meta.dirname, '..', 'artifacts') })
          const { call, loginLink, open, pageErrors } = yield* servedSession({
            guests: ['mate'],
            plugins: { whiteboard: { enabled: true, config: {} }, 'shared-panels': { enabled: true, config: {} } },
          })
          yield* call('owner', 'participants.set', { name: 'Sam' })
          yield* call('mate', 'participants.set', { name: 'Lee' })
          yield* call('owner', 'orgs.create', { id: 'acme', name: 'Acme' })
          yield* call('owner', 'members.add', { org: 'acme', participant: 'mate', role: 'viewer' })
          yield* call('owner', 'whiteboard.create', {
            title: 'Login flow',
            shapes: [
              { kind: 'rectangle', id: 'client', text: 'Client' },
              { kind: 'rectangle', id: 'server', text: 'Server' },
              { kind: 'arrow', from: 'client', to: 'server' },
            ],
          })

          for (const viewport of [desktop, phone]) {
            const lee = yield* open(viewport, `lee ${viewport.name}`)
            const link = yield* loginLink('mate')
            yield* Effect.promise(() => lee.goto(link))
            // A phone draws the connection dot in the Search screen's App group, parked while that screen is shut: there, not visible.
            yield* waitFor(lee, '#connection[data-status="connected"]', 'attached')
            yield* Effect.promise(() => lee.goto(new URL('/?view=whiteboard', link).href))
            yield* waitFor(lee, '[data-board-action="open"]')
            yield* Effect.promise(() => lee.locator('[data-board-action="open"]').first().click())
            yield* waitFor(lee, '[data-board-canvas] canvas')
            yield* Effect.promise(() => lee.getByText(lookOnlyNotice).first().waitFor({ state: 'visible', timeout: 30_000 }))
            // The editor is in view mode: no drawing tools.
            assert.strictEqual(yield* Effect.promise(() => lee.locator('[data-board-canvas] [data-testid="toolbar-rectangle"]').count()), 0)
            // Nor the editor's pencil to leave view mode, which a phone draws: it would press to nothing.
            assert.isFalse(yield* Effect.promise(() => lee.locator('[data-board-canvas] .disable-view-mode').isVisible()), 'no pencil to leave view mode')
            yield* shoot(lee, `wb-look-only-${viewport.name}.png`)
          }
          // Somebody who may draw opens the same board on a phone: the tools are there and the board is not look-only.
          const sam = yield* open(phone, 'sam phone')
          const samLink = yield* loginLink('owner')
          yield* Effect.promise(() => sam.goto(samLink))
          yield* waitFor(sam, '#connection[data-status="connected"]', 'attached')
          yield* Effect.promise(() => sam.goto(new URL('/?view=whiteboard', samLink).href))
          yield* waitFor(sam, '[data-board-action="open"]')
          yield* Effect.promise(() => sam.locator('[data-board-action="open"]').first().click())
          yield* waitFor(sam, '[data-board-canvas] canvas')
          yield* waitFor(sam, '[data-board-canvas] [data-testid="toolbar-rectangle"]', 'attached')
          assert.strictEqual(yield* Effect.promise(() => sam.locator('[data-board-look-only]').count()), 0, 'a board you may draw on is not look-only')
          assert.strictEqual(yield* Effect.promise(() => sam.getByText(lookOnlyNotice).count()), 0)
          assert.deepStrictEqual([...pageErrors], [])
        }),
      240_000,
    )
  })
})
