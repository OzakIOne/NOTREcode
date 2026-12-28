import { assert, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { liveTimeout, openLiveSession, paletteRow, platform, seeAttached, seeText, seeVisible } from '@notrecode/web-plugin/testing'

const artifacts = new URL('../artifacts', import.meta.url).pathname

it.layer(platform, { excludeTestServices: true })(it => {
  it.effect(
    'the account menu fits on desktop and phone',
    () =>
      Effect.gen(function* () {
        const { open, invoke, paths, pageErrors } = yield* openLiveSession('[]', { artifacts })
        const { profileDir } = Schema.decodeUnknownSync(Schema.Struct({ profileDir: Schema.String }))(
          yield* invoke('accounts.add', { id: 'claude-work', kind: 'claude', displayName: 'Claude Work' }),
        )
        for (const viewport of [
          { name: 'desktop', width: 1280, height: 800, touch: false },
          { name: 'phone', width: 390, height: 844, touch: true },
        ]) {
          const page = yield* open({ ...viewport, colorScheme: 'light' })
          yield* seeAttached(page, '#connection[data-status="connected"]')
          yield* paletteRow({ page, query: 'Open AI accounts', value: 'action:panel.open:ai-accounts' })
          yield* Effect.promise(() => page.locator('[data-account-open="claude-work"]').click({ timeout: 60_000 }))
          yield* Effect.promise(() => page.locator('[data-header-menu]').click())
          yield* seeVisible(page, '[data-panel-menu] [data-menu-item="usage"]')
          yield* seeVisible(page, '[data-panel-menu] [data-menu-item="copy-folder"]')
          assert.deepStrictEqual(
            yield* Effect.promise(() =>
              page.locator('[data-panel-menu] [data-menu-item]:not(:has([data-menu-icon]))').evaluateAll(rows => rows.map(row => row.textContent)),
            ),
            [],
            'a menu row has no icon',
          )
          yield* paths.shoot(page, `profile-copy/${viewport.name}.png`)
          yield* Effect.promise(() => page.context().grantPermissions(['clipboard-read', 'clipboard-write']))
          const clipboard = Effect.promise(() => page.evaluate(() => navigator.clipboard.readText()))
          yield* Effect.promise(() => page.locator('[data-menu-item="copy-folder"]').click())
          yield* seeText(page, '[data-panel-notice]', 'Copied folder path.')
          assert.strictEqual(yield* clipboard, profileDir)
          yield* Effect.promise(() => page.locator('[data-header-menu]').click())
          yield* Effect.promise(() => page.locator('[data-menu-item="copy-command"]').click())
          yield* seeText(page, '[data-panel-notice]', 'Copied CLI command.')
          assert.strictEqual(
            yield* clipboard,
            `env -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN -u CLAUDE_CODE_OAUTH_TOKEN CLAUDE_CONFIG_DIR=${profileDir} claude`,
          )
        }
        assert.deepStrictEqual(pageErrors, [])
      }).pipe(Effect.scoped),
    liveTimeout,
  )
})
