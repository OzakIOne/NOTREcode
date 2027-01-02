import { assert, it } from '@effect/vitest'
import { Effect } from 'effect'
import { DevSession, fill, openMenu, runPageCommand, seeVisible, SessionLayer } from '@notrecode/web-testing'

const phone = { name: 'phone', width: 390, height: 844, touch: true } as const
const desktop = { name: 'desktop', width: 1280, height: 800 } as const

const session = SessionLayer({ script: '[]', env: { NOTRECODE_WEB_SETTINGS_OPENS_IN: 'tab', NOTRECODE_WEB_ENABLE: 'code-intel' } })
it.layer(session, { excludeTestServices: true, timeout: '90 seconds' })(it => {
  for (const viewport of [desktop, phone])
    it.effect(
      `the thread chooser clears the tabs and keeps its button below the prompt on ${viewport.name}`,
      () =>
        Effect.gen(function* () {
          const { open, paths } = yield* DevSession
          const page = yield* open(viewport)
          yield* runPageCommand({ page, command: 'page.layout.open', input: { kind: 'problems', params: {} } })
          yield* seeVisible(page, '[data-choose-thread]', 15_000)
          const layout = yield* Effect.promise(() =>
            page.locator('[data-wb-panel-unbound="problems"]').evaluate(element => {
              const range = document.createRange()
              range.selectNodeContents(element.firstChild!)
              const text = range.getBoundingClientRect()
              const panel = element.closest('[data-wb-body]')!.getBoundingClientRect()
              const button = element.querySelector('[data-choose-thread]')!.getBoundingClientRect()
              return { gap: text.top - panel.top, below: button.top - text.bottom, center: (text.top + button.bottom - panel.top - panel.bottom) / 2 }
            }),
          )
          yield* paths.shoot(page, `g5-${viewport.name}-choose.png`)
          assert.isAbove(layout.below, 0)
          if (viewport === desktop) assert.isAtLeast(layout.gap, 16)
          else assert.closeTo(layout.center, 0, 5)
        }),
      // Each page loads the shell, pairs the browser and mounts the lazy picker.
      60_000,
    )

  it.effect(
    'phone Settings keeps the last plugin clear and searches folded sections above the keyboard',
    () =>
      Effect.gen(function* () {
        const { open, paths } = yield* DevSession
        const page = yield* open(phone)
        yield* openMenu(page, phone)
        yield* Effect.promise(() => page.getByRole('button', { name: 'Settings', exact: true }).click())
        const toggle = page.locator('[data-settings-group-toggle="Plugins"]')
        yield* Effect.promise(() => toggle.click())
        // WebMCP arrives before the generated plugin sections. Wait for those before scrolling to the end.
        const sections = page.locator('[aria-label="Settings sections"] [data-settings-section]')
        yield* Effect.promise(() => sections.filter({ hasText: 'Session archive' }).waitFor({ state: 'attached' }))
        const last = sections.last()
        yield* Effect.promise(() => last.scrollIntoViewIfNeeded())
        yield* paths.shoot(page, 'g5-phone-last.png')
        // The bar's own top, not the corner New's: Settings is a form, so the shell draws no floating New over it
        // (`phone-nav.ts`), and the bar is what the last row must stay clear of.
        const clearance = yield* Effect.promise(() =>
          last.evaluate(row => {
            const box = row.getBoundingClientRect()
            const top = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().top
            return Math.min(box.top, top('#config-search') - box.bottom, top('#phone-nav') - box.bottom)
          }),
        )
        assert.isAtLeast(clearance, 0)
        yield* Effect.promise(() => toggle.click())
        const match = '[data-settings-section="plugin:webmcp.settings"]'
        assert.isFalse(yield* Effect.promise(() => page.locator(match).isVisible()))
        yield* fill(page, '#config-search', 'webmcp')
        yield* seeVisible(page, match)
        // Simulate the visual space left by a software keyboard while the search field has focus.
        yield* Effect.promise(() => page.setViewportSize({ width: phone.width, height: 480 }))
        yield* seeVisible(page, '#config-search:focus')
        yield* paths.shoot(page, 'g5-phone-keyboard.png')
        for (const selector of ['#config-search', match]) {
          const box = yield* Effect.promise(() => page.locator(selector).boundingBox())
          assert.isNotNull(box)
          assert.isAtLeast(box!.y, 0)
          assert.isAtMost(box!.y + box!.height, 480)
        }
      }),
    // Load the plugin section index and wait for the filtered list to render after resizing.
    60_000,
  )
})
