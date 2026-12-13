import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import type { Page } from '@playwright/test'
import { Effect, type Schema } from 'effect'
import { fill, openSession, platform, pressKey, seeAttached, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * Owner round 51 on the real dev app: the Agents panel lists agent profiles (the role profiles included) and ends with
 * the Harnesses row; the default agent shows the model it runs on and its fallback menu groups every model by the
 * account that pays; the composer's menu picks an agent profile and keeps one height while the pointer moves. Pictures
 * under `apps/web/artifacts/r51-agents/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 860 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }
const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'
const script = JSON.stringify([{ text: ['Done.'] }])

const door = (page: Page) =>
  Effect.gen(function* () {
    const server = yield* Effect.promise(() => page.locator('meta[name="notrecode-server"]').getAttribute('content'))
    const token = yield* Effect.promise(() => page.locator('meta[name="notrecode-token"]').getAttribute('content'))

    assert.isNotNull(server)
    assert.isNotNull(token)
    return (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
  })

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
          const { paths, open } = yield* openSession(script, {
            devArgs: ['--default-model', 'opencode-go/deepseek-v4.1-flash'],
            env: { R51_GO_MATHIAS: 'fake-key', R51_GO_ALEX: 'fake-key', R51_MISTRAL: 'fake-key' },
          })
          for (const viewport of [desktop, phone]) {
            const page = yield* open(viewport)
            const size = viewport === desktop ? '1280' : '390'
            if (viewport === desktop) {
              const call = yield* door(page)
              for (const [id, provider, name, alias] of [
                ['go-mathias', 'opencode-go', 'OpenCode Go Mathias', 'R51_GO_MATHIAS'],
                ['go-mine', 'opencode-go', 'OpenCode Go Mine', 'R51_GO_ALEX'],
                ['mistral-1', 'mistral', 'Mistral 1', 'R51_MISTRAL'],
              ] as const)
                yield* call('accounts.add', { id, kind: 'api', provider, displayName: name, secret: `secret:${alias}` })
            }
            yield* openAgents(page)
            yield* seeAttached(page, '#agents-panel [data-agent-row="designer"]')
            yield* paths.shoot(page, `r51-agents/after-${size}-panel.png`)
            yield* click(page, '[data-agent-row="default"] [aria-current], [data-agent-row="default"] button')
            yield* seeAttached(page, '[data-agent-route="0"][data-route-model="opencode-go/deepseek-v4.1-flash"]')
            yield* click(page, '[data-agent-action="add-model"]')
            yield* seeVisible(page, '[data-agent-add-menu]', 20_000)
            yield* seeAttached(page, '[data-agent-add-group="opencode-go:go-mine"]')
            // The kit places the popup on the next frame: the picture waits until it sits under its field.
            yield* Effect.promise(() =>
              page.waitForFunction(() => (document.querySelector('[data-agent-add-menu]')?.getBoundingClientRect().top ?? 0) > 40, undefined, {
                timeout: 10_000,
              }),
            )
            yield* paths.shoot(page, `r51-agents/after-${size}-fallback.png`)
            yield* pressKey(page, 'Escape')
          }
          // The composer: a new thread's agent menu, with the pointer on a long row and then a short one.
          for (const viewport of [desktop, phone]) {
            const page = yield* open(viewport)
            const size = viewport === desktop ? '1280' : '390'
            yield* seeAttached(page, '[data-thread-tools]:not([disabled])')
            yield* click(page, '[data-thread-tools]')
            yield* seeVisible(page, '[data-agent-option="designer"]', 20_000)
            const height = (selector: string) =>
              Effect.gen(function* () {
                yield* Effect.promise(() => page.locator(selector).first().hover())
                return yield* Effect.promise(() => page.locator('[aria-label="Agent for this thread"]').evaluate(menu => menu.getBoundingClientRect().height))
              })
            const long = yield* height('[data-agent-option="executor"]')
            const short = yield* height('[data-agent-option="planner"]')
            // The kit re-measures the room left above the anchor to the subpixel; a shifting details block moves it by a line.
            assert.isBelow(Math.abs(long - short), 1, 'hovering another profile never changes the menu height')
            yield* paths.shoot(page, `r51-agents/after-${size}-composer.png`)
          }
        }),
      240_000,
    )
  })
})
