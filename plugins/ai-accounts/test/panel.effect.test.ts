// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { SelectField, SelectFieldEvents } from '@maocode/web-plugin/select-field'
import { IslandEvents } from '@maocode/web-plugin'
import { Effect } from 'effect'
import { type AccountView, noLocalProfile } from '../src/contracts.ts'
import type { AccountModelRow, AccountModelSettings } from '../src/panel-contracts.ts'
import { AddAccountEvents } from '../src/ui/add-account.ts'
import { AddAccountChild, AiAccountsPanelNoDeps } from '../src/ui/panel.ts'
import { accountsUrl, ChangeSettings, LoadAccounts, LoadRules, LoadSettings, PanelMessage, WriteAccount } from '../src/ui/panel-state.ts'

/**
 * DSH's AI accounts panel on Effect UI (owner round 7, r7-img3): the list of accounts (only real ones), the
 * selected account's header and its Models / Settings / Usage tabs. Each scene drives one press and asserts the one
 * operation it asks for; the operations themselves are proven against the real store in `account-panel-ops.test.ts`.
 */

const view = (id: string, over: Partial<AccountView['account']> = {}, signedIn = true): AccountView => ({
  account: {
    id,
    kind: 'codex',
    displayName: `Codex ${id}`,
    host: 'local',
    profileDir: `/profiles/${id}`,
    secret: null,
    provider: null,
    enabled: true,
    priority: 0,
    labels: [],
    allowExtraUsage: false,
    createdAt: 1_767_225_600_000,
    ...over,
  },
  auth: { account: id, state: signedIn ? 'authenticated' : 'unauthenticated', method: signedIn ? 'chatgpt' : null, detail: '', checkedAt: 1_767_225_600_000 },
  quota: null,
})

/** When the scenes' accounts were read: two days and three hours before a window's reset. */
const readAt = 1_767_225_700_000
const hour = 3_600_000

const work = view('work')
const home = view('home', { displayName: 'Codex home', priority: 1 }, false)

const row = (id: string, over: Partial<AccountModelRow> = {}): AccountModelRow => ({
  id,
  efforts: ['low', 'medium', 'high'],
  effort: null,
  autoEffort: null,
  contextWindow: 400_000,
  contextWindowChoices: [128_000, 272_000],
  contextWindowOverride: null,
  shown: true,
  favorite: false,
  custom: false,
  overridden: false,
  ...over,
})

const models = ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-5.5', 'gpt-5.5-mini', 'gpt-5', 'gpt-5-mini', 'gpt-4.1'].map(id => row(id))

const settingsOf = (account: string, over: Partial<AccountModelSettings> = {}): AccountModelSettings => ({
  account,
  kind: 'codex',
  inherit: false,
  defaultEffort: null,
  effortChoices: ['low', 'medium', 'high'],
  models,
  shown: models.length,
  available: models.length,
  catalog: { state: 'configured', detail: '7 models configured.' },
  ...over,
})

const loaded = (focus = '') =>
  PanelMessage.Loaded({
    accounts: [work, home],
    recovery: [],
    now: readAt,
    focus,
  })

/** A panel opened on a URL that names none of its state. */
const fresh = () => Effect.map(HtmlScene.make(AiAccountsPanelNoDeps, {}), s => s.resolve(accountsUrl.reading, accountsUrl.defaults))

/** A panel with its first read answered and the first account's models loaded. */
const opened = () =>
  Effect.gen(function* () {
    const s = yield* fresh()
    return s.resolve(LoadAccounts, loaded()).resolve(LoadSettings, PanelMessage.LoadedSettings({ settings: settingsOf('work') }))
  })

describe('AI accounts panel', () => {
  it.effect('scene: an account written anywhere (accounts.watch) reads the list again, and a removed one leaves it', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      assert.include(s.subscriptions, 'changes')
      s.subscription('changes', PanelMessage.StoreChanged())
        .expectHas(LoadAccounts.make())
        .resolve(LoadAccounts, PanelMessage.Loaded({ accounts: [work], recovery: [], now: readAt, focus: '' }))
        .expect(Locator.attr('data-account-card', 'home'))
        .toBeAbsent()
        .resolve(LoadSettings, PanelMessage.LoadedSettings({ settings: settingsOf('work') }))
    }),
  )

  it.effect('scene: the list draws each account and no built-in provider, the first selected, its models read', () =>
    Effect.gen(function* () {
      const s = yield* fresh()
      s.resolve(LoadAccounts, loaded())
        .expectExact(LoadSettings.make({ account: 'work' }))
        .expect(Locator.attr('data-accounts-count', ''))
        .toHaveText('2')
        .expect(Locator.attr('data-account-card', 'work'))
        .toHaveAttribute('aria-current', 'true')
        // A signed-out account says so in words; a healthy one shows its dot alone.
        .expect(Locator.attr('data-account-card', 'home'))
        .toHaveText(/Sign-in expired/)
        .expect(Locator.text('Built-in provider'))
        .toBeAbsent()
        .resolve(LoadSettings, PanelMessage.LoadedSettings({ settings: settingsOf('work') }))
    }),
  )

  it.effect('scene: the Models table folds after five rows, with the counts and the source column', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.expect(Locator.attr('data-model', 'gpt-6-luna'))
        .toExist()
        .expect(Locator.attr('data-model', 'gpt-5-mini'))
        .toBeAbsent()
        .expect(Locator.attr('data-model-fold', ''))
        .toHaveText(/Show 2 more models/)
        .expect(Locator.attr('data-model-counts', ''))
        .toHaveText('7 shown · 7 available')
        .click(Locator.attr('data-model-fold', ''))
        .expect(Locator.attr('data-model', 'gpt-4.1'))
        .toExist()
        .expect(Locator.attr('data-model-fold', ''))
        .toHaveText(/Show fewer models/)
    }),
  )

  it.effect('scene: Show, the star, an effort and a window are each one accounts.modelSettings.update', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('data-model-show', 'gpt-5.5'))
        .expectExact(ChangeSettings.make({ change: { account: 'work', model: 'gpt-5.5', shown: false } }))
        .resolve(ChangeSettings, PanelMessage.LoadedSettings({ settings: settingsOf('work') }))
        .click(Locator.attr('data-model-star', 'gpt-5'))
        .expectExact(ChangeSettings.make({ change: { account: 'work', model: 'gpt-5', favorite: true } }))
        .resolve(ChangeSettings, PanelMessage.LoadedSettings({ settings: settingsOf('work') }))
        .childEmit(SelectField, 'effort-gpt-6-luna', SelectFieldEvents.Changed({ value: 'high' }))
        .expectExact(ChangeSettings.make({ change: { account: 'work', model: 'gpt-6-luna', effort: 'high' } }))
        .resolve(ChangeSettings, PanelMessage.LoadedSettings({ settings: settingsOf('work') }))
        .childEmit(SelectField, 'window-gpt-6-luna', SelectFieldEvents.Changed({ value: '128000' }))
        .expectExact(ChangeSettings.make({ change: { account: 'work', model: 'gpt-6-luna', contextWindow: 128_000 } }))
        .resolve(ChangeSettings, PanelMessage.LoadedSettings({ settings: settingsOf('work') }))
    }),
  )

  it.effect('scene: inheriting hides the Source column, and a custom model is added by id', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.childEmit(SelectField, 'mode', SelectFieldEvents.Changed({ value: 'inherit' }))
        .expectExact(ChangeSettings.make({ change: { account: 'work', inherit: true } }))
        .resolve(ChangeSettings, PanelMessage.LoadedSettings({ settings: settingsOf('work', { inherit: true }) }))
        .expect(Locator.attr('data-source', 'inherited'))
        .toBeAbsent()
        .click(Locator.attr('data-add-model', ''))
        .type(Locator.attr('data-custom-model', ''), 'gpt-7-preview')
        .click(Locator.attr('data-custom-model-add', ''))
        .expectExact(ChangeSettings.make({ change: { account: 'work', addModel: 'gpt-7-preview' } }))
        .resolve(ChangeSettings, PanelMessage.LoadedSettings({ settings: settingsOf('work') }))
    }),
  )

  it.effect('scene: Show this account, extra usage and the order are account writes', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('id', 'show-work'))
        .expectExact(WriteAccount.make({ write: { _tag: 'Enable', account: 'work', enabled: false } }))
        .resolve(WriteAccount, PanelMessage.Changed({ notice: '' }))
        .resolve(LoadAccounts, loaded())
        .resolve(LoadSettings, PanelMessage.LoadedSettings({ settings: settingsOf('work') }))
        .click(Locator.attr('data-tab', 'settings'))
        .expect(Locator.attr('data-tab-panel', 'settings'))
        .toHaveText(/Account details.*Model defaults.*Routing and priority.*Extra usage/)
        .click(Locator.attr('id', 'extra-work'))
        .expectExact(WriteAccount.make({ write: { _tag: 'ExtraUsage', account: 'work', enabled: true } }))
        .resolve(WriteAccount, PanelMessage.Changed({ notice: '' }))
        .resolve(LoadAccounts, loaded())
        .resolve(LoadSettings, PanelMessage.LoadedSettings({ settings: settingsOf('work') }))
        .click(Locator.attr('data-move', 'later'))
        .expectExact(WriteAccount.make({ write: { _tag: 'Move', account: 'work', direction: 'later' } }))
        .resolve(WriteAccount, PanelMessage.Failed({ message: 'the store is locked' }))
    }),
  )

  it.effect('scene: opened on an account (the route chip), it starts on that account with its detail showing', () =>
    Effect.gen(function* () {
      const s = yield* fresh()
      s.resolve(LoadAccounts, loaded('home'))
        .expectExact(LoadSettings.make({ account: 'home' }))
        .expect(Locator.attr('data-account-card', 'home'))
        .toHaveAttribute('aria-current', 'true')
        .expect(Locator.attr('data-ai-accounts-panel', ''))
        .toHaveAttribute('data-view', 'detail')
        // A narrow pane goes back to the list.
        .click(Locator.attr('data-panel-back', ''))
        .expect(Locator.attr('data-ai-accounts-panel', ''))
        .toHaveAttribute('data-view', 'list')
        .resolve(LoadSettings, PanelMessage.LoadedSettings({ settings: settingsOf('work') }))
    }),
  )

  it.effect('scene: a Vibe account with no profile on this machine reads No local profile and offers to adopt this machine’s login', () =>
    Effect.gen(function* () {
      const vibe = view('vibe-dsh', { kind: 'vibe', displayName: 'Mistral Vibe (DSH)', profileDir: null })
      const absent: AccountView = {
        ...vibe,
        auth: { account: 'vibe-dsh', state: 'unknown', method: noLocalProfile, detail: 'No Vibe profile for this account on this machine.', checkedAt: 1 },
      }
      const s = yield* fresh()
      s.resolve(LoadAccounts, PanelMessage.Loaded({ accounts: [absent], recovery: [], now: readAt, focus: '' }))
        .resolve(LoadSettings, PanelMessage.LoadedSettings({ settings: settingsOf('vibe-dsh') }))
        .expect(Locator.inside(Locator.attr('data-detail-head', 'vibe-dsh'), Locator.attr('data-status', 'No local profile')))
        .toExist()
        .click(Locator.attr('data-adopt-login', 'vibe-dsh'))
        .expectExact(WriteAccount.make({ write: { _tag: 'Adopt', kind: 'vibe' } }))
        .expect(Locator.attr('data-adopt-login', 'vibe-dsh'))
        .toBeDisabled()
        .resolve(WriteAccount, PanelMessage.Changed({ notice: 'Adopted this machine’s login as vibe.' }))
        .resolve(LoadAccounts, PanelMessage.Loaded({ accounts: [absent], recovery: [], now: readAt, focus: '' }))
        .resolve(LoadSettings, PanelMessage.LoadedSettings({ settings: settingsOf('vibe-dsh') }))
        .expect(Locator.attr('data-panel-notice', ''))
        .toHaveText(/Adopted this machine’s login/)
    }),
  )

  it.effect('scene: Check again says Checking… at once, adds no line above the panel, and the status is the answer', () =>
    Effect.gen(function* () {
      const vibe = view('vibe-1', { kind: 'vibe', displayName: 'Mistral Vibe 1' })
      const before: AccountView = { ...vibe, auth: null }
      const after: AccountView = {
        ...vibe,
        auth: {
          account: 'vibe-1',
          state: 'unknown',
          method: null,
          detail: 'Mistral Vibe has no status command: run accounts.login.',
          checkedAt: 1_767_225_660_000,
        },
      }
      const s = yield* fresh()
      s.resolve(LoadAccounts, PanelMessage.Loaded({ accounts: [before], recovery: [], now: readAt, focus: '' }))
        .resolve(LoadSettings, PanelMessage.LoadedSettings({ settings: settingsOf('vibe-1') }))
        .expect(Locator.attr('data-detail-head', 'vibe-1'))
        .toHaveText(/Not checked yet.*Not checked/)
        .click(Locator.attr('data-tab', 'settings'))
        .click(Locator.attr('data-settings-check', ''))
        .expectExact(WriteAccount.make({ write: { _tag: 'Check', account: 'vibe-1' } }))
        // Pending, before any answer: the header's status and the button both say so.
        .expect(Locator.inside(Locator.attr('data-detail-head', 'vibe-1'), Locator.attr('data-status', 'Checking…')))
        .toExist()
        .expect(Locator.attr('data-settings-check', ''))
        .toHaveText('Checking…')
        .expect(Locator.attr('data-settings-check', ''))
        .toBeDisabled()
        .resolve(WriteAccount, PanelMessage.Changed({ notice: '' }))
        .expect(Locator.attr('data-panel-notice', ''))
        .toBeAbsent()
        .resolve(LoadAccounts, PanelMessage.Loaded({ accounts: [after], recovery: [], now: readAt, focus: '' }))
        .resolve(LoadSettings, PanelMessage.LoadedSettings({ settings: settingsOf('vibe-1') }))
        // A check that could not confirm the sign-in is Unconfirmed, with its reason on hover, never Not checked.
        .expect(Locator.inside(Locator.attr('data-detail-head', 'vibe-1'), Locator.attr('data-status', 'Unconfirmed')))
        .toHaveAttribute('data-tip', 'Mistral Vibe has no status command: run accounts.login.')
        .expect(Locator.attr('data-detail-head', 'vibe-1'))
        .toHaveText(/Sign-in unconfirmed/)
        .expect(Locator.attr('data-settings-check', ''))
        .toHaveText('Check again')
    }),
  )

  it.effect('scene: a card carries its plan and the window that limits it; an unknown quota draws no bar; Usage reads like the status card', () =>
    Effect.gen(function* () {
      const claude: AccountView = {
        ...view('max', { kind: 'claude', displayName: 'Claude Max' }),
        quota: {
          account: 'max',
          state: 'known',
          windows: [
            { id: 'five_hour', label: 'Session', kind: 'session', usedPercent: 72, resetsAt: readAt + 51 * hour, windowMinutes: 300 },
            { id: 'seven_day', label: 'Weekly', kind: 'weekly', usedPercent: 30, resetsAt: readAt + 120 * hour, windowMinutes: 10_080 },
          ],
          extraUsage: null,
          plan: 'max',
          exhausted: false,
          exhaustedUntil: null,
          remainingPercent: 28,
          reason: null,
          checkedAt: readAt,
        },
      }
      const s = yield* fresh()
      s.resolve(LoadAccounts, PanelMessage.Loaded({ accounts: [claude, work], recovery: [], now: readAt, focus: '' }))
        .resolve(LoadSettings, PanelMessage.LoadedSettings({ settings: settingsOf('max') }))
        .expect(Locator.attr('data-account-card', 'max'))
        .toHaveText(/Max · chatgpt/)
        .expect(Locator.inside(Locator.attr('data-account-card', 'max'), Locator.attr('data-part', 'account-quota')))
        .toHaveText(/Session.*28% left.*2d 3h.*Weekly.*70% left.*5d/)
        .expect(Locator.inside(Locator.attr('data-account-card', 'work'), Locator.attr('data-part', 'account-quota')))
        .toBeAbsent()
        .click(Locator.attr('data-tab', 'usage'))
        .resolve(LoadRules, PanelMessage.LoadedRules({ rules: [] }))
        .expect(Locator.attr('data-part', 'usage-windows'))
        .toHaveText(/Session.*28% left.*Resets in 2d 3h.*Weekly.*70% left.*Resets in 5d/)
        .expect(Locator.attr('data-part', 'usage-updated'))
        .toHaveText(/^Updated just now · /)
    }),
  )

  it.effect('scene: a failed read says why', () =>
    Effect.gen(function* () {
      const s = yield* fresh()
      s.resolve(LoadAccounts, PanelMessage.Failed({ message: 'accounts.list failed: the store is locked' }))
        .expect(Locator.attr('data-panel-error', ''))
        .toHaveText('accounts.list failed: the store is locked')
    }),
  )

  it.effect('scene: no account yet: the empty list and the header both open the add-account dialog', () =>
    Effect.gen(function* () {
      const s = yield* fresh()
      s.resolve(LoadAccounts, PanelMessage.Loaded({ accounts: [], recovery: [], now: readAt, focus: '' }))
        .expect(Locator.attr('data-accounts-empty', ''))
        .toHaveText(/No accounts yet/)
        .expect(Locator.attr('data-add-account', 'empty'))
        .toHaveAttribute('aria-expanded', 'false')
        .click(Locator.attr('data-add-account', 'empty'))
        .expect(Locator.attr('data-add-account', 'head'))
        .toHaveAttribute('aria-expanded', 'true')
      s.childEmit(AddAccountChild, 'add-account', AddAccountEvents.Closed({ added: '' }))
        .expect(Locator.attr('data-add-account', 'head'))
        .toHaveAttribute('aria-expanded', 'false')
        .click(Locator.attr('data-add-account', 'head'))
        .expect(Locator.attr('data-add-account', 'empty'))
        .toHaveAttribute('aria-expanded', 'true')
    }),
  )

  it.effect('scene: an account the dialog added is selected and the list reads again', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('data-add-account', 'head'))
        .childEmit(AddAccountChild, 'add-account', AddAccountEvents.Closed({ added: 'home' }))
        .expectExact(LoadAccounts.make())
        .expect(Locator.attr('data-panel-notice', ''))
        .toHaveText('Added Codex home.')
        .resolve(LoadAccounts, loaded())
        .expectExact(LoadSettings.make({ account: 'home' }))
        .expect(Locator.attr('data-account-card', 'home'))
        .toHaveAttribute('aria-current', 'true')
        .resolve(LoadSettings, PanelMessage.LoadedSettings({ settings: settingsOf('home') }))
    }),
  )

  it.effect('scene: two panels keep their own selection, tab and search (writing plugins, rule 7)', () =>
    Effect.gen(function* () {
      const one = yield* opened()
      const two = yield* opened()
      one
        .click(Locator.attr('data-account-select', 'home'))
        .expectExact(LoadSettings.make({ account: 'home' }))
        .resolve(LoadSettings, PanelMessage.LoadedSettings({ settings: settingsOf('home') }))
        .click(Locator.attr('data-tab', 'usage'))
        .resolve(LoadRules, PanelMessage.LoadedRules({ rules: [] }))
        .type(Locator.attr('data-account-search', ''), 'home')
        .resolve(accountsUrl.writing, undefined)
      one.expect(Locator.attr('data-account-card', 'home')).toHaveAttribute('aria-current', 'true')
      one.expect(Locator.attr('data-tab-panel', 'usage')).toExist()
      one.expect(Locator.attr('data-account-card', 'work')).toBeAbsent()
      two.expect(Locator.attr('data-account-card', 'work')).toHaveAttribute('aria-current', 'true')
      two.expect(Locator.attr('data-tab-panel', 'models')).toExist()
      two.expect(Locator.attr('data-account-card', 'home')).toExist()
    }),
  )

  it.effect('scene: the Usage tab reads the rules on the account as sentences, and Budgets opens their settings', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('data-tab', 'usage'))
        .expectExact(LoadRules.make())
        .resolve(
          LoadRules,
          PanelMessage.LoadedRules({
            rules: [
              { account: 'work', words: '20% of Weekly until Sat, Dec 13, 23:00 · 6% used', exhausted: false },
              { account: 'work', words: 'Uses all of Session for 2 windows · 1 of 2 · until 15:00', exhausted: true },
              { account: 'home', words: 'Keeps 10% of Weekly', exhausted: false },
            ],
          }),
        )
        .expect(Locator.attr('data-part', 'account-rules'))
        .toHaveText(/20% of Weekly until Sat, Dec 13, 23:00 · 6% used.*Uses all of Session for 2 windows · 1 of 2 · until 15:00/)
        .expect(Locator.text('Keeps 10% of Weekly'))
        .toBeAbsent()
        .expect(Locator.attr('data-rule', 'exhausted'))
        .toHaveText('Uses all of Session for 2 windows · 1 of 2 · until 15:00')
        .click(Locator.attr('data-usage-budgets', ''))
        .emitted(IslandEvents.RunCommand({ command: 'settings.section', input: { section: 'plugin:budgets' } }))
    }),
  )

  it.effect('scene: with no rule (budgets off), the Usage tab draws no Rules section', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('data-tab', 'usage'))
        .resolve(LoadRules, PanelMessage.LoadedRules({ rules: [] }))
        .expect(Locator.attr('data-part', 'account-rules'))
        .toBeAbsent()
        .expect(Locator.attr('data-usage-budgets', ''))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a link opens the panel on its search', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AiAccountsPanelNoDeps, {})
      s.resolve(accountsUrl.reading, { q: 'work' })
        .resolve(LoadAccounts, loaded())
        .resolve(LoadSettings, PanelMessage.LoadedSettings({ settings: settingsOf('work') }))
        .expect(Locator.attr('data-account-search', ''))
        .toHaveValue('work')
        .expect(Locator.attr('data-account-card', 'home'))
        .toBeAbsent()
    }),
  )
})
