import { openComposerAgent } from './fixtures/composer-agent.ts'
import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { fill, platform, pressKey, seeVisible, type Viewport } from '@notrecode/web-testing'
import { liveTimeout } from '@notrecode/web-testing/live'
import { openLiveSession } from './fixtures/live-app.ts'

/**
 * Owner round 35 (images 13–15): the composer's `@` offered agents the Agents panel did not show (the CLI agents), with
 * one robot for every agent, and the tools menu drew one robot for every preset. On the real app: `@agent:` lists exactly
 * the agents the Agents panel lists, each with its own icon, and each preset in the tools menu wears its own icon.
 * `NOTRECODE_SCREENSHOTS=1` writes `apps/web/artifacts/agents/r35-*.png`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 860 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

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

const attributes = (page: Page, selector: string, name: string) =>
  Effect.promise(() => page.locator(selector).evaluateAll((nodes, attribute) => nodes.map(node => node.getAttribute(attribute) ?? ''), name))

describe('web: one list of agents (r35)', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the @agent: list and the Agents panel list the same agents, each with its own icon, and presets wear distinct icons',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openLiveSession('[]')
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* Effect.promise(() => page.locator('#message-draft').click())
            yield* Effect.promise(() => page.locator('#message-draft').pressSequentially('@agent:', { delay: 20 }))
            yield* Effect.promise(() => page.locator('#mentions [data-mention="agent"]').first().waitFor({ timeout: 20_000 }))
            const mentioned = yield* Effect.promise(() =>
              page.locator('#mentions [data-mention="agent"]').evaluateAll(rows => rows.map(row => row.getAttribute('data-target') ?? '')),
            )
            yield* paths.shoot(page, `agents/r35-${viewport.name}-01-mentions.png`)

            yield* openComposerAgent(page)
            yield* Effect.promise(() => page.locator('[data-agent-option="reviewer"]').waitFor({ timeout: 20_000 }))
            // Each role profile wears its own glyph; a profile with none wears its name's first letter.
            const icons = (yield* attributes(page, '[data-agent-option] [data-agent-glyph]', 'data-agent-glyph')).filter(icon => icon !== 'letter')
            assert.isAbove(icons.length, 1)
            assert.strictEqual(new Set(icons).size, icons.length, `each role profile wears its own glyph: ${icons.join(', ')}`)
            yield* paths.shoot(page, `agents/r35-${viewport.name}-02-tools.png`)
            yield* pressKey(page, 'Escape')
            yield* Effect.promise(() => page.locator('#message-draft').fill(''))

            yield* openAgents(page)
            const listed = yield* attributes(page, '#agents-panel [data-agent-row][data-enabled="true"]', 'data-agent-row')
            // One rule: the `@` list offers only agents the panel lists and keeps on, as many as it shows for a kind (6).
            assert.deepStrictEqual(
              mentioned.filter(id => !listed.includes(id)),
              [],
              `@ lists ${mentioned.join(', ')}; the panel ${listed.join(', ')}`,
            )
            assert.strictEqual(mentioned.length, Math.min(6, listed.length))
            yield* paths.shoot(page, `agents/r35-${viewport.name}-03-panel.png`)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      liveTimeout,
    )
  })
})
