import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fill, openSession, platform, pressKey, seeAttached, seeVisible, text, type Viewport } from '@notrecode/web-testing'

/**
 * The Evals panel on the real dev app, at 1280 and 390 px: the palette opens the plugin-contributed kind, the panel lists
 * the install's tasks with where each comes from, says no eval has run and which commands make one, and New eval writes
 * a task file through `evals.new` and lists it. Nothing is run here: a run spends model tokens, and its scoring is
 * proven in `plugins/evals/test/evals.system.test.ts`.
 *
 * Screenshots under `apps/web/artifacts/` (desktop and phone) with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

describe('Evals panel', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'lists the tasks, names the commands before any result, and New eval writes a task file it then lists',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Done.'] }]), { env: { NOTRECODE_WEB_ENABLE: 'evals' } })

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `${viewport.name}-evals-${name}.png`)

            yield* pressKey(page, `${modKey}+k`)
            yield* seeAttached(page, '#palette-input')
            yield* fill(page, '#palette-input', 'Open Evals')
            const row = page.locator('#palette-list [role="option"][data-value="action:panel.open:evals"]')
            yield* Effect.promise(() => row.waitFor({ timeout: 15_000 }))
            yield* Effect.promise(() => row.click())
            yield* seeAttached(page, '#evals-panel')

            yield* seeVisible(page, '[data-eval-task="create-file"]')
            assert.include(yield* text(page, '[data-eval-results-empty]'), 'notre evals estimate, then notre evals run')
            yield* shoot('01-panel')

            const name = `usage-docs-${viewport.name}`
            yield* Effect.promise(() => page.locator('[data-eval-new-open]').click())
            if (viewport.touch) {
              const box = yield* Effect.promise(() => page.locator('[data-eval-new-create]').boundingBox())
              assert.isNotNull(box, 'Create is drawn before it is measured')
              assert.isAtLeast(box.height, 44, `Create keeps a 44 px target on a phone (height ${box.height})`)
            }
            yield* fill(page, '#eval-new-name', name)
            yield* shoot('02-new')
            yield* pressKey(page, 'Enter')
            yield* seeVisible(page, '[data-eval-created]')
            assert.include(yield* text(page, '[data-eval-created]'), `${name}.eval.json`)
            yield* seeVisible(page, `[data-eval-task="${name}"]`)
            yield* shoot('03-created')

            yield* Effect.promise(() => page.close())
          }

          assert.deepStrictEqual(pageErrors, [], 'the page reported no error')
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then drives two viewports: about 70 s on a loaded machine.
      180_000,
    )
  })
})
