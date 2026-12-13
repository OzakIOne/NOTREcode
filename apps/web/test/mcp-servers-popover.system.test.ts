import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Path } from 'effect'
import { composerValue, fill, openSession, platform, seeGone, seeText, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * `/mcp-servers` from the composer (owner round 35 item 7, `docs/research/mcp-servers-composer-2026-12-06.md`): the `+`
 * menu's MCP servers row hangs dshfiles' quick panel above the message box instead of leaving for Settings, the draft
 * stays as typed, Add server pushes the form, Save and connect starts a real stdio server and answers with its tools, a
 * server that cannot connect is saved and says why, and the list puts it first. Escape closes the panel. Screenshots
 * under `apps/web/artifacts/mcp-servers/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const menu = '[role="listbox"][aria-label="Mentions and commands"]'
const panel = '#mcp-servers-panel'

const openPanel = (page: Page) =>
  Effect.gen(function* () {
    yield* Effect.promise(() => page.locator('[data-context-island="plus"] button').click())
    yield* Effect.promise(() => page.locator(`${menu} [data-mention="command"]`, { hasText: '/mcp-servers' }).click())
    yield* seeVisible(page, panel, 10_000)
  })

const press = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).click())

/** Save and connect answered: the result screen's state, or the alert that says why the save itself was refused. */
const answer = (page: Page) =>
  Effect.promise(async () => {
    const shown = page.locator(`${panel} [data-mcp-result], ${panel} #mcp-servers-error[role="alert"]`).first()
    await shown.waitFor({ state: 'visible', timeout: 30_000 })
    return (await shown.getAttribute('data-mcp-result')) ?? `refused: ${await shown.innerText()}`
  })

describe('web: MCP servers from the composer', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'hangs the quick panel above the draft, adds a command server and a failing URL server, lists the failed one first',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const fake = path.resolve(import.meta.dirname, '../../../plugins/mcp/test/fixtures/fake-mcp-server.ts')
          const { open, pageErrors, paths } = yield* openSession(JSON.stringify([{ text: ['Done.'] }]))

          const desktop = yield* open(viewports[0] ?? { name: 'desktop', width: 1280, height: 800 })
          yield* fill(desktop, '#message-draft', 'half a thought')
          yield* openPanel(desktop)
          yield* seeText(desktop, `${panel} [data-mcp-empty]`, 'No MCP server yet')
          assert.strictEqual(yield* Effect.promise(() => composerValue(desktop.locator('#message-draft'))), 'half a thought', 'the draft stays')
          yield* paths.shoot(desktop, 'mcp-servers/popover-empty-desktop.png')

          // A command server: the form says what it will run before it runs it, then answers with the server's tools.
          yield* press(desktop, `${panel} [data-action="add"]`)
          yield* press(desktop, `${panel} [data-mcp-transport-choice="stdio"]`)
          yield* fill(desktop, '#mcp-form-name', 'fake')
          yield* fill(desktop, '#mcp-form-commandLine', `node ${fake}`)
          yield* seeText(desktop, `${panel} [data-mcp-runs]`, `Runs node ${fake} on the NOTREcode server`)
          yield* paths.shoot(desktop, 'mcp-servers/popover-form-desktop.png')
          yield* press(desktop, `${panel} [data-action="save"]`)
          assert.strictEqual(yield* answer(desktop), 'connected')
          yield* seeText(desktop, `${panel} [data-mcp-result]`, 'echo')
          yield* paths.shoot(desktop, 'mcp-servers/popover-connected-desktop.png')
          yield* press(desktop, `${panel} [data-action="done"]`)

          // A URL nothing answers on: saved, and the result says it could not connect.
          yield* press(desktop, `${panel} [data-action="add"]`)
          yield* fill(desktop, '#mcp-form-name', 'docs')
          yield* fill(desktop, '#mcp-form-url', 'http://127.0.0.1:9/mcp')
          yield* press(desktop, `${panel} [data-action="save"]`)
          assert.strictEqual(yield* answer(desktop), 'failed')
          yield* seeText(desktop, `${panel} [data-mcp-result]`, 'Saved · it could not connect')
          yield* press(desktop, `${panel} [data-action="done"]`)

          const names = () =>
            Effect.promise(() => desktop.locator(`${panel} [data-mcp-server]`).evaluateAll(rows => rows.map(row => row.getAttribute('data-mcp-server'))))
          assert.deepStrictEqual(yield* names(), ['docs', 'fake'], 'the failed server comes first')
          // Owner round 38 item 8: plain words and the one fix on the row; the raw error once, folded, when it opens.
          yield* seeText(desktop, `${panel} [data-mcp-server="docs"] [data-mcp-status]`, 'Can’t reach the server')
          yield* seeVisible(desktop, `${panel} [data-mcp-server="docs"] [data-mcp-fix="retry"]`)
          yield* paths.shoot(desktop, 'mcp-servers/popover-list-desktop.png')
          yield* press(desktop, `${panel} [data-mcp-server="docs"] [data-mcp-action="details"]`)
          yield* seeVisible(desktop, `${panel} [data-mcp-details="docs"] [data-mcp-action="remove"]`)
          const hint = yield* Effect.promise(() => desktop.locator(panel).innerText())
          assert.notInclude(hint, 'mcp.servers.refresh', 'no operation id reaches a person')
          yield* paths.shoot(desktop, 'mcp-servers/popover-open-desktop.png')
          yield* press(desktop, `${panel} [data-mcp-server="docs"] [data-mcp-action="details"]`)
          // Edit starts from the stored server: the command line it saved, its name fixed.
          yield* press(desktop, `${panel} [data-mcp-server="fake"] [data-mcp-action="details"]`)
          yield* press(desktop, `${panel} [data-mcp-server="fake"] [data-mcp-action="edit"]`)
          yield* seeVisible(desktop, '#mcp-form-commandLine')
          assert.strictEqual(yield* Effect.promise(() => desktop.locator('#mcp-form-commandLine').inputValue()), `node ${fake}`)
          assert.isTrue(yield* Effect.promise(() => desktop.locator('#mcp-form-name').isDisabled()), 'a saved server keeps its name')
          yield* press(desktop, `${panel} [data-action="back"]`)
          // The switch: off keeps docs configured without tools, and it moves below the live servers.
          yield* press(desktop, `${panel} [data-mcp-switch="docs"] [role="switch"]`)
          yield* seeText(desktop, `${panel} [data-mcp-server="docs"] [data-mcp-status]`, 'Off')
          assert.deepStrictEqual(yield* names(), ['fake', 'docs'], 'a server switched off sits last')
          yield* paths.shoot(desktop, 'mcp-servers/popover-off-desktop.png')
          yield* Effect.promise(() => desktop.keyboard.press('Escape'))
          yield* seeGone(desktop, panel)
          assert.strictEqual(yield* Effect.promise(() => composerValue(desktop.locator('#message-draft'))), 'half a thought', 'the draft is still there')
          yield* Effect.promise(() => desktop.close())

          // A phone: the same panel as a bottom sheet, 44 px targets.
          const phone = yield* open(viewports[1] ?? { name: 'phone', width: 390, height: 844, touch: true })
          yield* openPanel(phone)
          yield* seeVisible(phone, `${panel} [data-mcp-server="docs"]`, 10_000)
          const add = yield* Effect.promise(() => phone.locator(`${panel} [data-action="add"]`).boundingBox())
          assert.isAtLeast(Math.round(add?.height ?? 0), 44, 'Add server is a 44 px target on a phone')
          yield* paths.shoot(phone, 'mcp-servers/popover-list-phone.png')
          // A phone opens a server as a pushed screen over the sheet, with its own Back.
          yield* press(phone, `${panel} [data-mcp-server="fake"] [data-mcp-action="details"]`)
          yield* seeVisible(phone, `${panel} [data-mcp-details="fake"] [data-mcp-action="close-details"]`)
          yield* seeText(phone, `${panel} [data-mcp-details="fake"] [data-mcp-tools]`, 'echo')
          yield* paths.shoot(phone, 'mcp-servers/popover-open-phone.png')
          yield* press(phone, `${panel} [data-mcp-details="fake"] [data-mcp-action="close-details"]`)
          yield* press(phone, `${panel} [data-action="add"]`)
          yield* seeVisible(phone, '#mcp-server-form')
          yield* paths.shoot(phone, 'mcp-servers/popover-form-phone.png')
          yield* Effect.promise(() => phone.close())
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, a real stdio MCP server started from the page, two viewports.
      150_000,
    )
  })
})
