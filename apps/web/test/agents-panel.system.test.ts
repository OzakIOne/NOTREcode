import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Schema } from 'effect'
import { fill, openSession, platform, press, pressKey, seeAttached, seeText, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * The Agents panel (DSH's Agents › Directory) on the real dev app: a person creates an agent, gives it a brief and a
 * model, starts a thread from it and sends the first message, and that turn runs the agent (`agents.threads` lists the
 * thread, which only a turn naming the agent records). The composer's `@agent:` list offers it. On a phone the list
 * comes first and a row opens its editor. Screenshots under `apps/web/artifacts/agents/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 860 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

const script = JSON.stringify([{ text: ['Reviewed: nothing breaks.'] }, { text: ['Noted.'] }])

const Threads = Schema.fromJsonString(Schema.Struct({ total: Schema.Number, threads: Schema.Array(Schema.Struct({ threadId: Schema.String })) }))

/** The app's own door, as the page's connection calls it. */
const door = (page: Page) =>
  Effect.gen(function* () {
    const server = yield* Effect.promise(() => page.locator('meta[name="notrecode-server"]').getAttribute('content'))
    const token = yield* Effect.promise(() => page.locator('meta[name="notrecode-token"]').getAttribute('content'))

    assert.isNotNull(server, 'the page carries its transport URL')
    assert.isNotNull(token, 'the page carries its token')
    return (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
  })

/** The panel, from the palette's generic panel opener. */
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

const clickOn = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())

describe('web: the Agents panel', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'creates an agent with a brief and a model, starts a thread that runs it, and the @agent: list offers it',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          if (globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1')
            yield* (yield* FileSystem.FileSystem).makeDirectory(`${paths.artifacts}/agents`, { recursive: true })
          const page = yield* open(desktop)
          const call = yield* door(page)
          yield* openAgents(page)
          // The default agent, the seven role profiles and didi (owner round 51: the roles are agent profiles).
          yield* seeText(page, '#agents-panel [data-agents-count]', '9')

          yield* clickOn(page, '#agents-panel [data-agent-action="new"]')
          yield* fill(page, '#agent-name', 'Code reviewer')
          yield* seeText(page, '#agents-panel [data-agent-facts]', '@code-reviewer · not saved yet')
          yield* clickOn(page, '#agents-panel [data-agent-glyph-choice="search"]')
          yield* clickOn(page, '#agents-panel [data-agent-tone="3"]')
          yield* fill(page, '#agent-description', 'Reads a diff and names what breaks.')
          const brief = 'Role: review the change.\nOutput: a ranked list of what breaks.'
          yield* fill(page, '#agent-instructions', brief)
          yield* seeText(page, '#agents-panel [data-agent-counter="agent-instructions"]', `${brief.length}/8,000`)
          // A new agent starts on the default agent's model (owner round 51): no agent runs on an invisible default.
          yield* seeAttached(page, '#agents-panel [data-agent-route="0"][data-route-model="scripted/default"]')
          yield* clickOn(page, '#agents-panel [data-agent-action="add-model"]')
          // A fallback: whichever other model the scratch install can call.
          yield* Effect.promise(() => page.locator('[data-agent-add-option]').first().click())
          yield* seeAttached(page, '#agents-panel [data-agent-route="1"][data-route-enabled="true"]')
          yield* clickOn(page, '#agents-panel [data-select-field="agent-effort"]')
          yield* clickOn(page, '[data-select-option="agent-effort"][data-value="high"]')
          yield* clickOn(page, '#agents-panel [data-agent-action="save"]')
          yield* seeText(page, '#agents-panel [data-agents-notice]', 'Created @code-reviewer')
          yield* seeText(page, '#agents-panel [data-agents-count]', '10')
          yield* seeText(page, '#agents-panel [data-agent-line="code-reviewer"]', 'scripted/default · high · Reads a diff and names what breaks.')
          yield* seeAttached(page, '#agent-handle[readonly]')
          yield* paths.shoot(page, 'agents/editor-desktop.png')

          // Start thread: a new thread tab whose first message runs the agent.
          yield* clickOn(page, '#agents-panel [data-agent-action="start"]')
          yield* seeVisible(page, '#message-draft', 20_000)
          yield* fill(page, '#message-draft', 'Review the parser change.')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'Reviewed: nothing breaks.')
          const used = Schema.decodeUnknownSync(Threads)(yield* call('agents.threads', { handle: 'code-reviewer' }))
          assert.strictEqual(used.total, 1, 'the turn the new thread started ran @code-reviewer')
          yield* paths.shoot(page, 'agents/started-thread-desktop.png')

          // The composer's @agent: list offers it.
          yield* fill(page, '#message-draft', 'ask ')
          yield* press(page, '#message-draft', '@')
          yield* Effect.promise(() => page.locator('#message-draft').pressSequentially('agent:code', { delay: 20 }))
          yield* Effect.promise(() => page.locator('#mentions [data-mention="agent"]', { hasText: 'code-reviewer' }).first().waitFor({ timeout: 20_000 }))
          yield* paths.shoot(page, 'agents/mention-desktop.png')

          // The Threads tab lists the thread it started.
          yield* pressKey(page, 'Escape')
          yield* openAgents(page)
          yield* clickOn(page, '#agents-panel [data-agent-row="code-reviewer"] [aria-current]')
          yield* seeText(page, '#agents-panel [data-agent-facts]', '@code-reviewer · 1 thread')
          yield* clickOn(page, '#agents-panel [data-agent-tab="threads"]')
          yield* seeVisible(page, `#agents-panel [data-agent-thread="${used.threads[0]?.threadId ?? ''}"]`, 20_000)
          yield* paths.shoot(page, 'agents/threads-desktop.png')

          // A phone: the list first, then the editor of the row it opens, and back.
          const small = yield* open(phone)
          yield* openAgents(small)
          yield* paths.shoot(small, 'agents/list-phone.png')
          yield* clickOn(small, '#agents-panel [data-agent-row="code-reviewer"] [aria-current]')
          yield* seeVisible(small, '#agents-panel [data-agent-title]', 20_000)
          assert.isFalse(yield* Effect.promise(() => small.locator('#agents-panel [data-agents-list]').isVisible()), 'the editor replaces the list on a phone')
          yield* paths.shoot(small, 'agents/editor-phone.png')
          yield* clickOn(small, '#agents-panel [data-agent-back]')
          yield* seeVisible(small, '#agents-panel [data-agents-list]', 20_000)

          assert.deepStrictEqual(pageErrors, [], 'no page or console error')
        }).pipe(Effect.scoped),
      // Justified: one dev process and two pages, a scripted turn and the island chunk's first compile.
      240_000,
    )
  })
})
