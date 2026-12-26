import { Command, Component, UiSchema, type View } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { type Brand, BrandMarks, providerIcon } from '@notrecode/web-plugin/provider-icon'
import { Effect, Option, Schema } from 'effect'
import { zenStyles } from './zen-styles.ts'
import { formatCost, formatResetCountdown, formatTokens, paceLabel, ZenAccountUsage } from './zen-state.ts'

const sevenDaysMs = 7 * 24 * 60 * 60 * 1000

const UsageTabSchema = Schema.Literals(['limits', 'tokens', 'cost'])
type UsageTab = typeof UsageTabSchema.Type

const AccountQuotaWindowRead = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  kind: Schema.String,
  usedPercent: Schema.Number,
  resetsAt: Schema.NullOr(Schema.Int),
  windowMinutes: Schema.NullOr(Schema.Int),
})

const AccountQuotaRead = Schema.Struct({
  state: Schema.String,
  exhausted: Schema.Boolean,
  plan: Schema.optionalKey(Schema.String),
  windows: Schema.Array(AccountQuotaWindowRead),
})

const AccountAuthRead = Schema.Struct({
  state: Schema.String,
  plan: Schema.optionalKey(Schema.String),
})

const AccountRead = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  displayName: Schema.String,
  enabled: Schema.Boolean,
})

const AccountViewRead = Schema.Struct({
  account: AccountRead,
  auth: Schema.NullOr(AccountAuthRead),
  quota: Schema.NullOr(AccountQuotaRead),
})

const AccountsAnswer = Schema.Array(AccountViewRead)
const decodeAccounts = Schema.decodeUnknownOption(AccountsAnswer)

const DashboardTotalsRead = Schema.Struct({
  requests: Schema.Int,
  inputTokens: Schema.Int,
  outputTokens: Schema.Int,
  cachedTokens: Schema.Int,
  costMicros: Schema.Int,
})

const DashboardRowRead = Schema.Struct({
  key: Schema.NullOr(Schema.String),
  requests: Schema.Int,
  inputTokens: Schema.Int,
  outputTokens: Schema.Int,
  costMicros: Schema.Int,
})

const DashboardAnswer = Schema.Struct({
  totals: DashboardTotalsRead,
  rows: Schema.Array(DashboardRowRead),
})
const decodeDashboard = Schema.decodeUnknownOption(DashboardAnswer)

const UsageRow = Schema.Struct({
  key: Schema.String,
  requests: Schema.Int,
  tokens: Schema.Int,
  costMicros: Schema.Int,
})
type UsageRow = typeof UsageRow.Type
type UsageTotals = typeof DashboardTotalsRead.Type
type UsageAccount = typeof ZenAccountUsage.Type
type UsageWindow = UsageAccount['windows'][number]

interface UsageSummary {
  readonly totals: UsageTotals | null
  readonly rows: ReadonlyArray<UsageRow>
}

const emptySummary = (): UsageSummary => ({ totals: null, rows: [] })

const accountsOf = (raw: Schema.Json): Array<UsageAccount> => {
  const decoded = decodeAccounts(raw)
  if (Option.isNone(decoded)) return []
  return decoded.value.map(view => ({
    id: view.account.id,
    kind: view.account.kind,
    displayName: view.account.displayName,
    enabled: view.account.enabled,
    authState: view.auth?.state ?? 'unknown',
    plan: view.quota?.plan ?? view.auth?.plan ?? null,
    state: view.quota?.state ?? 'unknown',
    exhausted: view.quota?.exhausted ?? false,
    windows: (view.quota?.windows ?? []).map(window => ({
      id: window.id,
      label: window.label,
      kind: window.kind,
      leftPercent: 100 - window.usedPercent,
      resetsAt: window.resetsAt,
      windowMinutes: window.windowMinutes,
    })),
  }))
}

const summaryOf = (raw: Schema.Json): UsageSummary => {
  const decoded = decodeDashboard(raw)
  if (Option.isNone(decoded)) return emptySummary()
  const answer = decoded.value
  return {
    totals: {
      requests: answer.totals.requests,
      inputTokens: answer.totals.inputTokens,
      outputTokens: answer.totals.outputTokens,
      cachedTokens: answer.totals.cachedTokens,
      costMicros: answer.totals.costMicros,
    },
    rows: answer.rows.map(row => ({
      key: row.key ?? 'unknown',
      requests: row.requests,
      tokens: row.inputTokens + row.outputTokens,
      costMicros: row.costMicros,
    })),
  }
}

const UsageTabModel = Schema.Struct({
  accounts: Schema.Array(ZenAccountUsage),
  totals: Schema.NullOr(DashboardTotalsRead),
  rows: Schema.Array(UsageRow),
  loading: Schema.Boolean,
  activeTab: UsageTabSchema,
})

const UsageTabMessage = UiSchema.TaggedEnum({
  Loaded: {
    accounts: Schema.Array(ZenAccountUsage),
    totals: Schema.NullOr(DashboardTotalsRead),
    rows: Schema.Array(UsageRow),
  },
  RefreshPressed: {},
  TabPicked: { tab: UsageTabSchema },
})

const usageTabs: ReadonlyArray<{ readonly tab: UsageTab; readonly label: string }> = [
  { tab: 'limits', label: 'Limits' },
  { tab: 'tokens', label: 'Tokens' },
  { tab: 'cost', label: 'Cost' },
]

class LoadUsage extends Command.Service<LoadUsage>()('zen-usage/Load', {
  args: {},
  success: UsageTabMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () => {
        const now = WallClock.currentTimeMillis()
        const accounts = client.invokeById('accounts.list', {}, { readOnly: true }).pipe(
          Effect.map(accountsOf),
          Effect.orElseSucceed((): Array<UsageAccount> => []),
        )
        const dashboard = client
          .invokeById('usage.dashboard', { from: now - sevenDaysMs, to: now, group: 'model' }, { readOnly: true })
          .pipe(Effect.map(summaryOf), Effect.orElseSucceed(emptySummary))
        return Effect.all([accounts, dashboard], { concurrency: 'unbounded' }).pipe(
          Effect.map(([accountRows, usage]) => UsageTabMessage.Loaded({ accounts: accountRows, totals: usage.totals, rows: usage.rows })),
          Effect.orElseSucceed(() => UsageTabMessage.Loaded({ accounts: [], totals: null, rows: [] })),
        )
      }
    }),
  )
}

const fillToneOf = (leftPercent: number): string => {
  if (leftPercent <= 0) return 'critical'
  if (leftPercent < 20) return 'low'
  return 'ok'
}

const paceToneOf = (pace: string): string => {
  if (pace === 'Exhausted') return 'exhausted'
  if (pace === 'Ahead of pace') return 'ahead'
  return 'under'
}

const UsageTabDef = Html.component({
  name: 'UsageTab',
  model: UsageTabModel,
  message: UsageTabMessage,
  events: IslandEvents,
})

const UsageTabNoDeps = UsageTabDef.make({
  init: $ =>
    $.set({
      accounts: [],
      totals: null,
      rows: [],
      loading: true,
      activeTab: 'limits',
    }).run(LoadUsage.make()),
  update: {
    Loaded: ($, { accounts, totals, rows }) => $.evolve({ accounts, totals, rows, loading: false }),
    RefreshPressed: $ => $.evolve({ loading: true }).run(LoadUsage.make()),
    TabPicked: ($, { tab }) => $.evolve({ activeTab: tab }),
  },
  view: (h, model) => {
    type UsageChild = View.Children<typeof UsageTabMessage.Type>[number]
    const now = WallClock.currentTimeMillis()
    const glyph = (mask: string) => h.span.attr('aria-hidden', 'true').class(mask)

    const quotaRow = (window: UsageWindow, brand: Brand | null) => {
      const clamped = Math.max(0, Math.min(100, window.leftPercent))
      const leftText = `${String(Math.round(clamped))}% left`
      const countdown = window.resetsAt === null ? '' : formatResetCountdown(window.resetsAt, now)
      const resetText = countdown === '' ? '' : `resets in ${countdown}`
      const pace = paceLabel(window, now)
      return h.div
        .key(window.id)
        .class(zenStyles.quotaRow)
        .children(
          h.div
            .class(zenStyles.quotaHead)
            .children(h.span.class(zenStyles.quotaLabel).children(window.label), h.span.class(zenStyles.quotaValue).children(leftText)),
          h.div
            .class(zenStyles.quotaTrack)
            .attr('aria-hidden', 'true')
            .children(
              h.div
                .class(zenStyles.quotaFill)
                .attr('data-brand', brand ?? '')
                .attr('data-tone', fillToneOf(clamped))
                .style({ width: `${String(clamped)}%` }),
            ),
          h.div
            .class(zenStyles.quotaFoot)
            .children(
              resetText !== '' && h.span.class(zenStyles.quotaReset).children(resetText),
              h.span.class(zenStyles.quotaPace).attr('data-pace', paceToneOf(pace)).children(pace),
            ),
        )
    }

    const primaryAccount = model.accounts.find(account => account.enabled && !account.exhausted) ?? model.accounts[0]

    const statusBadgeOf = (isPrimary: boolean, exhausted: boolean, almostFull: boolean) => {
      if (isPrimary) return { label: 'In use', tone: 'passing' }
      if (exhausted) return { label: 'Exhausted', tone: 'failing' }
      if (almostFull) return { label: 'Almost full', tone: 'pending' }
      return { label: '', tone: '' }
    }

    const accountCard = (account: UsageAccount) => {
      const isPrimary = primaryAccount !== undefined && primaryAccount.id === account.id
      const minLeft = account.windows.reduce((min, win) => Math.min(min, win.leftPercent), 100)
      const almostFull = !account.exhausted && account.windows.length > 0 && minLeft < 20
      const statusBadge = statusBadgeOf(isPrimary, account.exhausted, almostFull)
      const brand = BrandMarks.of({ kind: account.kind, provider: account.kind, model: account.displayName })
      return h.article
        .key(account.id)
        .attr('data-zen-account', account.id)
        .class(zenStyles.usageCard)
        .children(
          h.div
            .class(zenStyles.usageCardHead)
            .children(
              h.span
                .class(zenStyles.usageTitleRow)
                .children(
                  brand !== null && BrandMarks.mark(h, { brand, size: 'md' }),
                  h.span.class(zenStyles.usageName).children(account.displayName === '' ? account.id : account.displayName),
                ),
              h.div
                .class(zenStyles.inlineChipRow)
                .children(
                  statusBadge.label !== '' && h.span.class(zenStyles.badge).attr('data-checks', statusBadge.tone).children(statusBadge.label),
                  h.span.class(zenStyles.usagePlan).children(account.plan ?? account.kind),
                ),
            ),
          ...account.windows.map(window => quotaRow(window, brand)),
          account.windows.length === 0 &&
            h.p
              .class(zenStyles.detailHint)
              .children(account.exhausted ? 'Exhausted' : account.state === 'unreported' ? 'Quota not reported.' : 'No quota windows.'),
        )
    }

    const heroCard = (): ReadonlyArray<UsageChild> => {
      if (primaryAccount === undefined) return []
      const firstWindow = primaryAccount.windows[0]
      const usedPct = firstWindow === undefined ? null : Math.max(0, Math.min(100, Math.round(100 - firstWindow.leftPercent)))
      const countdown = firstWindow === undefined || firstWindow.resetsAt === null ? '' : formatResetCountdown(firstWindow.resetsAt, now)
      const name = primaryAccount.displayName === '' ? primaryAccount.id : primaryAccount.displayName
      const brand = BrandMarks.of({ kind: primaryAccount.kind, provider: primaryAccount.kind, model: name })
      return [
        h.section
          .key('quota-hero')
          .attr('data-zen-quota-hero', primaryAccount.id)
          .class(zenStyles.usageCard)
          .children(
            h.div
              .class(zenStyles.usageCardHead)
              .children(
                h.span
                  .class(zenStyles.usageTitleRow)
                  .children(brand !== null && BrandMarks.mark(h, { brand, size: 'md' }), h.span.class(zenStyles.usageName).children(`Next turn uses ${name}`)),
                usedPct !== null && h.span.class(zenStyles.summaryValue).children(`${String(usedPct)}%`),
              ),
            h.p
              .class(zenStyles.detailHint)
              .children(
                usedPct === null
                  ? 'Active account for the next turn.'
                  : `${String(usedPct)}% of this session is used.${countdown === '' ? '' : ` Resets in ${countdown}.`}`,
              ),
          ),
      ]
    }

    const limitsView = (): ReadonlyArray<UsageChild> => {
      if (model.loading && model.accounts.length === 0) {
        return [h.p.class(zenStyles.loadingLine).children('Loading usage…')]
      }
      if (model.accounts.length === 0) {
        return [
          h.p.class(zenStyles.emptyNote).children('No accounts connected.'),
          h.p.class(zenStyles.detailHint).children('Connect a provider in Full workspace Settings or run notre accounts adopt.'),
        ]
      }
      return [...heroCard(), ...model.accounts.map(accountCard)]
    }

    const totalsCard = (totals: UsageTotals): UsageChild => {
      const isTokens = model.activeTab === 'tokens'
      const totalTokens = totals.inputTokens + totals.outputTokens
      const stats: ReadonlyArray<{ readonly label: string; readonly value: string }> = [
        { label: 'Requests', value: String(totals.requests) },
        { label: 'Input tokens', value: formatTokens(totals.inputTokens) },
        { label: 'Output tokens', value: formatTokens(totals.outputTokens) },
        { label: 'Cached tokens', value: formatTokens(totals.cachedTokens) },
      ]
      return h.section
        .key('totals')
        .class(zenStyles.usageCard)
        .children(
          h.div
            .class(zenStyles.usageCardHead)
            .children(h.span.class(zenStyles.usageName).children('Totals'), h.span.class(zenStyles.usagePlan).children('Last 7 days')),
          h.div.children(
            h.div.class(zenStyles.summaryValue).children(isTokens ? formatTokens(totalTokens) : formatCost(totals.costMicros)),
            h.span.class(zenStyles.summaryLabel).children(isTokens ? 'Tokens' : 'Cost'),
          ),
          h.ul
            .class(zenStyles.statsList)
            .children(
              ...stats.map(entry =>
                h.li
                  .key(entry.label)
                  .class(zenStyles.statsRow)
                  .children(h.span.class(zenStyles.statsLabel).children(entry.label), h.span.class(zenStyles.statsValue).children(entry.value)),
              ),
            ),
        )
    }

    const breakdownCard = (rows: ReadonlyArray<UsageRow>): UsageChild => {
      const isTokens = model.activeTab === 'tokens'
      const metricOf = (row: UsageRow): number => (isTokens ? row.tokens : row.costMicros)
      const longest = rows.reduce((max, row) => Math.max(max, metricOf(row)), 0)
      const format = (row: UsageRow): string => (isTokens ? formatTokens(row.tokens) : formatCost(row.costMicros))
      return h.section
        .key('breakdown')
        .class(zenStyles.usageCard)
        .children(
          h.div
            .class(zenStyles.usageCardHead)
            .children(
              h.span.class(zenStyles.usageName).children('By model'),
              h.span.class(zenStyles.usagePlan).children(rows.length === 1 ? '1 model' : `${String(rows.length)} models`),
            ),
          rows.length === 0
            ? h.p.class(zenStyles.detailHint).children('No model usage in the last 7 days.')
            : h.div.class(zenStyles.breakdownList).children(
                ...rows.map((row, index) => {
                  const metric = metricOf(row)
                  const percent = longest <= 0 ? 0 : Math.max(2, Math.round((metric / longest) * 100))
                  const provider = row.key.split('/')[0] ?? ''
                  const brand = BrandMarks.of({ model: row.key, provider })
                  return h.div
                    .key(`${row.key}-${String(index)}`)
                    .class(zenStyles.breakdownRow)
                    .children(
                      h.div
                        .class(zenStyles.breakdownHead)
                        .children(
                          h.span
                            .class(zenStyles.breakdownLabel)
                            .children(providerIcon(h, { agent: '', provider, model: row.key }), h.span.class(zenStyles.breakdownName).children(row.key)),
                          h.span.class(zenStyles.breakdownValue).children(format(row)),
                        ),
                      h.div
                        .class(zenStyles.breakdownTrack)
                        .attr('aria-hidden', 'true')
                        .children(
                          h.div
                            .class(zenStyles.breakdownFill)
                            .attr('data-brand', brand ?? '')
                            .style({ width: `${String(percent)}%` }),
                        ),
                    )
                }),
              ),
        )
    }

    const breakdownView = (): ReadonlyArray<UsageChild> => {
      if (model.totals === null) return [h.p.class(zenStyles.emptyNote).children('No usage data yet.')]
      return [totalsCard(model.totals), breakdownCard(model.rows)]
    }

    const bodyChildren: ReadonlyArray<UsageChild> = model.activeTab === 'limits' ? limitsView() : breakdownView()

    const header = h.header.class(zenStyles.tabHeader).children(
      h.h1.class(zenStyles.tabHeading).children('Usage'),
      h.button
        .attr('type', 'button')
        .attr('id', 'zen-refresh-usage')
        .attr('aria-label', 'Refresh usage')
        .class(zenStyles.iconButton)
        .on('click', () => UsageTabMessage.RefreshPressed())
        .children(glyph(iconMasks.refresh)),
    )

    const controlStrip = h.div.class(zenStyles.controlStrip).children(
      h.div
        .class(zenStyles.segmented)
        .attr('role', 'group')
        .attr('aria-label', 'Usage view')
        .children(
          ...usageTabs.map(entry =>
            h.button
              .key(entry.tab)
              .attr('type', 'button')
              .attr('data-zen-usage-tab', entry.tab)
              .attr('aria-pressed', model.activeTab === entry.tab ? 'true' : 'false')
              .class(zenStyles.segment)
              .on('click', () => UsageTabMessage.TabPicked({ tab: entry.tab }))
              .children(entry.label),
          ),
        ),
    )

    return h.div.class(zenStyles.tabsScreen).children(
      header,
      controlStrip,
      h.div
        .class(zenStyles.tabBody)
        .attr('data-zen-usage-view', model.activeTab)
        .children(...bodyChildren),
    )
  },
})

const component = UsageTabNoDeps.pipe(Component.provide([LoadUsage.layer], { local: true }))

export default { component, events: IslandEvents } satisfies IslandModule
