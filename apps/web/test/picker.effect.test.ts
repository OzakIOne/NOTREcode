// @vitest-environment happy-dom
import { RevealActiveListRow } from '@maocode/web-plugin/keyboard-list'
import { HtmlCommand } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Popover, PopoverEvents } from '@effect/ui-kit'
import type { AgentInfo } from '@maocode/agent-loop/contracts'
import type { ModelInfo } from '@maocode/models/contracts'
import { Effect } from 'effect'
import { pageRegistry } from '../src/web/shell/page-registry.ts'
import { LoadDetails, OpenSettingsFix, PickerEvents, PickerMessage, PickerPanel, SaveChains, SaveStartRoute } from '../src/web/views/picker-component.ts'
import { type PickerFacts, pickerChannel } from '../src/web/views/picker-facts.ts'
import { pickerInitial } from '../src/web/views/picker.ts'

/**
 * The model picker as an Effect UI component (`plans/30-effect-ui.md`, 3b.5): the shell's picker
 * state published on the page's channel, drawn, and the keys, the query and the pick reported back.
 */

const agent = (id: string, model: string | null = 'scripted/default', modelChoices: AgentInfo['modelChoices'] = []): AgentInfo => ({
  modelChoices,
  id,
  description: '',
  model,
  systemPrompt: '',
  tools: [],
  approvalMode: 'inherit',
  maxSteps: 10,
  isDefault: id === 'default',
})

const model = (id: string, available: boolean): ModelInfo => ({ id, provider: id.split('/')[0] ?? id, available, price: null })

const facts = (seed: Partial<PickerFacts['picker']> = {}): PickerFacts => ({
  picker: {
    ...pickerInitial,
    open: true,
    agents: [agent('default'), agent('reviewer', null)],
    models: [model('scripted/default', true), model('scripted/alt', true), model('anthropic/claude', false)],
    ...seed,
  },
  selectedAgent: 'default',
  selectedModel: 'scripted/default',
  selectedEffort: '',
})

const claude: AgentInfo = {
  ...agent('claude', null, [{ id: 'claude-opus-5-5', source: 'discovered', accounts: ['claude-work'], available: true }]),
  external: true,
}
const claudeWork = { id: 'claude-work', name: 'Claude Work', kind: 'claude', provider: null, left: 73, unavailable: '', reset: null }

describe('the picker draws the shell’s picker state', () => {
  it.effect('models by who pays, the thread’s route marked, no agent rows, and an unserved model left out', () =>
    Effect.gen(function* () {
      pickerChannel.publish(facts())
      const s = yield* HtmlScene.make(PickerPanel, { scope: '' })
      s.resolve(HtmlCommand.Focus, { found: true })
      s.resolve(LoadDetails, PickerMessage.LoadedDetails({ chains: [], startRoute: null }))
      s.expectMount(RevealActiveListRow({ id: '' }))
      s.expect(Locator.attr('data-value', 'model:scripted/default')).toHaveAttribute('data-selected', 'true')
      s.expect(Locator.attr('data-value', 'model:scripted/default')).toHaveAttribute('data-active', 'true')
      s.expect(Locator.attr('data-value', 'model:anthropic/claude')).toBeAbsent()
      // Every row says how it pays: a model no account pays for is local.
      s.expect(Locator.inside(Locator.attr('data-value', 'model:scripted/alt'), Locator.attr('data-part', 'row-left'))).toHaveText('local')
      s.expect(Locator.attr('data-value', 'agent:default')).toBeAbsent()
      s.expect(Locator.attr('data-value', 'agent:reviewer')).toBeAbsent()
      s.click(Locator.attr('data-value', 'model:scripted/alt')).emitted(PickerEvents.Ran({ key: 'model:scripted/alt', effort: null, account: null }))
    }),
  )

  it.effect('the arrows move through the available rows, Enter picks the highlighted one, Escape closes', () =>
    Effect.gen(function* () {
      pickerChannel.publish(facts())
      const s = yield* HtmlScene.make(PickerPanel, { scope: '' })
      s.resolve(HtmlCommand.Focus, { found: true })
      s.resolve(LoadDetails, PickerMessage.LoadedDetails({ chains: [], startRoute: null }))
      s.expectMount(RevealActiveListRow({ id: '' }))
      s.keydown(Locator.attr('id', 'picker-search'), 'ArrowDown').emitted(PickerEvents.Moved({ key: 'model:scripted/alt' }))
      s.subscription('facts', PickerMessage.Received({ facts: facts({ active: 'model:scripted/alt' }) }))
      s.keydown(Locator.attr('id', 'picker-search'), 'Enter').emitted(PickerEvents.Ran({ key: 'model:scripted/alt', effort: null, account: null }))
      // Escape is the popover's to notice: it asks to close with that reason, which closes the picker.
      s.childEmit(Popover, 'model-picker-popover', PopoverEvents.RequestedClose({ reason: 'escape-key' })).emitted(PickerEvents.Closed())
    }),
  )

  it.effect('a query filters the rows and reports itself; nothing matching says so', () =>
    Effect.gen(function* () {
      pickerChannel.publish(facts())
      const s = yield* HtmlScene.make(PickerPanel, { scope: '' })
      s.resolve(HtmlCommand.Focus, { found: true })
      s.resolve(LoadDetails, PickerMessage.LoadedDetails({ chains: [], startRoute: null }))
      s.expectMount(RevealActiveListRow({ id: '' }))
      s.type(Locator.attr('id', 'picker-search'), 'zzz').emitted(PickerEvents.Typed({ value: 'zzz' }))
      s.expect(Locator.attr('id', 'picker-empty')).toHaveText('No models or accounts match.')
    }),
  )

  // Dogfood 2026-12-05 web #2: with no model to run, the empty list named a CLI command and a status bar control that is
  // not there. The plugin whose Settings section fixes it says so as data (`SettingsSection.fixes`), and the list offers it.
  it.effect('nothing can run: the section a plugin declares fixes it opens from the empty list', () =>
    Effect.gen(function* () {
      const remove = pageRegistry.registerSettingsSection({
        plugin: 'ai-accounts',
        id: 'ai-accounts.accounts',
        title: 'Accounts',
        group: 'harness',
        fixes: ['AgentModelMissing'],
      })
      yield* Effect.addFinalizer(() => Effect.sync(remove))
      pickerChannel.publish(facts({ agents: [agent('reviewer', null)], models: [] }))
      const s = yield* HtmlScene.make(PickerPanel, { scope: '' })
      s.resolve(HtmlCommand.Focus, { found: true })
      s.resolve(LoadDetails, PickerMessage.LoadedDetails({ chains: [], startRoute: null }))
      s.expectMount(RevealActiveListRow({ id: '' }))
      s.expect(Locator.attr('id', 'picker-empty')).toHaveText('No model can run yet.')
      s.click(Locator.attr('id', 'picker-fix'))
      s.expectExact(OpenSettingsFix.make({ section: 'plugin:ai-accounts.accounts' })).resolve(OpenSettingsFix, PickerMessage.Focused())
    }),
  )

  it.effect('nothing can run and no plugin fixes it: the empty list names the host command, with no button', () =>
    Effect.gen(function* () {
      pickerChannel.publish(facts({ agents: [agent('reviewer', null)], models: [] }))
      const s = yield* HtmlScene.make(PickerPanel, { scope: '' })
      s.resolve(HtmlCommand.Focus, { found: true })
      s.resolve(LoadDetails, PickerMessage.LoadedDetails({ chains: [], startRoute: null }))
      s.expectMount(RevealActiveListRow({ id: '' }))
      s.expect(Locator.attr('id', 'picker-empty')).toHaveText('No model can run yet: add an AI account with mao accounts add on the host.')
      s.expect(Locator.attr('id', 'picker-fix')).toBeAbsent()
      // The plugins' sections arrive after a picker opened at boot: the fix appears once one declares it.
      s.subscription('fix', PickerMessage.FixChanged({ fix: { section: 'plugin:ai-accounts.accounts', title: 'Accounts' } }))
      s.expect(Locator.attr('id', 'picker-fix')).toHaveText('Open Accounts')
    }),
  )

  it.effect('a CLI model lists its accounts as chips with what is left; a spent one asks first; effort on another row picks it', () =>
    Effect.gen(function* () {
      const reserve = { ...claudeWork, id: 'claude-reserve', name: 'Claude Reserve', left: 0, unavailable: 'Spent', reset: Date.UTC(2026, 11, 12, 14) }
      const both: AgentInfo = {
        ...claude,
        modelChoices: [{ id: 'claude-opus-5-5', source: 'discovered', accounts: ['claude-work', 'claude-reserve'], available: true }],
      }
      const picked = { selectedAgent: 'claude', selectedModel: 'claude/claude-opus-5-5', selectedAccount: 'claude-work' }
      pickerChannel.publish({ ...facts({ agents: [agent('default'), both], accounts: [claudeWork, reserve] }), ...picked })
      const s = yield* HtmlScene.make(PickerPanel, { scope: '' })
      s.resolve(HtmlCommand.Focus, { found: true })
      s.resolve(LoadDetails, PickerMessage.LoadedDetails({ chains: [], startRoute: null }))
      s.expectMount(RevealActiveListRow({ id: '' }))
      const row = Locator.attr('data-value', 'choice:claude:claude-opus-5-5')
      s.expect(row).toHaveAttribute('data-selected', 'true')
      s.expect(Locator.inside(row, Locator.attr('data-part', 'row-account'))).toHaveText('Claude Work')
      s.expect(Locator.inside(row, Locator.attr('data-part', 'row-left'))).toHaveText('73%')
      s.expect(Locator.attr('id', 'picker-details-head')).toHaveText('claude-opus-5-5claudeIn useUse for new threads')
      s.expect(Locator.attr('data-account', 'claude-work')).toHaveAttribute('aria-checked', 'true')
      s.expect(Locator.attr('data-account', 'claude-work')).toHaveText('Claude Work73% left')
      const keyOnly = { ...claudeWork, id: 'mistral-key', name: 'Mistral key', kind: 'api', provider: 'mistral', left: null }
      s.subscription(
        'facts',
        PickerMessage.Received({
          facts: {
            ...facts({ agents: [agent('default'), both], accounts: [claudeWork, reserve, keyOnly], models: [model('mistral/codestral', true)] }),
            ...picked,
          },
        }),
      )
      s.expect(Locator.inside(Locator.attr('data-value', 'model:mistral/codestral'), Locator.attr('data-part', 'row-left'))).toHaveText('quota unknown')
      s.subscription('facts', PickerMessage.Received({ facts: { ...facts({ agents: [agent('default'), both], accounts: [claudeWork, reserve] }), ...picked } }))
      // A spent account stays pickable, behind one more press.
      s.click(Locator.attr('data-account', 'claude-reserve'))
      s.expect(Locator.attr('data-account', 'claude-reserve')).toHaveText('Claude ReserveUse anyway? · resets Dec 12')
      s.click(Locator.attr('data-account', 'claude-reserve')).emitted(
        PickerEvents.Ran({ key: 'choice:claude:claude-opus-5-5', effort: null, account: 'claude-reserve' }),
      )
      // A CLI's model has no models.fallbacks chain to edit; a native model does.
      s.expect(Locator.attr('data-part', 'picker-fallbacks')).toBeAbsent()
      s.subscription(
        'facts',
        PickerMessage.Received({
          facts: { ...facts({ agents: [agent('default'), both], accounts: [claudeWork, reserve], active: 'model:scripted/alt' }), ...picked },
        }),
      )
      s.click(Locator.attr('id', 'picker-add-fallback'))
      s.expectMount(RevealActiveListRow({ id: '' }))
      s.expect(Locator.attr('id', 'picker-fallback-banner')).toHaveText('Pick a fallback for scripted/altCancel')
      s.click(Locator.attr('data-value', 'model:scripted/default'))
      s.expectExact(SaveChains.make({ chains: [['scripted/alt', 'scripted/default']] })).resolve(SaveChains, PickerMessage.SavedChains({ error: '' }))
      s.expectMount(RevealActiveListRow({ id: '' }))
      s.expect(Locator.attr('data-fallback', 'scripted/default')).toExist()
      s.click(Locator.attr('data-effort', 'high')).emitted(PickerEvents.Ran({ key: 'model:scripted/alt', effort: 'high', account: null }))
    }),
  )

  it.effect('Use for new threads makes the shown model, account and effort what threads with no pick start on, in one press', () =>
    Effect.gen(function* () {
      const opus: AgentInfo = {
        ...claude,
        modelChoices: [{ id: 'claude-opus-5-5', source: 'discovered', accounts: ['claude-work'], available: true }],
      }
      pickerChannel.publish(facts({ agents: [agent('default'), opus], accounts: [claudeWork], active: 'choice:claude:claude-opus-5-5' }))
      const s = yield* HtmlScene.make(PickerPanel, { scope: '' })
      s.resolve(HtmlCommand.Focus, { found: true })
      s.resolve(LoadDetails, PickerMessage.LoadedDetails({ chains: [], startRoute: null }))
      s.expectMount(RevealActiveListRow({ id: 'model-option-choice%3Aclaude%3Aclaude-opus-5-5' }))
      s.expect(Locator.attr('id', 'picker-start')).toHaveText('Use for new threads')
      s.click(Locator.attr('id', 'picker-start'))
      const route = { model: 'claude/claude-opus-5-5', account: 'claude-work', effort: null }
      s.expectExact(SaveStartRoute.make({ route }))
        .resolve(SaveStartRoute, PickerMessage.SavedStartRoute({ startRoute: route, error: '' }))
        .emitted(PickerEvents.InstallationRouteSaved())
      s.expect(Locator.attr('id', 'picker-start')).toHaveText('Used for new threads')
    }),
  )

  // Council r3 (Opus): searching a provider whose accounts are all signed out left the details pane empty, a dead end.
  // The pane names the provider and why nothing runs, and its one step opens the section that signs an account in.
  it.effect('a provider whose every account is signed out shows the sign-in step instead of an empty pane', () =>
    Effect.gen(function* () {
      const remove = pageRegistry.registerSettingsSection({
        plugin: 'ai-accounts',
        id: 'ai-accounts.accounts',
        title: 'Accounts',
        group: 'harness',
        fixes: ['AgentModelMissing'],
      })
      yield* Effect.addFinalizer(() => Effect.sync(remove))
      const openaiKey = { id: 'openai-key', name: 'OpenAI key', kind: 'api', provider: 'openai', left: null, unavailable: 'Signed out', reset: null }
      pickerChannel.publish(facts({ models: [model('openai/gpt-5', false), model('scripted/default', true)], accounts: [openaiKey], query: 'openai' }))
      const s = yield* HtmlScene.make(PickerPanel, { scope: '' })
      s.resolve(HtmlCommand.Focus, { found: true })
      s.resolve(LoadDetails, PickerMessage.LoadedDetails({ chains: [], startRoute: null }))
      s.expectMount(RevealActiveListRow({ id: '' }))
      s.expect(Locator.attr('data-value', 'model:openai/gpt-5')).toHaveAttribute('data-active', 'false')
      s.expect(Locator.attr('id', 'picker-signin')).toHaveText(/^openai\s*Signed out\s*Sign in…$/u)
      s.click(Locator.attr('id', 'picker-signin-button'))
      s.expectExact(OpenSettingsFix.make({ section: 'plugin:ai-accounts.accounts' })).resolve(OpenSettingsFix, PickerMessage.Focused())
    }),
  )

  it.effect('with no plugin that signs accounts in, the sign-in step names the host command', () =>
    Effect.gen(function* () {
      const openaiKey = { id: 'openai-key', name: 'OpenAI key', kind: 'api', provider: 'openai', left: null, unavailable: 'Signed out', reset: null }
      pickerChannel.publish(facts({ models: [model('openai/gpt-5', false), model('scripted/default', true)], accounts: [openaiKey], query: 'openai' }))
      const s = yield* HtmlScene.make(PickerPanel, { scope: '' })
      s.resolve(HtmlCommand.Focus, { found: true })
      s.resolve(LoadDetails, PickerMessage.LoadedDetails({ chains: [], startRoute: null }))
      s.expectMount(RevealActiveListRow({ id: '' }))
      s.expect(Locator.attr('id', 'picker-signin')).toHaveText(/Sign an account in with mao accounts add on the host\.$/u)
      s.expect(Locator.attr('id', 'picker-signin-button')).toBeAbsent()
    }),
  )

  it.effect('a search naming a spent account shows it on the rows, and Enter asks before running on it', () =>
    Effect.gen(function* () {
      const reserve = { ...claudeWork, id: 'claude-reserve', name: 'Claude Reserve', left: 0, unavailable: 'Spent', reset: Date.UTC(2026, 11, 12, 14) }
      const both: AgentInfo = {
        ...claude,
        modelChoices: [{ id: 'claude-opus-5-5', source: 'discovered', accounts: ['claude-work', 'claude-reserve'], available: true }],
      }
      pickerChannel.publish(facts({ agents: [agent('default'), both], accounts: [claudeWork, reserve], query: 'reserve' }))
      const s = yield* HtmlScene.make(PickerPanel, { scope: '' })
      s.resolve(HtmlCommand.Focus, { found: true })
      s.resolve(LoadDetails, PickerMessage.LoadedDetails({ chains: [], startRoute: null }))
      s.expectMount(RevealActiveListRow({ id: '' }))
      const row = Locator.attr('data-value', 'choice:claude:claude-opus-5-5')
      s.expect(Locator.inside(row, Locator.attr('data-part', 'row-account'))).toHaveText('Claude Reserve')
      s.expect(Locator.inside(row, Locator.attr('data-part', 'row-left'))).toHaveText('Spent')
      s.expect(Locator.attr('data-account', 'claude-reserve')).toHaveAttribute('aria-checked', 'true')
      // The first Enter asks, as the spent chip's first press does; the second runs on that account.
      s.keydown(Locator.attr('id', 'picker-search'), 'Enter')
      s.expectNone()
      s.expect(Locator.attr('data-account', 'claude-reserve')).toHaveText('Claude ReserveUse anyway? · resets Dec 12')
      s.keydown(Locator.attr('id', 'picker-search'), 'Enter').emitted(
        PickerEvents.Ran({ key: 'choice:claude:claude-opus-5-5', effort: null, account: 'claude-reserve' }),
      )
    }),
  )
})
