import { assert, describe, it } from '@effect/vitest'
import { Effect, Path } from 'effect'
import { fill, openSession, openSettings, platform, seeAttached, seeText, settingsTab, type Viewport } from '@notrecode/web-testing'

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]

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
            yield* openSettings(page, viewport)
            yield* settingsTab(page, 'Plugins')
            yield* seeText(page, '#plugin-packs li[data-pack="coding-default"]', 'plugins')
            yield* Effect.promise(() => page.locator('#plugin-packs').scrollIntoViewIfNeeded())
            yield* shoot('01-packs')

            // Preview a Claude Code plugin folder: every item with its action, then what has no notrecode equivalent.
            yield* fill(page, '#pack-source', folder)
            yield* Effect.promise(() => page.locator('#pack-source-preview').click())
            yield* seeText(page, '#pack-plan', 'Install Claude Code plugin review-kit@1.2.0')
            yield* seeAttached(page, '#pack-plan [data-item="agent:reviewer"][data-action="add"]')
            yield* seeAttached(page, '#pack-plan [data-item="skill:changelog"][data-action="add"]')
            yield* seeAttached(page, '#pack-plan [data-item="mcp:linter"][data-action="add"]')
            yield* seeAttached(page, '#pack-unmapped [data-part="hooks/hooks.json SessionStart"]')
            yield* Effect.promise(() => page.locator('#pack-plan').scrollIntoViewIfNeeded())
            yield* shoot('02-preview')

            yield* Effect.promise(() => page.locator('#pack-apply').click())
            yield* seeText(page, '#plugin-notice', 'Installed pack review-kit')
            yield* seeText(page, '#plugin-packs li[data-pack="review-kit"][data-installed="true"]', '2 agents')
            yield* Effect.promise(() => page.locator('#plugin-packs li[data-pack="review-kit"]').scrollIntoViewIfNeeded())
            yield* shoot('03-installed')

            yield* Effect.promise(() => page.locator('#pack-remove-review-kit').click())
            yield* Effect.promise(() => page.locator('#page-dialog-confirm').click())
            yield* seeText(page, '#plugin-notice', 'Removed pack review-kit')
            yield* Effect.promise(() => page.locator('#plugin-packs li[data-pack="review-kit"]').waitFor({ state: 'detached', timeout: 0 }))
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // One dev process (runtime + SQLite + Vite) and one Chromium; every wait is a DOM signal, so this deadline only bounds a hung run.
      60_000,
    )
  })
})
