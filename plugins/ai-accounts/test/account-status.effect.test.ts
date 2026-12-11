// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import {
  AccountStatusMessage,
  AccountStatusNoDeps,
  FindBar,
  FitChips,
  LoadAccounts,
  LoadRules,
  RefreshAccounts,
  ResizeCards,
  SavePrefs,
  SetEnabled,
  type QuotaChip,
} from '../src/ui/status.ts'

/**
 * The status bar's account chips and their cards. A reading that nobody refreshes goes stale (owner round 35: Codex
 * read "limit reached · updated 6d ago" while it had quota), so the bar asks `accounts.refresh` — which re-reads only
 * stale accounts and spends no tokens — when it mounts and when the cards open, and draws what the list says meanwhile.
 */

const hour = 3_600_000
const now = 1_765_000_000_000

const chip = (over: Partial<QuotaChip> = {}): QuotaChip => ({
  id: 'codex-default',
  name: 'Codex (existing login)',
  kind: 'codex',
  provider: null,
  plan: 'plus',
  windows: [
    { id: 'primary', label: 'Session', kind: 'session', usedPercent: 100, resetsAt: now - 149 * hour, windowMinutes: 300 },
    { id: 'secondary', label: 'Weekly', kind: 'weekly', usedPercent: 47, resetsAt: now - hour, windowMinutes: 10_080 },
  ],
  extra: null,
  working: 0,
  enabled: true,
  exhausted: false,
  signedOut: false,
  reason: null,
  checkedAt: now - 151 * hour,
  inUse: false,
  chosen: false,
  rules: [],
  ...over,
})

/** The chips a read answered with: every account drawn unless a test asks for the `known` bar (`ai-accounts.statusBar`). */
const loaded = (chips: ReadonlyArray<QuotaChip>, hidden: ReadonlyArray<string> = [], bar: 'known' | 'all' = 'all') =>
  AccountStatusMessage.Loaded({ chips, now, thread: '', prefs: { order: [], pinned: [], hidden, shortNames: true }, edits: 0, bar })

/** A read with no answer for `ai-accounts.statusBar`: the bar keeps its own default, `known`. */
const readWithoutSetting = (chips: ReadonlyArray<QuotaChip>) =>
  AccountStatusMessage.Loaded({ chips, now, thread: '', prefs: { order: [], pinned: [], hidden: [], shortNames: true }, edits: 0 })

const claude = chip({
  id: 'claude-work',
  name: 'ClaudeWork',
  kind: 'claude',
  plan: 'team',
  windows: [{ id: 'five_hour', label: 'Current session', kind: 'session', usedPercent: 95, resetsAt: now + 2 * hour, windowMinutes: 300 }],
  checkedAt: now - 60_000,
})
const alex = chip({
  id: 'codex-alex2',
  name: 'Codex alex2',
  windows: [{ id: 'primary', label: 'Session', kind: 'session', usedPercent: 20, resetsAt: now + hour, windowMinutes: 300 }],
  checkedAt: now - 60_000,
})

/** Sixteen accounts and more: the bar folds the chips its one line has no room for into "+N". */
const many: ReadonlyArray<QuotaChip> = Array.from({ length: 20 }, (_, index) =>
  chip({
    id: `codex-${index}`,
    name: `Codex ${index}`,
    windows: [{ id: 'weekly', label: 'Weekly', kind: 'weekly', usedPercent: 10 + index, resetsAt: now + 6 * hour, windowMinutes: 10_080 }],
    checkedAt: now - 60_000,
  }),
)

/** The cards open on three accounts, every first read answered. */
const opened = (hidden: ReadonlyArray<string> = []) =>
  Effect.map(mounted(), s =>
    s
      .resolve(RefreshAccounts, loaded([chip(), claude, alex], hidden))
      .click(Locator.attr('data-account-chip', hidden.includes('codex-default') ? 'claude-work' : 'codex-default'))
      .resolve(RefreshAccounts, loaded([chip(), claude, alex], hidden))
      .resolve(LoadRules, AccountStatusMessage.LoadedRules({ rules: [] }))
      // The cards' corner grip: a drag reports one size on release.
      .expectMount(ResizeCards({})),
  )

const mounted = () =>
  Effect.map(HtmlScene.make(AccountStatusNoDeps, {}), s =>
    s
      .resolve(LoadAccounts, loaded([chip()]))
      // The bar's fit-to-width mount (`FitChips`) runs for the bar's whole life: acknowledged, never ended here.
      .expectMount(FitChips({}))
      // The bar the chips sit in: the cards open from its left end.
      .mounted(FindBar, 'page-statusbar')
      .resolve(LoadRules, AccountStatusMessage.LoadedRules({ rules: [] })),
  )

describe('the status bar account chips', () => {
  // Owner 2026-12-11: DSH's usage popover is resizable from its corner; ours had one fixed size.
  it.effect('scene: the cards keep the size their corner grip was dragged or nudged to, saved with the chip preferences', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.mounted(ResizeCards({}), { width: 620, height: 480 })
        .expectHas(SavePrefs.make({ prefs: { order: [], pinned: [], hidden: [], shortNames: true, size: { width: 620, height: 480 } } }))
        .resolve(SavePrefs, AccountStatusMessage.Refreshed())
        .resolve(LoadAccounts, loaded([chip(), claude, alex]))
        .expect(Locator.attr('data-part', 'account-cards'))
        .toHaveAttribute('style', /width:\s?min\(620px.*height:\s?min\(480px/)
        .keydown(Locator.attr('data-part', 'account-cards-grip'), 'ArrowRight')
        .expectHas(SavePrefs.make({ prefs: { order: [], pinned: [], hidden: [], shortNames: true, size: { width: 636, height: 480 } } }))
        .resolve(SavePrefs, AccountStatusMessage.Refreshed())
        .resolve(LoadAccounts, loaded([chip(), claude, alex]))
    }),
  )

  // Owner 2026-12-11: disabling or removing an account in the AI accounts panel left the chips stale until the minute tick.
  it.effect('scene: a write to an account or to the bar settings, anywhere, reads the chips again at once', () =>
    Effect.gen(function* () {
      const s = yield* mounted()
      assert.include(s.subscriptions, 'changes')
      s.resolve(RefreshAccounts, loaded([chip()]))
        .subscription('changes', AccountStatusMessage.Refreshed())
        .expectHas(LoadAccounts.make({ edits: 0 }))
        .resolve(LoadAccounts, loaded([]))
        .expect(Locator.attr('data-account-chip', 'codex-default'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: mounting asks accounts.refresh for the stale readings, and the chips draw the list meanwhile', () =>
    Effect.gen(function* () {
      const s = yield* mounted()
      s.expectHas(RefreshAccounts.make({ edits: 0 }))
        .expect(Locator.attr('data-account-chip', 'codex-default'))
        .toExist()
        .resolve(
          RefreshAccounts,
          loaded([chip({ windows: [{ id: 'primary', label: 'Session', kind: 'session', usedPercent: 12, resetsAt: now + hour, windowMinutes: 300 }] })]),
        )
        .expect(Locator.attr('data-part', 'account-words'))
        .toHaveText('88%')
    }),
  )

  it.effect('scene: a reading whose windows all reset since says nothing, never "limit"', () =>
    Effect.gen(function* () {
      const s = yield* mounted()
      s.resolve(RefreshAccounts, loaded([chip()]))
        .expect(Locator.attr('data-part', 'account-words'))
        .toHaveText('')
        .expect(Locator.attr('data-account-chip', 'codex-default'))
        .toHaveAttribute('data-tone', 'ok')
    }),
  )

  it.effect('scene: a chip with no known percentage draws its badge and its word alone, never an empty bar', () =>
    Effect.gen(function* () {
      const live = { id: 'primary', label: 'Session', kind: 'session' as const, usedPercent: 12, resetsAt: now + hour, windowMinutes: 300 }
      /** A fresh mount, whose one pending read answers with `over`: each resolve needs its own running read. */
      const shown = (over: Partial<QuotaChip>) => Effect.map(mounted(), s => s.resolve(RefreshAccounts, loaded([chip(over)])))
      // Unreported: no reading at all, so no track and no dash.
      const unreported = yield* shown({ windows: [] })
      unreported
        .expect(Locator.attr('data-account-chip', 'codex-default'))
        .toHaveText(/^CEL/u)
        .expect(Locator.attr('data-part', 'account-words'))
        .toHaveText('')
        .expect(Locator.attr('data-part', 'account-meter'))
        .toBeAbsent()
      // Signed out: its word is the next step.
      const signedOut = yield* shown({ windows: [], signedOut: true })
      signedOut.expect(Locator.attr('data-part', 'account-words')).toHaveText('sign in').expect(Locator.attr('data-part', 'account-meter')).toBeAbsent()
      // Off: the word stays, and its known window draws no bar either.
      const off = yield* shown({ enabled: false, windows: [live] })
      off.expect(Locator.attr('data-part', 'account-words')).toHaveText('off').expect(Locator.attr('data-part', 'account-meter')).toBeAbsent()
      // A known percentage keeps its meter and its number.
      const known = yield* shown({ windows: [live] })
      known.expect(Locator.attr('data-part', 'account-words')).toHaveText('88%').expect(Locator.attr('data-part', 'account-meter')).toExist()
    }),
  )

  it.effect('scene: opening the cards re-reads stale accounts; a card with reset windows shows no limit badge', () =>
    Effect.gen(function* () {
      const s = yield* mounted()
      s.resolve(RefreshAccounts, loaded([chip()]))
        .click(Locator.attr('data-account-chip', 'codex-default'))
        .expectHas(RefreshAccounts.make({ edits: 0 }))
        .resolve(RefreshAccounts, loaded([chip()]))
        .resolve(LoadRules, AccountStatusMessage.LoadedRules({ rules: [] }))
        .expectMount(ResizeCards({}))
        .expect(Locator.attr('data-part', 'account-limit'))
        .toBeAbsent()
        .expect(Locator.attr('data-account-window', 'primary'))
        .toHaveText(/Session.*Reset/)
    }),
  )

  it.effect('scene: a chip names the account by its initials, punctuation left out', () =>
    Effect.gen(function* () {
      const s = yield* mounted()
      s.resolve(RefreshAccounts, loaded([chip()]))
        .expect(Locator.attr('data-account-chip', 'codex-default'))
        .toHaveText(/^CEL/)
    }),
  )

  it.effect('scene: the provider filter shows every provider with an account, and narrows the cards to one', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.expect(Locator.attr('data-account-provider', 'all'))
        .toHaveAttribute('aria-pressed', 'true')
        .expect(Locator.attr('data-account-provider', 'claude'))
        .toExist()
        .expect(Locator.attr('data-account-card', 'claude-work'))
        .toExist()
        .click(Locator.attr('data-account-provider', 'codex'))
        .expect(Locator.attr('data-account-card', 'claude-work'))
        .toBeAbsent()
        .expect(Locator.attr('data-account-card', 'codex-alex2'))
        .toExist()
    }),
  )

  it.effect('scene: Refresh re-reads the stale accounts, and the switch turns an account off at once', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('data-part', 'account-refresh'))
        .expectHas(RefreshAccounts.make({ edits: 0 }))
        .expect(Locator.attr('data-part', 'account-refresh'))
        .toHaveAttribute('aria-busy', 'true')
        .resolve(RefreshAccounts, loaded([chip(), claude, alex]))
        .click(Locator.attr('data-account-enable', 'codex-alex2'))
        .expectHas(SetEnabled.make({ account: 'codex-alex2', enabled: false }))
        .expect(Locator.attr('data-account-enable', 'codex-alex2'))
        .toHaveAttribute('aria-checked', 'false')
        .resolve(SetEnabled, AccountStatusMessage.Refreshed())
        .resolve(LoadAccounts, loaded([chip(), claude, { ...alex, enabled: false }]))
    }),
  )

  it.effect('scene: accounts hidden by the person fold into "N hidden by you", and Show brings one back', () =>
    Effect.gen(function* () {
      const s = yield* opened(['codex-default'])
      s.expect(Locator.attr('data-account-card', 'codex-default'))
        .toBeAbsent()
        .expect(Locator.attr('data-part', 'account-hidden-list'))
        .toHaveText(/1 hidden by you/)
        .click(Locator.text('1 hidden by you'))
        .click(Locator.attr('data-account-show', 'codex-default'))
        .expectHas(SavePrefs.make({ prefs: { order: [], pinned: [], hidden: [], shortNames: true } }))
        .resolve(SavePrefs, AccountStatusMessage.Refreshed())
        .resolve(LoadAccounts, loaded([chip(), claude, alex]))
        .expect(Locator.attr('data-account-card', 'codex-default'))
        .toExist()
    }),
  )

  it.effect('story: a read that started before a chip menu pick keeps the pick, so the next pick saves both', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(AccountStatusNoDeps, {})
      s.resolve(LoadAccounts, loaded([chip()]))
      s.resolve(LoadRules, AccountStatusMessage.LoadedRules({ rules: [] }))
      const pick = (value: string) => {
        s.send(AccountStatusMessage.OpenedChipMenu({ account: 'codex-default' }))
        s.send(AccountStatusMessage.PickedChipAction({ value }))
        return s.send(AccountStatusMessage.SettledChipMenu({ open: false }))
      }
      pick('short-names')
        .expectHas(SavePrefs.make({ prefs: { order: [], pinned: [], hidden: [], shortNames: false } }))
        .keepPending(SavePrefs)
      // The refresh the mount asked for read the preferences before the pick, and answers after it.
      s.resolve(RefreshAccounts, loaded([chip()]))
      assert.isFalse(s.model.prefs.shortNames)
      pick('pin').expectHas(SavePrefs.make({ prefs: { order: [], pinned: ['codex-default'], hidden: [], shortNames: false } }))
      s.resolve(SavePrefs, AccountStatusMessage.Refreshed())
      s.resolve(SavePrefs, AccountStatusMessage.Refreshed())
      s.resolve(LoadAccounts, loaded([chip()]))
      assert.deepStrictEqual(s.model.prefs, { order: [], pinned: ['codex-default'], hidden: [], shortNames: false })
    }),
  )

  it.effect('scene: 20 accounts stay on one line: the chips that do not fit fold into "+N", whose popover lists them', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AccountStatusNoDeps, {})
      // The bar measured room for four chips: its `FitChips` mount ends with that count.
      s.resolve(LoadAccounts, loaded(many))
        .resolve(RefreshAccounts, loaded(many))
        .expectMount(FitChips({}))
        .mounted(FindBar, 'page-statusbar')
        .mounted(FitChips, 4)
        .resolve(LoadRules, AccountStatusMessage.LoadedRules({ rules: [] }))
        .expect(Locator.attr('data-account-chip'))
        .toHaveCount(4)
        .expect(Locator.attr('data-account-chip', 'codex-0'))
        .toExist()
        .expect(Locator.attr('data-account-chip', 'codex-4'))
        .toBeAbsent()
        .expect(Locator.attr('data-part', 'account-overflow'))
        .toHaveText('+16')
        .click(Locator.attr('data-part', 'account-overflow'))
        .expect(Locator.attr('data-part', 'account-overflow-list'))
        .toExist()
        .expect(Locator.attr('data-account-overflow-row'))
        .toHaveCount(16)
    }),
  )

  it.effect(
    'scene: by default (no ai-accounts.statusBar answer) an account whose quota is unknown stays off the bar, and a signed-out one keeps its "sign in" chip',
    () =>
      Effect.gen(function* () {
        const never = chip({ id: 'codex-never', name: 'Codex never read', windows: [], checkedAt: null })
        const signedOut = chip({ id: 'codex-out', name: 'Codex signed out', windows: [], signedOut: true })
        const unknown = chip({ id: 'codex-shot', name: 'Codex stale' })
        const s = yield* HtmlScene.make(AccountStatusNoDeps, {})
        s.resolve(LoadAccounts, readWithoutSetting([unknown, never, signedOut]))
          .resolve(RefreshAccounts, readWithoutSetting([unknown, never, signedOut]))
          .expectMount(FitChips({}))
          .mounted(FindBar, 'page-statusbar')
          .resolve(LoadRules, AccountStatusMessage.LoadedRules({ rules: [] }))
          // `unknown`'s windows all reset since and `never` has none: both read nothing.
          .expect(Locator.attr('data-account-chip', 'codex-shot'))
          .toBeAbsent()
          .expect(Locator.attr('data-account-chip', 'codex-never'))
          .toBeAbsent()
          .expect(Locator.attr('data-account-chip', 'codex-out'))
          .toHaveText(/sign in/)
      }),
  )

  it.effect('scene: ai-accounts.statusBar set to "all" draws every account, the ones that read nothing included', () =>
    Effect.gen(function* () {
      const never = chip({ id: 'codex-never', name: 'Codex never read', windows: [], checkedAt: null })
      const s = yield* HtmlScene.make(AccountStatusNoDeps, {})
      s.resolve(LoadAccounts, loaded([alex, never], [], 'all'))
        .resolve(RefreshAccounts, loaded([alex, never], [], 'all'))
        .expectMount(FitChips({}))
        .mounted(FindBar, 'page-statusbar')
        .resolve(LoadRules, AccountStatusMessage.LoadedRules({ rules: [] }))
        .expect(Locator.attr('data-account-chip', 'codex-never'))
        .toHaveText(/^CNR/u)
        .expect(Locator.attr('data-account-chip', 'codex-alex2'))
        .toHaveText(/80%/)
    }),
  )
})
