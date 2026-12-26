import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes } from '@notrecode/web-plugin/design'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { Effect, Option, Schema } from 'effect'
import { zenStyles } from './zen-styles.ts'
import { filterPrs, formatRelativeTime, ZenPrItem } from './zen-state.ts'

const PrChecks = Schema.Literals(['none', 'pending', 'passing', 'failing'])

const StewardPrRead = Schema.Struct({
  state: Schema.String,
  title: Schema.String,
  url: Schema.NullOr(Schema.String),
  review: Schema.NullOr(Schema.String),
  head: Schema.NullOr(Schema.String),
  checks: PrChecks,
  failingChecks: Schema.Array(Schema.String),
})

const StewardRead = Schema.Struct({
  id: Schema.String,
  config: Schema.Struct({
    repo: Schema.String,
    number: Schema.Int,
    threadId: Schema.String,
  }),
  phase: Schema.String,
  pr: Schema.NullOr(StewardPrRead),
  summary: Schema.String,
  lastCheckedAt: Schema.NullOr(Schema.Int),
})
type Steward = typeof StewardRead.Type

const StewardListRead = Schema.Array(StewardRead)
const decodeStewards = Schema.decodeUnknownOption(StewardListRead)

const PrFilter = Schema.Literals(['open', 'all'])
type PrFilter = typeof PrFilter.Type

const prFilters: ReadonlyArray<{ readonly value: PrFilter; readonly label: string }> = [
  { value: 'open', label: 'Open' },
  { value: 'all', label: 'All' },
]

const checkLabels = {
  none: 'No checks',
  pending: 'Pending',
  passing: 'Passing',
  failing: 'Failing',
} satisfies Readonly<Record<typeof PrChecks.Type, string>>

const PrsTabModel = Schema.Struct({
  prs: Schema.Array(ZenPrItem),
  loading: Schema.Boolean,
  unavailable: Schema.Boolean,
  filter: PrFilter,
  selectedId: Schema.NullOr(Schema.String),
})
type PrItem = typeof ZenPrItem.Type

const PrsTabMessage = UiSchema.TaggedEnum({
  Loaded: { prs: Schema.Array(ZenPrItem), unavailable: Schema.Boolean },
  RefreshPressed: {},
  FilterPicked: { filter: PrFilter },
  PrPicked: { id: Schema.NullOr(Schema.String) },
  WorkPressed: { threadId: Schema.String, repo: Schema.String, number: Schema.Int, title: Schema.String },
})

const stewardToPr = (steward: Steward): PrItem => ({
  id: steward.id,
  repo: steward.config.repo,
  number: steward.config.number,
  title: steward.pr?.title ?? `${steward.config.repo}#${String(steward.config.number)}`,
  url: steward.pr?.url ?? null,
  state: steward.pr?.state ?? steward.phase,
  phase: steward.phase,
  head: steward.pr?.head ?? null,
  checks: steward.pr?.checks ?? 'none',
  failingChecks: steward.pr?.failingChecks ?? [],
  review: steward.pr?.review ?? null,
  summary: steward.summary,
  threadId: steward.config.threadId,
  updatedAt: steward.lastCheckedAt,
})

class LoadPrs extends Command.Service<LoadPrs>()('zen-prs/Load', {
  args: {},
  success: PrsTabMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invokeById('prSteward.list', {}, { readOnly: true }).pipe(
          Effect.map(raw => {
            const decoded = decodeStewards(raw)
            if (Option.isNone(decoded)) return PrsTabMessage.Loaded({ prs: [], unavailable: true })
            return PrsTabMessage.Loaded({ prs: decoded.value.map(stewardToPr), unavailable: false })
          }),
          Effect.orElseSucceed(() => PrsTabMessage.Loaded({ prs: [], unavailable: true })),
        )
    }),
  )
}

const prStatusText = (pr: PrItem): string => (pr.state.trim() === '' ? pr.phase : pr.state)

const prMeta = (pr: PrItem): string => `${pr.repo}#${String(pr.number)} · ${prStatusText(pr)}`

const PrsTabDef = Html.component({
  name: 'PrsTab',
  model: PrsTabModel,
  message: PrsTabMessage,
  events: IslandEvents,
})

const PrsTabNoDeps = PrsTabDef.make({
  init: $ =>
    $.set({
      prs: [],
      loading: true,
      unavailable: false,
      filter: 'open',
      selectedId: null,
    }).run(LoadPrs.make()),
  update: {
    Loaded: ($, { prs, unavailable }) => $.evolve({ prs, unavailable, loading: false }),
    RefreshPressed: $ => $.evolve({ loading: true }).run(LoadPrs.make()),
    FilterPicked: ($, { filter }) => $.evolve({ filter }),
    PrPicked: ($, { id }) => $.evolve({ selectedId: id }),
    WorkPressed: ($, { threadId, repo, number, title }) => {
      if (threadId !== '') return $.emit(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId, title, project: '' } }))
      return $.emit(
        IslandEvents.RunCommand({
          command: 'page.thread.new',
          input: { draft: `Work on PR ${repo}#${String(number)}: ${title}` },
        }),
      )
    },
  },
  view: (h, model) => {
    const glyph = (mask: string) => h.span.attr('aria-hidden', 'true').class(mask)
    const selected = model.selectedId === null ? undefined : model.prs.find(entry => entry.id === model.selectedId)

    if (selected !== undefined) {
      const reviewText = selected.review !== null && selected.review.trim() !== '' ? selected.review : 'No review yet.'
      const summaryText = selected.summary.trim() === '' ? 'No summary yet.' : selected.summary
      const githubLink =
        selected.url === null || selected.url === ''
          ? null
          : h.a.attr('href', selected.url).attr('target', '_blank').attr('rel', 'noopener noreferrer').class(zenStyles.detailLink).children('Open on GitHub')
      return h.div.class(zenStyles.tabsScreen).children(
        h.header.class(zenStyles.detailHead).children(
          h.button
            .attr('type', 'button')
            .attr('id', 'zen-pr-back-btn')
            .attr('aria-label', 'Back to pull requests')
            .class(zenStyles.iconButton)
            .on('click', () => PrsTabMessage.PrPicked({ id: null }))
            .children(glyph(iconMasks.arrowLeft)),
          h.div
            .class(zenStyles.detailTitleWrap)
            .children(h.h1.class(zenStyles.detailTitle).children(selected.title), h.span.class(zenStyles.detailMeta).children(prMeta(selected))),
        ),
        h.div.class(zenStyles.tabBody).children(
          h.section
            .class(zenStyles.detailSection)
            .children(h.h2.class(zenStyles.detailLabel).children('Status'), h.p.class(zenStyles.detailText).children(prStatusText(selected))),
          h.section.class(zenStyles.detailSection).children(
            h.h2.class(zenStyles.detailLabel).children('Failing checks'),
            selected.failingChecks.length === 0
              ? h.p.class(zenStyles.detailHint).children('No failing checks.')
              : h.ul.class(zenStyles.checkList).children(
                  ...selected.failingChecks.map((check, index) =>
                    h.li
                      .key(`${selected.id}-check-${String(index)}`)
                      .class(zenStyles.checkItem)
                      .children(check),
                  ),
                ),
          ),
          h.section
            .class(zenStyles.detailSection)
            .children(h.h2.class(zenStyles.detailLabel).children('Summary'), h.p.class(zenStyles.detailText).children(summaryText)),
          h.section
            .class(zenStyles.detailSection)
            .children(h.h2.class(zenStyles.detailLabel).children('Review'), h.p.class(zenStyles.detailText).children(reviewText)),
          githubLink,
        ),
        h.footer.class(zenStyles.detailActions).children(
          h.button
            .attr('type', 'button')
            .attr('id', 'zen-pr-work-btn')
            .class(classes(zenStyles.actionPrimary, zenStyles.fullButton))
            .on('click', () =>
              PrsTabMessage.WorkPressed({
                threadId: selected.threadId,
                repo: selected.repo,
                number: selected.number,
                title: selected.title,
              }),
            )
            .children('Work on PR'),
        ),
      )
    }

    const visiblePrs = filterPrs(model.prs, model.filter)
    const prRow = (pr: PrItem) =>
      h.button
        .key(pr.id)
        .attr('type', 'button')
        .attr('data-zen-pr-row', pr.id)
        .class(zenStyles.row)
        .on('click', () => PrsTabMessage.PrPicked({ id: pr.id }))
        .children(
          h.span
            .class(zenStyles.rowBody)
            .children(
              h.span.class(zenStyles.rowTop).children(h.span.class(zenStyles.rowTitle).children(pr.title)),
              h.span.class(zenStyles.rowMeta).children(prMeta(pr)),
            ),
          h.span
            .class(zenStyles.rowTrail)
            .children(
              h.span.class(zenStyles.badge).attr('data-checks', pr.checks).children(checkLabels[pr.checks]),
              pr.updatedAt !== null && h.span.class(zenStyles.rowTime).children(formatRelativeTime(pr.updatedAt)),
            ),
        )

    const emptyOrLoading =
      model.loading && model.prs.length === 0
        ? h.p.class(zenStyles.loadingLine).children('Loading pull requests…')
        : visiblePrs.length === 0
          ? h.p.class(zenStyles.emptyNote).children('No pull requests. Run notre pr-steward watch to follow pull requests here, or open Full workspace.')
          : null

    const header = h.header.class(zenStyles.tabHeader).children(
      h.h1.class(zenStyles.tabHeading).children('Pull requests'),
      h.button
        .attr('type', 'button')
        .attr('id', 'zen-refresh-prs')
        .attr('aria-label', 'Refresh pull requests')
        .class(zenStyles.iconButton)
        .on('click', () => PrsTabMessage.RefreshPressed())
        .children(glyph(iconMasks.refresh)),
    )

    const controlStrip = h.div.class(zenStyles.controlStrip).children(
      h.div
        .class(zenStyles.segmented)
        .attr('role', 'group')
        .attr('aria-label', 'Pull request filter')
        .children(
          ...prFilters.map(entry =>
            h.button
              .key(entry.value)
              .attr('type', 'button')
              .attr('data-zen-pr-filter', entry.value)
              .attr('aria-pressed', model.filter === entry.value ? 'true' : 'false')
              .class(zenStyles.segment)
              .on('click', () => PrsTabMessage.FilterPicked({ filter: entry.value }))
              .children(entry.label),
          ),
        ),
    )

    const body = h.div
      .class(zenStyles.tabBody)
      .children(
        model.unavailable && h.p.class(zenStyles.emptyNote).children('Pull requests are unavailable. Enable the PR steward plugin in Full workspace.'),
        emptyOrLoading,
        visiblePrs.length > 0 && h.div.class(zenStyles.sectionList).children(...visiblePrs.map(prRow)),
      )

    return h.div.class(zenStyles.tabsScreen).children(header, controlStrip, body)
  },
})

const component = PrsTabNoDeps.pipe(Component.provide([LoadPrs.layer], { local: true }))

export default { component, events: IslandEvents } satisfies IslandModule
