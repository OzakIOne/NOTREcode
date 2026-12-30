import { openComposerAgent } from './fixtures/composer-agent.ts'
import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { fill, platform, pressKey, seeAttached, seeVisible, type Viewport } from '@notrecode/web-testing'
import { liveTimeout } from '@notrecode/web-testing/live'
import { openLiveSession } from './fixtures/live-app.ts'

/**
 * Owner round 51 on the real dev app: the Agents panel lists agent profiles (the role profiles included) and ends with
 * the Harnesses row; the default agent shows the model it runs on and its fallback menu groups every model by the
 * account that pays; the composer's menu offers the profiles. That it keeps one height while the pointer moves is
 * `menu-boxes.system.test.ts`'s. Pictures under `apps/web/artifacts/r51-agents/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 860 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }
const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'
const script = JSON.stringify([{ text: ['Done.'] }])

const openAgents = (page: Page) =>
  Effect.gen(function* () {
    yield* pressKey(page, `${modKey}+k`)
    yield* seeVisible(page, '#palette-input', 20_000)
    yield* fill(page, '#palette-input', 'Open Agents')
    const row = page.locator('#palette-list [role="option"][data-value="action:panel.open:agents"]').first()
    yield* Effect.promise(() => row.waitFor({ timeout: 30_000 }))
    yield* Effect.promise(() => row.click())
    yield* seeVisible(page, '#agents-panel [data-agents-list]', 60_000)
  })

const click = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())

describe('web: owner round 51, agent profiles', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'profiles only with a Harnesses row, the default agent’s model and fallbacks by account, the composer’s agent menu',
      () =>
        Effect.gen(function* () {
          const { paths, open, invoke, pageErrors } = yield* openLiveSession(script, {
            devArgs: ['--default-model', 'opencode-go/deepseek-v4.1-flash'],
            env: { R51_GO_MATHIAS: 'fake-key', R51_GO_ALEX: 'fake-key', R51_MISTRAL: 'fake-key' },
          })
          for (const viewport of [desktop, phone]) {
            const page = yield* open(viewport)
            const size = viewport === desktop ? '1280' : '390'
            if (viewport === desktop) {
              for (const [id, provider, name, alias] of [
                ['go-mathias', 'opencode-go', 'OpenCode Go Mathias', 'R51_GO_MATHIAS'],
                ['go-mine', 'opencode-go', 'OpenCode Go Mine', 'R51_GO_ALEX'],
                ['mistral-1', 'mistral', 'Mistral 1', 'R51_MISTRAL'],
              ] as const)
                yield* invoke('accounts.add', { id, kind: 'api', provider, displayName: name, secret: `secret:${alias}` })
            }
            yield* openAgents(page)
            yield* seeAttached(page, '#agents-panel [data-agent-row="designer"]')
            yield* paths.shoot(page, `r51-agents/after-${size}-panel.png`)
            yield* click(page, '[data-agent-row="default"] [aria-current], [data-agent-row="default"] button')
            yield* seeAttached(page, '[data-agent-route="0"][data-route-model="opencode-go/deepseek-v4.1-flash"]')
            yield* click(page, '[data-agent-action="add-model"]')
            yield* seeVisible(page, '[data-agent-add-menu]', 20_000)
            yield* seeAttached(page, '[data-agent-add-group="opencode-go:go-mine"]')
            yield* paths.shoot(page, `r51-agents/after-${size}-fallback.png`)
            yield* pressKey(page, 'Escape')
          }
          // The composer: a new thread's agent menu.
          for (const viewport of [desktop, phone]) {
            const page = yield* open(viewport)
            const size = viewport === desktop ? '1280' : '390'
            yield* seeAttached(page, '[data-thread-tools]:not([disabled])')
            yield* openComposerAgent(page)
            yield* seeVisible(page, '[data-agent-option="designer"]', 20_000)
            yield* seeAttached(page, '[data-agent-option="executor"]')
            yield* seeAttached(page, '[data-agent-option="planner"]')
            yield* paths.shoot(page, `r51-agents/after-${size}-composer.png`)
          }
          assert.deepStrictEqual(pageErrors, [])
        }),
      liveTimeout,
    )
  })
})
