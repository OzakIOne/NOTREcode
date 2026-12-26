import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes } from '@notrecode/web-plugin/design'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { BrandMarks, providerIcon } from '@notrecode/web-plugin/provider-icon'
import { Effect, Option, Schema } from 'effect'
import { zenStyles } from './zen-styles.ts'

const ModelRead = Schema.Struct({
  id: Schema.String,
  provider: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  label: Schema.optionalKey(Schema.String),
  available: Schema.optionalKey(Schema.Boolean),
})
type ModelRead = typeof ModelRead.Type

const ModelsArray = Schema.Array(ModelRead)
const ModelsWrapped = Schema.Struct({ models: Schema.Array(ModelRead) })
const decodeModelsArray = Schema.decodeUnknownOption(ModelsArray)
const decodeModelsWrapped = Schema.decodeUnknownOption(ModelsWrapped)

const AgentChoiceRead = Schema.Struct({
  id: Schema.String,
  accounts: Schema.optionalKey(Schema.Array(Schema.String)),
  available: Schema.optionalKey(Schema.Boolean),
  resolves: Schema.optionalKey(Schema.String),
})

const AgentRead = Schema.Struct({
  id: Schema.String,
  name: Schema.optionalKey(Schema.String),
  external: Schema.optionalKey(Schema.Boolean),
  available: Schema.optionalKey(Schema.Boolean),
  modelChoices: Schema.optionalKey(Schema.Array(AgentChoiceRead)),
  modelCatalog: Schema.optionalKey(Schema.Struct({ state: Schema.String })),
})
type AgentRead = typeof AgentRead.Type

const AgentsArray = Schema.Array(AgentRead)
const decodeAgentsArray = Schema.decodeUnknownOption(AgentsArray)

const ModelEntry = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  provider: Schema.String,
  agentId: Schema.String,
  group: Schema.String,
  resolves: Schema.String,
  accountIds: Schema.Array(Schema.String),
  listModels: Schema.Boolean,
})
type ModelEntry = typeof ModelEntry.Type

const QuotaWindowRead = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  label: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(Schema.String),
  leftPercent: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  usedPercent: Schema.optionalKey(Schema.Number),
  resetsAt: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  windowMinutes: Schema.optionalKey(Schema.NullOr(Schema.Number)),
})
type QuotaWindowRead = typeof QuotaWindowRead.Type

const QuotaRead = Schema.Struct({
  state: Schema.optionalKey(Schema.String),
  exhausted: Schema.optionalKey(Schema.Boolean),
  plan: Schema.optionalKey(Schema.NullOr(Schema.String)),
  remainingPercent: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  leftPercent: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  windows: Schema.optionalKey(Schema.Array(QuotaWindowRead)),
})
type QuotaRead = typeof QuotaRead.Type

const AuthRead = Schema.Struct({
  state: Schema.optionalKey(Schema.String),
  plan: Schema.optionalKey(Schema.NullOr(Schema.String)),
})
type AuthRead = typeof AuthRead.Type

const AccountCoreRead = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  displayName: Schema.String,
  enabled: Schema.optionalKey(Schema.Boolean),
})

const AccountViewRead = Schema.Struct({
  account: AccountCoreRead,
  auth: Schema.optionalKey(Schema.NullOr(AuthRead)),
  quota: Schema.optionalKey(Schema.NullOr(QuotaRead)),
})
type AccountViewRead = typeof AccountViewRead.Type

const AccountFlatRead = Schema.Struct({
  id: Schema.String,
  kind: Schema.optionalKey(Schema.String),
  displayName: Schema.optionalKey(Schema.String),
  enabled: Schema.optionalKey(Schema.Boolean),
  authState: Schema.optionalKey(Schema.String),
  plan: Schema.optionalKey(Schema.NullOr(Schema.String)),
  state: Schema.optionalKey(Schema.String),
  exhausted: Schema.optionalKey(Schema.Boolean),
  leftPercent: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  remainingPercent: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  windows: Schema.optionalKey(Schema.Array(QuotaWindowRead)),
})
type AccountFlatRead = typeof AccountFlatRead.Type

const AccountsViews = Schema.Array(AccountViewRead)
const AccountsFlats = Schema.Array(AccountFlatRead)
const decodeAccountsViews = Schema.decodeUnknownOption(AccountsViews)
const decodeAccountsFlats = Schema.decodeUnknownOption(AccountsFlats)

const AccountEntry = Schema.Struct({
  id: Schema.String,
  displayName: Schema.String,
  kind: Schema.String,
  plan: Schema.NullOr(Schema.String),
  leftPercent: Schema.NullOr(Schema.Number),
  exhausted: Schema.Boolean,
})
type AccountEntry = typeof AccountEntry.Type

const clampPercent = (value: number): number => Math.max(0, Math.min(100, value))

const leftPercentOfWindows = (windows: ReadonlyArray<QuotaWindowRead>): number | null => {
  const values: Array<number> = []
  for (const window of windows) {
    if (window.leftPercent !== undefined && window.leftPercent !== null) values.push(clampPercent(window.leftPercent))
    else if (window.usedPercent !== undefined) values.push(clampPercent(100 - window.usedPercent))
  }
  return values.length === 0 ? null : Math.min(...values)
}

const leftPercentOfQuota = (quota: QuotaRead): number | null => {
  if (quota.remainingPercent !== undefined && quota.remainingPercent !== null) return clampPercent(quota.remainingPercent)
  if (quota.leftPercent !== undefined && quota.leftPercent !== null) return clampPercent(quota.leftPercent)
  if (quota.windows !== undefined) return leftPercentOfWindows(quota.windows)
  return null
}

const toViewAccount = (view: AccountViewRead): AccountEntry => {
  const quota = view.quota ?? null
  const auth = view.auth ?? null
  const leftPercent = quota === null ? null : leftPercentOfQuota(quota)
  const exhausted = (quota?.exhausted ?? false) || (leftPercent !== null && leftPercent <= 0)
  return {
    id: view.account.id,
    displayName: view.account.displayName === '' ? view.account.id : view.account.displayName,
    kind: view.account.kind,
    plan: quota?.plan ?? auth?.plan ?? null,
    leftPercent,
    exhausted,
  }
}

const flatLeftPercent = (flat: AccountFlatRead): number | null => {
  if (flat.leftPercent !== undefined && flat.leftPercent !== null) return clampPercent(flat.leftPercent)
  if (flat.remainingPercent !== undefined && flat.remainingPercent !== null) return clampPercent(flat.remainingPercent)
  if (flat.windows !== undefined) return leftPercentOfWindows(flat.windows)
  return null
}

const toFlatAccount = (flat: AccountFlatRead): AccountEntry => {
  const leftPercent = flatLeftPercent(flat)
  const exhausted = (flat.exhausted ?? false) || (leftPercent !== null && leftPercent <= 0)
  const displayName = flat.displayName ?? ''
  return {
    id: flat.id,
    displayName: displayName === '' ? flat.id : displayName,
    kind: flat.kind ?? '',
    plan: flat.plan ?? null,
    leftPercent,
    exhausted,
  }
}

const agentModelsOf = (raw: Schema.Json): ReadonlyArray<ModelEntry> => {
  const agents = Option.getOrElse(decodeAgentsArray(raw), (): ReadonlyArray<AgentRead> => [])
  const external = agents.filter(agent => agent.external === true && agent.available !== false)
  const rows: Array<ModelEntry> = []
  for (const agent of external) {
    const group = agent.name !== undefined && agent.name !== '' ? agent.name : agent.id
    const choices = agent.modelChoices ?? []
    if (choices.length === 0 && agent.modelCatalog?.state === 'unread') {
      rows.push({
        id: `list:${agent.id}`,
        name: 'List models…',
        provider: agent.id,
        agentId: agent.id,
        group,
        resolves: '',
        accountIds: [],
        listModels: true,
      })
      continue
    }
    const offered = new Set(choices.map(choice => choice.id))
    const standsFor = (choice: (typeof choices)[number]) => (choice.resolves !== undefined && offered.has(choice.resolves) ? choice.resolves : '')
    const covered = new Set(choices.map(standsFor).filter(id => id !== ''))
    for (const choice of choices) {
      if (covered.has(choice.id)) continue
      const runnableId = choice.id.includes('/') ? choice.id : `${agent.id}/${choice.id}`
      const bare = choice.id.startsWith(`${agent.id}/`) ? choice.id.slice(agent.id.length + 1) : choice.id
      rows.push({
        id: runnableId,
        name: bare,
        provider: agent.id,
        agentId: agent.id,
        group,
        resolves: standsFor(choice),
        accountIds: [...(choice.accounts ?? [])],
        listModels: false,
      })
    }
  }
  return rows
}

const nativeModelsOf = (raw: Schema.Json): ReadonlyArray<ModelEntry> => {
  const wrapped = decodeModelsWrapped(raw)
  const list: ReadonlyArray<ModelRead> = Option.isSome(wrapped)
    ? wrapped.value.models
    : Option.getOrElse(decodeModelsArray(raw), (): ReadonlyArray<ModelRead> => [])
  return list
    .filter(model => model.id !== '' && model.available !== false)
    .map(model => {
      const provider = model.provider ?? ''
      const rawName = model.label ?? model.name ?? model.id
      const displayName = provider !== '' && rawName.startsWith(`${provider}/`) ? rawName.slice(provider.length + 1) : rawName
      return {
        id: model.id,
        name: displayName,
        provider,
        agentId: '',
        group: provider === '' ? 'Other' : provider,
        resolves: '',
        accountIds: [],
        listModels: false,
      }
    })
}

const mergeModels = (cliModels: ReadonlyArray<ModelEntry>, apiModels: ReadonlyArray<ModelEntry>): Array<ModelEntry> => {
  const seen = new Set<string>()
  const merged: Array<ModelEntry> = []
  for (const entry of [...cliModels, ...apiModels]) {
    if (seen.has(entry.id)) continue
    seen.add(entry.id)
    merged.push(entry)
  }
  return merged
}

const accountsOf = (raw: Schema.Json): ReadonlyArray<AccountEntry> => {
  const views = decodeAccountsViews(raw)
  if (Option.isSome(views)) return views.value.map(toViewAccount)
  const flats = decodeAccountsFlats(raw)
  if (Option.isSome(flats)) return flats.value.map(toFlatAccount)
  return []
}

const Effort = Schema.Literals(['auto', 'low', 'medium', 'high'])
type Effort = typeof Effort.Type

const efforts: ReadonlyArray<{ readonly value: Effort; readonly label: string }> = [
  { value: 'auto', label: 'Auto' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
]

const effortLabel = (effort: Effort): string => {
  const found = efforts.find(entry => entry.value === effort)
  return found === undefined ? 'Auto' : found.label
}

const StartModelModel = Schema.Struct({
  models: Schema.Array(ModelEntry),
  accounts: Schema.Array(AccountEntry),
  selectedModel: Schema.String,
  selectedAccount: Schema.String,
  selectedEffort: Effort,
  query: Schema.String,
  pickerOpen: Schema.Boolean,
  loadingCatalog: Schema.Boolean,
})
type StartModelModel = typeof StartModelModel.Type

export const StartModelMessage = UiSchema.TaggedEnum({
  Loaded: { models: Schema.Array(ModelEntry), accounts: Schema.Array(AccountEntry) },
  ToggledPicker: { open: Schema.Boolean },
  QueryTyped: { query: Schema.String },
  ModelPicked: { model: Schema.String },
  ReadCliModels: {},
  EffortPicked: { effort: Effort },
  AccountPicked: { account: Schema.String },
})

export class LoadModelCatalog extends Command.Service<LoadModelCatalog>()('zen-start-model/Load', {
  args: { readModels: Schema.Boolean },
  success: StartModelMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ readModels }: { readonly readModels: boolean }) => {
        const agentsInput = readModels ? { includeModels: true, readModels: true } : { includeModels: true }
        const cliModels = client.invokeById('agents.list', agentsInput, { readOnly: true }).pipe(
          Effect.map(agentModelsOf),
          Effect.orElseSucceed((): ReadonlyArray<ModelEntry> => []),
        )
        const apiModels = client.invokeById('models.list', {}, { readOnly: true }).pipe(
          Effect.map(nativeModelsOf),
          Effect.orElseSucceed((): ReadonlyArray<ModelEntry> => []),
        )
        const accounts = client.invokeById('accounts.list', {}, { readOnly: true }).pipe(
          Effect.map(accountsOf),
          Effect.orElseSucceed((): ReadonlyArray<AccountEntry> => []),
        )
        return Effect.all([cliModels, apiModels, accounts], { concurrency: 'unbounded' }).pipe(
          Effect.map(([loadedCli, loadedApi, loadedAccounts]) =>
            StartModelMessage.Loaded({ models: mergeModels(loadedCli, loadedApi), accounts: [...loadedAccounts] }),
          ),
        )
      }
    }),
  )
}

const shortModelName = (model: ModelEntry): string => {
  const display = model.name.trim() === '' ? model.id : model.name
  const slash = display.lastIndexOf('/')
  return slash === -1 ? display : display.slice(slash + 1)
}

const selectedModelEntry = (model: StartModelModel): ModelEntry | undefined =>
  model.selectedModel === '' ? undefined : model.models.find(entry => entry.id === model.selectedModel)

const selectedModelLabel = (model: StartModelModel): string => {
  if (model.selectedModel === '') return 'Default model'
  const found = selectedModelEntry(model)
  return found === undefined ? model.selectedModel : shortModelName(found)
}

const activeAccountOf = (model: StartModelModel): AccountEntry | undefined => {
  if (model.selectedAccount !== '') {
    const picked = model.accounts.find(entry => entry.id === model.selectedAccount)
    if (picked !== undefined) return picked
  }
  const usable = model.accounts.find(entry => !entry.exhausted && (entry.leftPercent === null || entry.leftPercent > 0))
  return usable ?? model.accounts[0]
}

const quotaTextOf = (account: AccountEntry | undefined): string => {
  if (account === undefined) return ''
  if (account.leftPercent !== null) return `${String(Math.round(clampPercent(account.leftPercent)))}% left`
  if (account.exhausted) return 'Exhausted'
  return ''
}

const quotaToneOf = (account: AccountEntry | undefined): '' | 'low' | 'critical' => {
  if (account === undefined) return ''
  if (account.exhausted || (account.leftPercent !== null && account.leftPercent <= 0)) return 'critical'
  if (account.leftPercent !== null && account.leftPercent <= 25) return 'low'
  return ''
}

const normalizeSearch = (value: string): string => value.toLowerCase().replace(/[-_/]+/gu, ' ')

const matchesQuery = (entry: ModelEntry, accountsById: ReadonlyMap<string, AccountEntry>, terms: ReadonlyArray<string>): boolean => {
  if (terms.length === 0) return true
  const linkedAccounts = entry.accountIds.map(id => {
    const acc = accountsById.get(id)
    return acc === undefined ? id : `${acc.displayName} ${acc.id} ${acc.kind}`
  })
  const haystack = normalizeSearch(`${entry.id} ${entry.name} ${entry.resolves} ${entry.provider} ${entry.agentId} ${entry.group} ${linkedAccounts.join(' ')}`)
  return terms.every(term => haystack.includes(term))
}

const StartModelDef = Html.component({
  name: 'StartModel',
  model: StartModelModel,
  message: StartModelMessage,
  events: IslandEvents,
})

export const StartModelNoDeps = StartModelDef.make({
  init: $ =>
    $.set({
      models: [],
      accounts: [],
      selectedModel: '',
      selectedAccount: '',
      selectedEffort: 'auto',
      query: '',
      pickerOpen: false,
      loadingCatalog: false,
    }).run(LoadModelCatalog.make({ readModels: false })),
  update: {
    Loaded: ($, { models, accounts }) => $.evolve({ models, accounts, loadingCatalog: false }),
    ToggledPicker: ($, { open }) => $.evolve({ pickerOpen: open, ...(open ? {} : { query: '' }) }),
    QueryTyped: ($, { query }) => $.evolve({ query }),
    ModelPicked: ($, { model }) =>
      $.evolve({ selectedModel: model }).emit(
        IslandEvents.Answered({ value: { _zen: 'model', model, account: $.model.selectedAccount, effort: $.model.selectedEffort } }),
      ),
    ReadCliModels: $ => $.evolve({ loadingCatalog: true }).run(LoadModelCatalog.make({ readModels: true })),
    EffortPicked: ($, { effort }) =>
      $.evolve({ selectedEffort: effort }).emit(
        IslandEvents.Answered({ value: { _zen: 'model', model: $.model.selectedModel, account: $.model.selectedAccount, effort } }),
      ),
    AccountPicked: ($, { account }) =>
      $.evolve({ selectedAccount: account }).emit(
        IslandEvents.Answered({ value: { _zen: 'model', model: $.model.selectedModel, account, effort: $.model.selectedEffort } }),
      ),
  },
  view: (h, model: StartModelModel) => {
    const activeAccount = activeAccountOf(model)
    const quotaText = quotaTextOf(activeAccount)
    const activeTone = quotaToneOf(activeAccount)
    const accountsById = new Map(model.accounts.map(account => [account.id, account]))
    const queryTerms = normalizeSearch(model.query.trim()).split(/\s+/u).filter(Boolean)
    const visibleModels = model.models.filter(entry => matchesQuery(entry, accountsById, queryTerms))

    const exhausted = activeAccount !== undefined && (activeAccount.exhausted || (activeAccount.leftPercent !== null && activeAccount.leftPercent <= 0))
    const alternateAccount = exhausted
      ? model.accounts.find(entry => entry.id !== activeAccount.id && !entry.exhausted && (entry.leftPercent === null || entry.leftPercent > 0))
      : undefined

    const modelRow = (entry: ModelEntry) => {
      if (entry.listModels) {
        return h.button
          .key(entry.id)
          .attr('type', 'button')
          .attr('data-zen-list-models', entry.agentId)
          .disabled(model.loadingCatalog)
          .class(zenStyles.modelRow)
          .on('click', StartModelMessage.ReadCliModels())
          .children(
            providerIcon(h, { agent: entry.agentId, provider: entry.provider, model: '' }),
            h.span.class(zenStyles.modelRowName).children(model.loadingCatalog ? 'Loading models…' : entry.name),
          )
      }
      const selected = model.selectedModel === entry.id
      return h.button
        .key(entry.id)
        .attr('type', 'button')
        .attr('data-zen-model-chip', entry.id)
        .attr('aria-pressed', selected ? 'true' : 'false')
        .class(zenStyles.modelRow)
        .on('click', StartModelMessage.ModelPicked({ model: entry.id }))
        .children(
          providerIcon(h, { agent: entry.agentId, provider: entry.provider, model: entry.id }),
          h.span.class(zenStyles.modelRowName).children(entry.name),
          entry.resolves !== '' && h.span.class(zenStyles.modelRowMeta).children(entry.resolves),
          selected && h.span.attr('aria-hidden', 'true').class(classes(iconMasks.check, zenStyles.modelRowCheck)),
        )
    }

    const accountChip = (entry: AccountEntry) => {
      const leftText = quotaTextOf(entry)
      const tone = quotaToneOf(entry)
      const brand = BrandMarks.of({ kind: entry.kind, provider: entry.kind })
      const pressed = activeAccount !== undefined && activeAccount.id === entry.id
      return h.button
        .key(entry.id)
        .attr('type', 'button')
        .attr('data-zen-account-chip', entry.id)
        .attr('aria-pressed', pressed ? 'true' : 'false')
        .class(zenStyles.chip)
        .on('click', StartModelMessage.AccountPicked({ account: entry.id }))
        .children(
          brand !== null && BrandMarks.mark(h, { brand, size: 'sm' }),
          entry.displayName,
          leftText !== '' &&
            h.span
              .class(zenStyles.quotaTone)
              .attr('data-tone', pressed ? '' : tone)
              .children(leftText),
        )
    }

    const effortButton = (entry: { readonly value: Effort; readonly label: string }) =>
      h.button
        .key(entry.value)
        .attr('type', 'button')
        .attr('data-zen-effort', entry.value)
        .attr('aria-pressed', model.selectedEffort === entry.value ? 'true' : 'false')
        .class(zenStyles.segment)
        .on('click', StartModelMessage.EffortPicked({ effort: entry.value }))
        .children(entry.label)

    const exhaustedBanner = exhausted
      ? h.div
          .attr('role', 'status')
          .attr('data-zen-model-exhausted', activeAccount.id)
          .class(zenStyles.detailSection)
          .children(
            h.span.class(zenStyles.detailLabel).children(`${activeAccount.displayName} has no quota left`),
            h.p
              .class(zenStyles.detailHint)
              .children(
                alternateAccount === undefined
                  ? 'Your text is kept. Pick another model or account.'
                  : `Your text is kept. ${alternateAccount.displayName} has quota left.`,
              ),
            h.div.class(zenStyles.inlineChipRow).children(
              alternateAccount !== undefined &&
                h.button
                  .attr('type', 'button')
                  .attr('data-zen-switch-account', alternateAccount.id)
                  .class(zenStyles.actionPrimary)
                  .on('click', StartModelMessage.AccountPicked({ account: alternateAccount.id }))
                  .children(`Switch to ${alternateAccount.displayName}`),
              h.button
                .attr('type', 'button')
                .attr('data-zen-pick-model', '')
                .class(zenStyles.actionSecondary)
                .on('click', StartModelMessage.ToggledPicker({ open: true }))
                .children('Pick a model'),
            ),
          )
      : null

    const groups = [...new Set(visibleModels.map(entry => entry.group))]
    const groupedModels = groups.map(group => {
      const entries = visibleModels.filter(entry => entry.group === group)
      const first = entries[0]
      const groupBrand = first === undefined ? null : BrandMarks.of({ provider: first.provider, agent: first.agentId, model: group })
      return h.div
        .key(`provider-${group}`)
        .class(zenStyles.modelGroup)
        .children(
          h.div
            .class(zenStyles.modelGroupHead)
            .children(groupBrand !== null && BrandMarks.mark(h, { brand: groupBrand, size: 'sm' }), h.span.class(zenStyles.sectionTitle).children(group)),
          h.div
            .class(zenStyles.modelGroup)
            .attr('role', 'group')
            .attr('aria-label', `${group} models`)
            .children(...entries.map(modelRow)),
        )
    })

    const pickerSheet = model.pickerOpen
      ? [
          h.button
            .key('zen-model-backdrop')
            .attr('type', 'button')
            .attr('aria-label', 'Close model picker')
            .class(zenStyles.sheetBackdrop)
            .on('click', StartModelMessage.ToggledPicker({ open: false })),
          h.div
            .key('zen-model-panel')
            .attr('id', 'zen-model-sheet')
            .attr('data-zen-model-panel', '')
            .attr('role', 'dialog')
            .attr('aria-label', 'Model and reasoning')
            .class(zenStyles.modelSheet)
            .children(
              h.div.class(zenStyles.sheetHead).children(
                h.h2.class(zenStyles.sheetTitle).children('Model & reasoning'),
                h.button
                  .attr('type', 'button')
                  .attr('id', 'zen-model-close')
                  .attr('aria-label', 'Close model picker')
                  .class(zenStyles.iconButton)
                  .on('click', StartModelMessage.ToggledPicker({ open: false }))
                  .children(h.span.attr('aria-hidden', 'true').class(iconMasks.close)),
              ),
              h.div.class(zenStyles.searchWrap).children(
                h.span.attr('aria-hidden', 'true').class(`${iconMasks.search} ${zenStyles.searchIcon}`),
                h.input
                  .attr('id', 'zen-model-search')
                  .attr('type', 'search')
                  .attr('aria-label', 'Search models or accounts')
                  .attr('placeholder', 'Search models or accounts…')
                  .class(zenStyles.searchInput)
                  .value(model.query)
                  .on('input', ({ value }) => StartModelMessage.QueryTyped({ query: value })),
              ),
              h.div.class(zenStyles.modelSheetScroll).children(
                ...(visibleModels.length === 0
                  ? [h.p.class(zenStyles.inlineHint).children(model.models.length === 0 ? 'No models available.' : 'No models match this search.')]
                  : groupedModels),
                model.accounts.length > 0 &&
                  h.div.class(zenStyles.section).children(
                    h.span.class(zenStyles.sectionTitle).children('Account'),
                    h.div
                      .class(zenStyles.inlineChipRow)
                      .attr('role', 'group')
                      .attr('aria-label', 'Account')
                      .children(
                        h.button
                          .key('any-account')
                          .attr('type', 'button')
                          .attr('data-zen-account-chip', 'any')
                          .attr('aria-pressed', model.selectedAccount === '' ? 'true' : 'false')
                          .class(zenStyles.chip)
                          .on('click', StartModelMessage.AccountPicked({ account: '' }))
                          .children('Any account'),
                        ...model.accounts.map(accountChip),
                      ),
                  ),
                h.div.class(zenStyles.section).children(
                  h.span.class(zenStyles.sectionTitle).children('Reasoning effort'),
                  h.div
                    .class(zenStyles.segmented)
                    .attr('role', 'group')
                    .attr('aria-label', 'Reasoning effort')
                    .children(...efforts.map(effortButton)),
                ),
              ),
            ),
        ]
      : []

    const pickedEntry = selectedModelEntry(model)
    const triggerGlyph =
      pickedEntry !== undefined
        ? providerIcon(h, { agent: pickedEntry.agentId, provider: pickedEntry.provider, model: pickedEntry.id })
        : h.span.attr('aria-hidden', 'true').class(iconMasks.model)

    return h.div.class(zenStyles.hostRow).children(
      exhaustedBanner,
      h.button
        .attr('type', 'button')
        .attr('id', 'zen-model-btn')
        .attr('aria-label', `Model: ${selectedModelLabel(model)}`)
        .attr('aria-pressed', model.pickerOpen ? 'true' : 'false')
        .class(zenStyles.ghostControl)
        .on('click', StartModelMessage.ToggledPicker({ open: !model.pickerOpen }))
        .children(
          triggerGlyph,
          selectedModelLabel(model),
          quotaText !== '' && h.span.class(zenStyles.quotaTone).attr('data-tone', activeTone).children(quotaText),
          model.selectedEffort !== 'auto' && h.span.class(zenStyles.badge).children(effortLabel(model.selectedEffort)),
        ),
      ...pickerSheet,
    )
  },
})

const component = StartModelNoDeps.pipe(Component.provide([LoadModelCatalog.layer], { local: true }))

export default { component, events: IslandEvents } satisfies IslandModule
