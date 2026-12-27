import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Path } from 'effect'
import { fill, openSession, openSettings, platform, pressKey, seeAttached, seeText, settingsTab, type Viewport } from '@notrecode/web-testing'

/**
 * Settings › Plugins › Packs, on the real dev app at 1280 and 390: the panel the button opens lists the packs with what
 * each holds, a Claude Code plugin folder previews item by item with the parts that have no notrecode equivalent,
 * installs after one press, and removes with what it put back.
 *
 * The panel is the one place a person installs a pack (`plugins/plugin-manager/src/ui/packs.ts`): the list that used to
 * stand inside Settings › Plugins is gone, and `#plugin-packs-open` opens this one.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]

/** Whether a selector matches nothing: an absence assertion cannot wait for what should never appear. */
const absent = (page: Page, selector: string) =>
  Effect.promise(() =>
    page
      .locator(selector)
      .count()
      .then(count => count === 0),
  )

const clickOn = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())

/** The panel, the way a person opens it: the Packs button in Settings › Plugins, then Settings closed again. */
const openPacks = (page: Page, viewport: Viewport) =>
  Effect.gen(function* () {
    yield* openSettings(page, viewport)
    yield* settingsTab(page, 'Plugins')
    yield* clickOn(page, '#plugin-packs-open')
    // The panel opens in the dock and the dialog stays over it, so a person closes the dialog to reach it.
    yield* pressKey(page, 'Escape')
    yield* Effect.promise(() => page.locator('[role="tablist"][aria-label="Settings sections"]').waitFor({ state: 'detached', timeout: 5_000 }))
    yield* seeAttached(page, '#packs-panel')
  })

describe('Settings > Plugins > Packs', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'packs show their contents; a Claude Code plugin folder previews item by item with what is not mapped, installs, and removes',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const folder = path.join(
            import.meta.dirname,
            '..',
            '..',
            '..',
            'plugins',
            'plugin-manager',
            'test',
            'fixtures',
            'claude-marketplace',
            'plugins',
            'review-kit',
          )
          const { paths, open, pageErrors } = yield* openSession('[]')
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `packs-${viewport.name}-${name}.png`)
            yield* openPacks(page, viewport)
            // The built-in packs, each with what it holds: the fixture folder is not one of them yet.
            yield* seeText(page, '[data-pack="coding-default"]', 'plugins')
            yield* seeText(page, '[data-pack="multiplayer-server"]', 'plugins')
            assert.isTrue(yield* absent(page, '[data-pack="review-kit"]'), 'the folder is not installed yet')
            yield* Effect.promise(() => page.locator('#packs-list').scrollIntoViewIfNeeded())
            yield* shoot('01-packs')

            // Preview a Claude Code plugin folder: every item with its action, then what has no notrecode equivalent.
            yield* fill(page, '#packs-source', folder)
            yield* clickOn(page, '[data-action="preview-source"]')
            yield* seeAttached(page, '[data-plan="review-kit"]')
            assert.isTrue(yield* absent(page, '[data-confirm="review-kit"]'), 'a preview installs nothing')
            for (const item of ['agent reviewer', 'agent scribe', 'skill release-notes', 'mcp linter', 'mcp docs', 'prompt /review — Review the current diff'])
              yield* seeAttached(page, `[data-plan-item="${item}"][data-plan-action="add"]`)
            // Each part this folder has no equivalent for is named, never dropped silently.
            yield* seeText(page, '[data-plan-unmapped]', 'hooks/hooks.json SessionStart')
            yield* seeText(page, '[data-plan-unmapped]', 'agents/reviewer.md tools: WebFetch')
            yield* seeText(page, '[data-plan-unmapped]', '.mcp.json linter API_KEY')
            yield* Effect.promise(() => page.locator('[data-plan="review-kit"]').scrollIntoViewIfNeeded())
            yield* shoot('02-preview')

            // Install is a person's press: it asks once, and only the confirmation writes.
            yield* clickOn(page, '[data-action="install-source"]')
            yield* seeAttached(page, '[data-confirm="review-kit"]')
            yield* clickOn(page, '[data-confirm="review-kit"] [data-action="confirm"]')
            yield* seeText(page, '#packs-notice', 'Installed review-kit')
            yield* seeText(page, '[data-pack="review-kit"]', 'installed from')
            yield* Effect.promise(() => page.locator('[data-pack="review-kit"]').scrollIntoViewIfNeeded())
            yield* shoot('03-installed')

            // Remove asks in the page dialog and puts back what the pack changed; the installation ends as it began, so
            // the second width proves the same flow.
            yield* clickOn(page, '[data-pack="review-kit"] [data-pack-action="remove"]')
            yield* clickOn(page, '#page-dialog-confirm')
            yield* seeText(page, '#packs-notice', 'Removed review-kit')
            yield* Effect.promise(() => page.locator('[data-pack="review-kit"]').waitFor({ state: 'detached', timeout: 10_000 }))
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // One dev process (runtime + SQLite + Vite) and one Chromium; every wait is a DOM signal, so this deadline only bounds a hung run.
      60_000,
    )
  })
})
