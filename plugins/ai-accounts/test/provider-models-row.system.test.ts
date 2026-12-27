import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { liveTimeout, openLiveSession, paletteRow, platform, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'
import { addAccounts } from './panel-accounts.ts'

const artifacts = new URL('../artifacts', import.meta.url).pathname

/**
 * The Allowed models row under a provider's group on the Accounts page (step 4 of `plans/work/provider-models.md`), on
 * the running app at both widths this repository draws: one line naming the models Claude allows, saying every Claude
 * account follows the list — the ones added later too — where the list bites, and one Change that opens the checklist in
 * place. The row's own words are proved by `provider-models-row.test.ts`; this file proves where it sits, what it reads
 * from a real installation, and what it looks like at 1280 and 390.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800, colorScheme: 'light' }
const phone: Viewport = { name: 'phone', width: 390, height: 844, colorScheme: 'light', touch: true }

const textOf = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().textContent())

describe('web: the Allowed models row under a provider group', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'Claude names the models it allows, says every account follows them, and one Change opens the list',
      () =>
        Effect.gen(function* () {
          const { open, invoke, paths, pageErrors } = yield* openLiveSession('[]', { artifacts })
          yield* addAccounts({ invoke })
          // The list a person set on purpose, the way the live installation holds one.
          yield* invoke('config.set', { key: 'ai-accounts.cli', value: { claude: { only: ['claude-opus-5-6', 'claude-haiku-5-5'] } } })
          const page = yield* open(desktop)
          yield* paletteRow({ page, query: 'Open AI accounts', value: 'action:panel.open:ai-accounts' })
          yield* seeVisible(page, '[data-ai-accounts-panel]', 60_000)
          yield* seeVisible(page, '[data-provider-models="claude"]', 30_000)
          // Every group settles before the picture: a row still reading is not what a person sees.
          yield* seeVisible(page, '[data-provider-models="codex"] [data-provider-counts]', 30_000)

          assert.strictEqual(yield* textOf(page, '[data-provider-models="claude"] [data-provider-words]'), 'claude-opus-5-6, claude-haiku-5-5')
          // The count, the follower, and where it bites: one line, read at a glance.
          assert.match(
            (yield* textOf(page, '[data-provider-models="claude"] [data-provider-counts]')) ?? '',
            /^2 of \d+ models · every Claude account follows this list, and the ones added later · a turn that names no model runs one of these · also in Claude Code$/u,
          )
          assert.strictEqual(yield* textOf(page, '[data-provider-models="claude"] [data-provider-enforced]'), 'also in Claude Code')
          // The rule a person meets here rather than in a refused turn.
          assert.strictEqual(
            yield* textOf(page, '[data-provider-models="claude"] [data-provider-enforced]'),
            'also in Claude Code',
            'the list bites in Claude Code’s own profile too',
          )
          // No list on Codex: every model, nothing to count, and no rule to state.
          assert.notInclude((yield* textOf(page, '[data-provider-models="codex"] [data-provider-counts]')) ?? '', 'runs one of these')
          yield* paths.shoot(page, 'provider-models/provider-models-desktop-01-line.png')

          // A phone: the same line above the group's accounts, in the width a person holds.
          yield* Effect.promise(() => page.setViewportSize({ width: phone.width, height: phone.height }))
          yield* seeVisible(page, '[data-provider-models="claude"] [data-provider-counts]', 20_000)
          yield* paths.shoot(page, 'provider-models/provider-models-phone-01-line.png')
          yield* Effect.promise(() => page.setViewportSize({ width: desktop.width, height: desktop.height }))

          // One press opens the list in place: both modes, the ids ticked as they stand, Save and Cancel.
          yield* Effect.promise(() => page.locator('[data-provider-change="claude"]').click())
          yield* seeVisible(page, '[data-provider-checklist="claude"]', 20_000)
          assert.strictEqual(
            yield* Effect.promise(() => page.locator('[data-provider-check="claude-opus-5-6"]').isChecked()),
            true,
            'the list that stands is ticked',
          )
          yield* paths.shoot(page, 'provider-models/provider-models-desktop-02-open.png')
          yield* Effect.promise(() => page.setViewportSize({ width: phone.width, height: phone.height }))
          yield* paths.shoot(page, 'provider-models/provider-models-phone-02-open.png')

          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      liveTimeout,
    )
  })
})
