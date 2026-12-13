import { assert, describe, it } from '@effect/vitest'
import { expect, type Page } from '@playwright/test'
import { Effect, FileSystem, Path } from 'effect'
import { behindCheckout, git } from './checkout-fixture.ts'
import { click, notreCli, openMenu, openSession, openThreads, platform, seeText, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * Owner round 9 on the real app: the status bar's `Update · N` while the NOTREcode checkout is behind (dshfiles' Update
 * DSH), the Update NOTREcode panel it opens, an update confirmed in the page dialog, and the rail foot's Pair a phone and
 * DSH's Settings gear. The server's plugin-manager is pointed at a fixture checkout (`plugin-manager.updates`), so
 * nothing here reads or moves this repository. Screenshots under `apps/web/artifacts/statusbar/` with
 * `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const chip = '[data-notrecode-update="chip"]'
const incoming = ['feat: one', 'fix: two', 'docs: three']

/** The status row: a phone opens the drawer that carries the thread list. */
const openStatusRow = (page: Page, viewport: Viewport) =>
  Effect.gen(function* () {
    yield* openThreads(page, viewport)
    yield* seeVisible(page, chip, 15_000)
  })

describe('web: status bar update chip and rail foot', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws "Update · 3" while the checkout is behind, opens its popover and Update NOTREcode, updates after the page dialog, and pairs a phone from the rail foot',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const checkout = yield* behindCheckout(incoming)
          const { open, paths, pageErrors, home } = yield* openSession(JSON.stringify([{ text: ['Done.'] }]))
          // The running server reloads on the config change and follows the fixture from its next generation.
          yield* notreCli(home, ['plugins', 'configure', 'plugin-manager', JSON.stringify({ updates: { checkout } })])
          yield* fs.makeDirectory(path.join(paths.artifacts, 'statusbar'), { recursive: true })
          const start = yield* git(checkout, 'rev-parse', 'HEAD')

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `statusbar/${viewport.name}-${name}.png`)

            yield* openStatusRow(page, viewport)
            yield* seeText(page, chip, 'Update · 3')
            yield* shoot('01-update-chip')

            // The chip opens its popover (owner round 18): what is new and the two actions, then Open details for the panel.
            yield* Effect.promise(() => page.locator(chip).click())
            yield* seeText(page, '[data-update-popover="headline"]', '3 new revisions')
            yield* Effect.promise(() => expect(page.locator('[data-update-popover="incoming"] li')).toHaveCount(3))
            yield* shoot('01b-update-popover')
            yield* Effect.promise(() => page.locator('[data-update-popover="details"]').click())
            yield* seeText(page, '#update-headline', '3 new revisions for notrecode: review them, then Update')
            yield* Effect.promise(() => expect(page.locator('#update-incoming [data-revision]')).toHaveCount(3))
            yield* Effect.promise(() => expect(page.locator('#update-incoming [data-revision]').first()).toContainText('docs: three'))
            yield* shoot('02-update-panel')

            yield* click(page, 'button', 'Update…')
            yield* seeText(page, '#page-dialog', 'Update NOTREcode to 3 new revisions?')
            yield* Effect.promise(() => page.locator('#page-dialog-confirm').click())
            yield* seeVisible(page, '#update-applied', 15_000)
            yield* seeText(page, '#update-headline', 'notrecode is up to date with origin/main')
            // The chip follows what the panel learned: nothing waits any more.
            yield* Effect.promise(() => expect(page.locator(chip)).toHaveCount(0))
            // What finishes it: Restart server (`serve.restart`), not pressed here, which would hand this dev server's port over.
            yield* seeText(page, '#update-applied [data-update-action="restart"]', 'Restart server')
            yield* shoot('03-updated')
            assert.strictEqual(yield* git(checkout, 'rev-parse', 'HEAD'), yield* git(checkout, 'rev-parse', 'origin/main'))
            // Back behind for the next viewport.
            yield* git(checkout, 'reset', '--quiet', '--hard', start)

            // The rail foot: DSH's gear for Settings and its QR for Pair a phone, right before it.
            yield* openMenu(page, viewport)
            const pair = page.getByRole('button', { name: 'Pair a phone', exact: true })
            yield* Effect.promise(() => expect(pair).toBeVisible())
            yield* Effect.promise(() => expect(page.getByRole('button', { name: 'Settings', exact: true }).first()).toBeVisible())
            yield* shoot('04-rail-foot')
            // Owner round 35 #2: the QR opens dshfiles' popover with the code drawn inline, minted on the open.
            yield* Effect.promise(() => pair.click())
            yield* seeVisible(page, '[data-pair-phone="popover"] [data-pair-phone="qr"]', 15_000)
            yield* Effect.promise(() => expect(page.locator('[data-pair-phone="link"]')).toContainText('#login='))
            yield* shoot('05-pair-phone')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      120_000,
    )
  })
})
