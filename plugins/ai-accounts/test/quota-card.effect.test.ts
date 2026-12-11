// @vitest-environment happy-dom
import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { QuotaCard, type QuotaChip } from '../src/ui/status.ts'

/**
 * The status bar's account card, as dshfiles' AccountUsageCard (owner round 35, r35-img5): the plan badge, each window's
 * bar with what is left and when it resets, extra usage, when it was read, the rules that hold it with a way to configure
 * them, and the enable switch at the end of its header.
 */

const hour = 3_600_000
const now = 1_765_000_000_000

const chip = (over: Partial<QuotaChip> = {}): QuotaChip => ({
  id: 'claude-work',
  name: 'ClaudeWork',
  kind: 'claude',
  provider: null,
  plan: 'team',
  windows: [
    { id: 'five_hour', label: 'Session', kind: 'session', usedPercent: 29, resetsAt: now + 2 * hour, windowMinutes: 300 },
    { id: 'seven_day', label: 'Weekly', kind: 'weekly', usedPercent: 40, resetsAt: now + 100 * hour, windowMinutes: 10_080 },
  ],
  extra: null,
  working: 0,
  enabled: true,
  exhausted: false,
  signedOut: false,
  reason: null,
  checkedAt: now - 60_000,
  inUse: false,
  chosen: false,
  rules: [{ words: 'Keeps 10% of Weekly until Mon, Dec 8, 09:00', exhausted: false }],
  ...over,
})

const Message = UiSchema.TaggedEnum({ Toggle: { account: Schema.String }, Budgets: { account: Schema.String } })
const Def = Html.component({ name: 'CardHost', model: Schema.Struct({ toggled: Schema.String, budgets: Schema.String }), message: Message })

const host = (shown: QuotaChip) =>
  Def.make({
    init: $ => $.set({ toggled: '', budgets: '' }),
    update: {
      Toggle: ($, { account }) => $.evolve({ toggled: account }),
      Budgets: ($, { account }) => $.evolve({ budgets: account }),
    },
    view: (h, model) =>
      h.div.children(
        QuotaCard.card(h, {
          chip: shown,
          now,
          onToggleEnabled: Message.Toggle({ account: shown.id }),
          onBudgets: Message.Budgets({ account: shown.id }),
        }),
        h.output.attr('data-toggled-for', model.toggled).attr('data-budgets-for', model.budgets),
      ),
  })

describe('the account card', () => {
  it.effect('scene: the plan badge, each window with what is left and its reset, and when it was read', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(host(chip()), {})
      s.expect(Locator.attr('data-part', 'account-plan'))
        .toHaveText('Team')
        .expect(Locator.attr('data-account-window', 'five_hour'))
        .toHaveText(/Session.*71% left · 2h/)
        .expect(Locator.attr('data-account-window', 'seven_day'))
        .toHaveText(/Weekly.*60% left/)
        .expect(Locator.attr('data-part', 'account-updated'))
        .toHaveText(/Updated 1m ago · \S+/)
    }),
  )

  // Owner 2026-12-11: the full-width "Enable account" row took a line per card; the switch now ends the name's line.
  it.effect('scene: the enable switch ends the card header, named for its account, checked while the account routes', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(host(chip()), {})
      s.expect(Locator.attr('data-account-card-menu', 'claude-work'))
        .toBeAbsent()
        .expect(Locator.attr('data-account-enable', 'claude-work'))
        .toHaveAttribute('aria-checked', 'true')
        .expect(Locator.attr('data-account-enable', 'claude-work'))
        .toHaveAttribute('aria-label', /^Turn off /)
        .expect(Locator.text('Enable account'))
        .toBeAbsent()
        .click(Locator.attr('data-account-enable', 'claude-work'))
        .expect(Locator.attr('data-toggled-for', 'claude-work'))
        .toExist()
    }),
  )

  it.effect('scene: a window at 15% or less reads amber, a spent one red with the limit badge', () =>
    Effect.gen(function* () {
      const windows = [
        { id: 'five_hour', label: 'Session', kind: 'session' as const, usedPercent: 100, resetsAt: now + 2 * hour, windowMinutes: 300 },
        { id: 'seven_day', label: 'Weekly', kind: 'weekly' as const, usedPercent: 87, resetsAt: now + 100 * hour, windowMinutes: 10_080 },
      ]
      const s = yield* HtmlScene.make(host(chip({ windows })), {})
      s.expect(Locator.attr('data-part', 'account-limit'))
        .toHaveText('Limit reached')
        .expect(Locator.attr('data-account-window', 'five_hour'))
        .toHaveText(/0% left · 2h/)
        .expect(Locator.attr('data-account-window', 'five_hour'))
        .toHaveAttribute('data-spent', '')
        .expect(Locator.attr('data-account-window', 'seven_day'))
        .toHaveText(/13% left/)
    }),
  )

  it.effect('scene: the rules that hold the account read as sentences, and Budgets opens their settings', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(host(chip()), {})
      s.expect(Locator.attr('data-part', 'account-rules'))
        .toHaveText(/Keeps 10% of Weekly until Mon, Dec 8, 09:00/)
        .click(Locator.attr('data-part', 'account-budgets'))
        .expect(Locator.attr('data-budgets-for', 'claude-work'))
        .toExist()
    }),
  )

  it.effect('scene: a share rule reads what it used, and a spent one is marked for the danger ink', () =>
    Effect.gen(function* () {
      const rules = [
        { words: '20% of Weekly until Sat, Dec 13, 23:00 · 6% used', exhausted: false },
        { words: '20% of Session over 2 windows · 21% used', exhausted: true },
      ]
      const s = yield* HtmlScene.make(host(chip({ rules })), {})
      s.expect(Locator.attr('data-part', 'account-rules'))
        .toHaveText(/20% of Weekly until Sat, Dec 13, 23:00 · 6% used/)
        .expect(Locator.attr('data-rule', 'exhausted'))
        .toHaveText('20% of Session over 2 windows · 21% used')
    }),
  )
})
