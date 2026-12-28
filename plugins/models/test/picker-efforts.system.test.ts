import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Clock, Effect, FileSystem, Path, Schema } from 'effect'
import { desktop, liveTimeout, openLiveSession, phone, platform, seeAttached, seeGone, stubCli } from '@notrecode/web-plugin/testing'

/**
 * The model picker offers the reasoning efforts the selected model takes, as its own CLI reports them, never a fixed
 * list: a model with nine levels shows nine, one with two shows two, one with none shows no effort row. The levels
 * come from the model cache a Codex run leaves in its profile, so no CLI runs here. The boxes are measured in
 * `apps/web/test/menu-boxes.system.test.ts`. Screenshots under
 * `plugins/models/artifacts/picker-efforts/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const Added = Schema.Struct({ profileDir: Schema.String })

const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']

const cached = (slug: string, efforts: ReadonlyArray<string>) => ({
  slug,
  ...(slug === 'deep-model' ? { description: 'For multi-step coding tasks' } : {}),
  visibility: 'list',
  // Codex spells no thinking `none`.
  supported_reasoning_levels: efforts.map(effort => ({ effort: effort === 'off' ? 'none' : effort })),
})

const row = (model: string) => `#picker-list [data-value="choice:codex:${model}"]`

const efforts = (page: Page) =>
  Effect.promise(() => page.locator('#picker-efforts [data-effort]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-effort') ?? '')))

const openPicker = (page: Page) =>
  Effect.gen(function* () {
    yield* Effect.promise(() => page.locator('#model-chip').click())
    yield* seeAttached(page, '#model-picker')
    yield* Effect.promise(() => page.locator(row('deep-model')).waitFor({ state: 'visible', timeout: 30_000 }))
  })

describe('web: the efforts the model picker offers', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      "lists the selected model's own levels on a desktop and a phone, and no effort row for a model that takes none; a pick above the next model's highest drops to it",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const { open, invoke, paths, pageErrors } = yield* openLiveSession(JSON.stringify([{ text: ['Done.'] }]), {
            artifacts: path.resolve(import.meta.dirname, '..', 'artifacts'),
          })
          yield* invoke('config.set', { key: 'ai-accounts.enabled', value: true })
          yield* invoke('config.set', { key: 'agent-runtimes.enabled', value: true })
          yield* invoke('config.set', { key: 'ai-accounts.cli', value: { codex: { binary: yield* stubCli('codex') } } })
          const { profileDir } = Schema.decodeUnknownSync(Added)(yield* invoke('accounts.add', { id: 'codex-1', kind: 'codex' }))
          yield* fs.writeFileString(
            path.join(profileDir, 'models_cache.json'),
            JSON.stringify({
              fetched_at: new Date(yield* Clock.currentTimeMillis).toISOString(),
              models: [cached('deep-model', levels), cached('small-model', ['low', 'medium']), cached('plain-model', [])],
            }),
          )

          const large = yield* open(desktop)
          yield* openPicker(large)
          yield* Effect.promise(() => large.locator(row('small-model')).hover())
          yield* seeGone(large, '#picker-efforts [data-effort="high"]')
          assert.deepStrictEqual(yield* efforts(large), ['default', 'low', 'medium'])
          yield* Effect.promise(() => large.locator(row('plain-model')).hover())
          yield* seeGone(large, '#picker-efforts')
          yield* Effect.promise(() => large.locator(row('deep-model')).hover())
          yield* seeAttached(large, '#picker-efforts [data-effort="persistent"]')
          assert.deepStrictEqual(yield* efforts(large), ['default', ...levels])
          assert.strictEqual(
            yield* Effect.promise(() => large.locator(row('deep-model') + ' [data-part="model-description"]').textContent()),
            'For multi-step coding tasks',
          )
          assert.strictEqual(yield* Effect.promise(() => large.locator(row('plain-model') + ' [data-part="model-description"]').count()), 0)
          yield* Effect.promise(() => large.getByText('No threads yet', { exact: true }).first().waitFor({ state: 'visible' }))
          yield* paths.shoot(large, 'picker-efforts/desktop.png')

          const small = yield* open(phone)
          yield* openPicker(small)
          // A tap picks the model and closes the sheet; reopened, its details are the picked model's.
          yield* Effect.promise(() => small.locator(row('deep-model')).click())
          yield* seeGone(small, '#model-picker')
          yield* openPicker(small)
          yield* seeAttached(small, '#picker-efforts [data-effort="persistent"]')
          assert.deepStrictEqual(yield* efforts(small), ['default', ...levels])
          yield* Effect.promise(() => small.locator('#picker-efforts [data-effort="ultra"]').click())
          yield* seeAttached(small, '#picker-efforts [data-effort="ultra"][aria-checked="true"]')
          yield* paths.shoot(small, 'picker-efforts/phone.png')
          // Ultra is above what the next model takes: it runs at its highest, and the picker says so.
          yield* Effect.promise(() => small.locator(row('small-model')).click())
          yield* seeGone(small, '#model-picker')
          yield* openPicker(small)
          yield* seeAttached(small, '#picker-efforts [data-effort="medium"][aria-checked="true"]')
          assert.deepStrictEqual(yield* efforts(small), ['default', 'low', 'medium'])
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      liveTimeout,
    )
  })
})
