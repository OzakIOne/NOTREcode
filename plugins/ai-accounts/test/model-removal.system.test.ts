import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { liveTimeout, openSession, paletteRow, platform, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'
import { addAccounts } from './panel-accounts.ts'

const artifacts = new URL('../artifacts', import.meta.url).pathname

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800, colorScheme: 'light' }
const phone: Viewport = { name: 'phone', width: 390, height: 844, colorScheme: 'light', touch: true }

describe('Removing a custom model', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'warns before removing the default and focuses Cancel at both widths',
      () =>
        Effect.gen(function* () {
          const { open, invoke, paths, pageErrors } = yield* openSession('[]', { artifacts })
          yield* addAccounts({ invoke })
          yield* invoke('accounts.modelSettings.update', { account: 'codex-mine', addModel: 'mine' })
          yield* invoke('config.set', { key: 'agent-loop.modelRoute', value: { model: 'codex/mine', account: 'codex-mine', effort: null } })
          const show = Effect.fn('open model removal')(function* () {
            const page = yield* open(desktop)
            yield* paletteRow({ page, query: 'Open AI accounts', value: 'action:panel.open:ai-accounts' })
            yield* seeVisible(page, '[data-account-open="codex-mine"]', 60000)
            yield* Effect.promise(async () => {
              await page.locator('[data-account-open="codex-mine"]').click()
              await page.locator('[data-model-search]').fill('mine')
            })
            const warn = () =>
              Effect.promise(async () => {
                await page.locator('[data-model-menu="mine"]').click()
                await page.locator('[data-menu-item="remove-model"]').click()
                await page.locator('[data-model-removal] button:focus').waitFor({ timeout: 15000 })
                assert.equal(await page.locator('[data-model-removal] button:focus').textContent(), 'Cancel')
                assert.isTrue(await page.getByText('New threads', { exact: true }).isVisible())
                assert.isTrue(
                  await page
                    .locator('[data-model-removal]')
                    .evaluate(el => el.getBoundingClientRect().right <= window.innerWidth && el.scrollWidth <= el.clientWidth),
                )
              })
            yield* warn()

            return { page, warn }
          })
          const agent = yield* show()
          yield* Effect.promise(() => agent.page.getByText('planner', { exact: true }).click())
          yield* seeVisible(agent.page, '[data-agent-row="planner"][data-selected="true"]', 15000)
          const defaults = yield* show()
          yield* Effect.promise(() => defaults.page.getByText('New threads', { exact: true }).click())
          yield* seeVisible(defaults.page, '#model-picker', 15000)
          const { page, warn } = yield* show()
          yield* paths.shoot(page, 'model-removal/desktop.png')
          yield* Effect.promise(async () => {
            await page.getByRole('button', { name: 'Cancel', exact: true }).click()
            await page.setViewportSize({ width: phone.width, height: phone.height })
          })
          yield* warn()
          yield* paths.shoot(page, 'model-removal/phone.png')
          yield* Effect.promise(async () => {
            await page.getByRole('button', { name: 'Remove anyway' }).click()
            await page.locator('[data-model-menu="mine"]').waitFor({ state: 'detached' })
          })
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      liveTimeout,
    )
  })
})
