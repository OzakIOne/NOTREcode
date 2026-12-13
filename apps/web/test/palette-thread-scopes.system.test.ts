import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem } from 'effect'
import { openSession, platform, pressKey, seeAttached, type Viewport } from '@notrecode/web-testing'

/**
 * The palette's tabs with a thread focused: a scope that needs a thread (Files, `f:`) is on offer, and a second open
 * draws the tabs it last knew at once instead of only Everything until its read answers (lead decision 2026-12-04).
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

const tabs = (page: import('@playwright/test').Page) =>
  Effect.promise(() => page.locator('#palette [role="tablist"] [role="tab"]').evaluateAll(nodes => nodes.map(node => node.id)))

describe('web: the palette’s tabs with a thread focused', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'offers Files with a thread focused, and a second open keeps the tabs it knew',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const project = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-palette-project-' })
          yield* fs.writeFileString(`${project}/notes.md`, '# notes\n')
          // The file tools load with a project: a server started in a folder, as `notre` in a repository is.
          const { open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Done.'] }]), { devArgs: ['--project', project] })
          const page = yield* open(desktop)
          yield* Effect.promise(() => page.locator('#message-draft').first().fill('Plan the palette tabs'))
          yield* pressKey(page, 'Enter')
          yield* seeAttached(page, 'text=Done.')
          yield* Effect.promise(() => page.locator('#message-draft').first().focus())

          yield* pressKey(page, 'ControlOrMeta+k')
          yield* seeAttached(page, '#palette-tab-threads-threads')
          yield* seeAttached(page, '#palette-tab-tools-core-files')
          const first = yield* tabs(page)
          yield* pressKey(page, 'Escape')
          yield* Effect.promise(() => page.locator('#palette-layer').waitFor({ state: 'detached', timeout: 5_000 }))

          // The second open draws the same tabs in its first frame, before any read answers.
          yield* pressKey(page, 'ControlOrMeta+k')
          const reopened = yield* Effect.promise(() =>
            page
              .waitForFunction(() => document.querySelectorAll('#palette [role="tablist"] [role="tab"]').length > 0, undefined, { timeout: 5_000 })
              .then(() => page.locator('#palette [role="tablist"] [role="tab"]').evaluateAll(nodes => nodes.map(node => node.id))),
          )
          assert.deepStrictEqual(reopened, first, 'the reopened palette draws the tabs it knew, with no flicker to Everything alone')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, one turn and two palette opens.
      90_000,
    )
  })
})
