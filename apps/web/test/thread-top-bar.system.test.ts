import { assert, describe, it } from '@effect/vitest'
import { jj } from '@notrecode/kernel-test/child'
import { Effect, FileSystem, Path } from 'effect'
import { fill, openSession, platform, press, seeAttached, seeText, type Viewport } from '@notrecode/web-testing'

/**
 * DSH's top bar over the thread (owner round 4, r4-img8): the workspace chip (workspace-jj's header item) names where the
 * thread works and opens its history; the bar ends with the right panel's toggle.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

/** A real JJ repository: a thread started in it gets its own workspace. */
const makeProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const project = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-top-bar-' })
  yield* jj({ args: ['git', 'init'], cwd: project })
  yield* fs.writeFileString(path.join(project, 'README.md'), 'base\n')
  yield* jj({ args: ['describe', '-m', 'base'], cwd: project })
  yield* jj({ args: ['bookmark', 'create', 'main', '-r', '@'], cwd: project })
  yield* jj({ args: ['new'], cwd: project })

  return project
})

describe("web: DSH's top bar over the thread", () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'carries the workspace chip, empty for a thread in the project, and toggles the right panel',
      () =>
        Effect.gen(function* () {
          const project = yield* makeProject
          const { open, paths, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Hi.'] }]), { devArgs: ['--project', project] })
          const page = yield* open(desktop)
          yield* fill(page, '#message-draft', 'First')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'Hi.')
          // The header names the model the thread runs on (owner round 8; ai-accounts' route chip), re-read once the answer landed.
          yield* Effect.promise(() => page.locator('[data-route-chip="scripted/default"]').waitFor({ timeout: 15_000 }))
          // A thread with no workspace of its own (it works in the project): workspace-jj's chip draws nothing.
          yield* seeAttached(page, '[data-wb-slot-item="workspace-jj.chip"] [data-workspace-chip="none"]')
          yield* paths.shoot(page, 'web-thread-ux/top-bar-desktop.png')

          // The ⋯ opens the thread tab's own menu (pin, rename, status, copy, mention…) under itself.
          yield* Effect.promise(() => page.locator('#thread-menu').click())
          yield* Effect.promise(() =>
            page.waitForFunction(
              () => {
                const popup = document.querySelector('[data-tab-menu]')
                const button = document.querySelector('#thread-menu')
                const placed = popup?.closest('[style*="--anchor-width"]') !== null && popup !== null
                if (!placed || popup === null || button === null) return false
                const below = popup.getBoundingClientRect().top >= button.getBoundingClientRect().bottom - 1
                const near = Math.abs(popup.getBoundingClientRect().right - button.getBoundingClientRect().right) < 260
                return below && near
              },
              null,
              { timeout: 10_000 },
            ),
          )
          yield* Effect.promise(() => page.locator('[data-tab-menu-item="rename"]').waitFor({ timeout: 5_000 }))
          yield* paths.shoot(page, 'web-thread-ux/top-bar-thread-menu-desktop.png')
          yield* Effect.promise(() => page.keyboard.press('Escape'))

          // The bar's last control shows and hides the right panel; with nothing docked there it is not drawn (owner round 33).
          assert.strictEqual(yield* Effect.promise(() => page.locator('#right-panel-toggle').count()), 0)
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process on a scratch jj repository, Chromium and one scripted turn.
      120_000,
    )
  })
})
