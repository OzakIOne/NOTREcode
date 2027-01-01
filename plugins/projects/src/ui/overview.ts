import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { LiveRead } from '@notrecode/web-plugin/live-read'
import { pageOperations, pageSlots } from '@notrecode/web-plugin/page-sources'
import { PanelParts } from '@notrecode/web-plugin/panel'
import { Refusal } from '@notrecode/web-plugin/refusal'
import { TextKit } from '@notrecode/runtime-contracts/text'
import type { PullRequestChecks } from '@notrecode/workspace/repository-pull-request-contracts'
import { Effect, Schema } from 'effect'
import { PartValue, type PullRequestsPart, type SummaryPart, type UnknownPart, UnknownPartValue } from '../contracts.ts'
import { crossGlyph, diamondGlyph, dotGlyph, tickGlyph } from '@notrecode/web-plugin/status-glyph'
import {
  SummaryParts,
  cappedCount,
  changeLabel,
  isFactUnknown,
  isPartName,
  matchedCheckRow,
  nameOfPath,
  readSummaryRows,
  summaryChanges,
  unknownFromError,
} from './shared.ts'
import { styles } from './styles.ts'

/**
 * The Overview tab of a project page (`project.tabs` item `projects.overview`): its waiting review card, the threads
 * working now, the newest open pull requests and the last revision with when the repository last fetched. It reads
 * `projects.summary` once per part for its project and keeps each part up to date with `LiveRead.follow` over that
 * part's own change signals; each part paints as it arrives, says it is reading before then, and keeps its last known
 * answer. A calm project says nothing waits and offers a new thread in it. Every real unavailable part stays `Unknown`
 * with its own message and hint, never a zero; a fact such as no repository or no remote does not block the calm state.
 */

export const OverviewMessage = UiSchema.TaggedEnum({
  Opened: { project: Schema.String },
  Loaded: { part: Schema.String, rows: Schema.Array(Schema.Struct({ project: Schema.String, value: PartValue })), now: Schema.Number },
  Failed: { part: Schema.String, projects: Schema.Array(Schema.String), value: UnknownPartValue },
  /** A section's "All" goes to its tab (the page picks the tab); the page runs the tab change. */
  ClickedTab: { tab: Schema.String },
  ClickedThread: { threadId: Schema.String, title: Schema.String },
  ClickedReview: { threadId: Schema.String },
  ClickedPullRequest: { number: Schema.Int },
  ClickedNewThread: {},
})

type OverviewMsg = typeof OverviewMessage.Type

const OverviewModel = Schema.Struct({
  project: Schema.String,
  threads: Schema.NullOr(PartValue),
  reviews: Schema.NullOr(PartValue),
  pullRequests: Schema.NullOr(PartValue),
  history: Schema.NullOr(PartValue),
  checks: Schema.NullOr(PartValue),
  now: Schema.Number,
})
type OverviewModel = typeof OverviewModel.Type

/** The project this overview tab is for (`IslandParams.project`). */
export class ReadProject extends Command.Service<ReadProject>()('projects-overview/ReadProject', {
  args: {},
  success: OverviewMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams

      return () => Effect.succeed(OverviewMessage.Opened({ project: params['project'] ?? '' }))
    }),
  )
}

const OverviewDef = Html.component({ name: 'ProjectsOverview', model: OverviewModel, message: OverviewMessage, events: IslandEvents })

const partField = { threads: 'threads', reviews: 'reviews', pullRequests: 'pullRequests', history: 'history', checks: 'checks' } as const

const currentPart = (model: OverviewModel, part: SummaryPart): PartValue | null => model[partField[part]]

const checksWords = (checks: PullRequestChecks): string => {
  if (checks === 'passing') return 'checks pass'
  if (checks === 'failing') return 'checks fail'
  if (checks === 'pending') return 'checks running'
  if (checks === 'none') return 'no checks'
  return ''
}

/** The check words for a revision, from the checks part once it has arrived; nothing while missing, unknown or refused. */
const checksFor = (model: OverviewModel, commits: ReadonlyArray<string>, bookmarks: ReadonlyArray<string> = []): string => {
  const value = model.checks
  if (value?._tag !== 'Checks') return ''
  const row = matchedCheckRow(value.rows, commits, bookmarks)
  return row === undefined ? '' : checksWords(row.checks)
}

const unknownBlock = (h: Html.H<OverviewMsg>, part: SummaryPart, value: UnknownPart) =>
  Refusal.view(h, { message: value.message, hint: value.hint, quiet: isFactUnknown(value) })
    .attr('data-projects-unknown', value.reason)
    .attr('data-unknown-part', part)

const hasTab = (project: string, id: string): boolean => pageSlots.ordered('project.tabs', { project }).some(item => item.id === id)

interface SectionAction {
  readonly label: string
  readonly attr: string
  readonly tabId: string
  readonly onClick: OverviewMsg
}

const sectionHeader = (
  h: Html.H<OverviewMsg>,
  options: {
    readonly project: string
    readonly title: string
    readonly kind: string
    readonly note?: string | undefined
    readonly action?: SectionAction | undefined
  },
) => {
  const action =
    options.action === undefined
      ? []
      : hasTab(options.project, options.action.tabId)
        ? [
            h.button
              .attr('type', 'button')
              .attr('data-projects-tab-link', options.action.tabId)
              .attr(options.action.attr, '')
              .class(styles.seeAll)
              .on('click', options.action.onClick)
              .children(options.action.label, h.span.class(iconMasks.chevron).attr('aria-hidden', 'true')),
          ]
        : [h.span.class(styles.seeAllStatic).children(options.action.label)]
  const note = options.note === undefined ? [] : [h.span.class(styles.fetchNote).attr('data-projects-fetch', '').children(options.note)]
  return h.div
    .class(styles.sectionHead)
    .attr('data-projects-section-head', options.kind)
    .children(h.span.class(styles.sectionTitle).children(options.title), ...note, ...action)
}

const reviewArea = (h: Html.H<OverviewMsg>, model: OverviewModel) => {
  const value = model.reviews
  if (value === null)
    return [
      h.section
        .class(styles.section)
        .attr('data-projects-section', 'reviews')
        .attr('aria-busy', 'true')
        .children(PanelParts.loading(h, { label: 'Reading reviews…' })),
    ]
  if (value._tag === 'Unknown')
    return [
      h.section
        .class(styles.section)
        .attr('data-projects-section', 'reviews')
        .children(unknownBlock(h, 'reviews', value)),
    ]
  if (value._tag !== 'Reviews') return []
  if (value.waiting === 0 && value.newest === null) return []
  const newest = value.newest
  const canOpen = newest !== null && pageOperations.serves(['viewer.open'])
  return [
    h.section
      .class(styles.reviewCard)
      .attr('data-projects-review-card', '')
      .children(
        h.div.class(styles.reviewLine).children(diamondGlyph(h), h.span.children(changeLabel(value.waiting, value.capped))),
        ...(newest === null
          ? []
          : [
              h.div
                .class(styles.reviewHeading)
                .attr('data-projects-review-heading', '')
                .children(
                  h.div.class(styles.reviewTitle).children(newest.title === '' ? 'Review' : newest.title),
                  h.div
                    .class(styles.reviewMeta)
                    .attr('data-projects-review-meta', '')
                    .children(
                      `${newest.files} ${newest.files === 1 ? 'file' : 'files'}${checksFor(model, newest.commits) === '' ? '' : `, ${checksFor(model, newest.commits)}`}`,
                    ),
                ),
              ...(canOpen
                ? [
                    h.div.class(styles.reviewActions).children(
                      h.button
                        .attr('type', 'button')
                        .attr('data-projects-open-review', '')
                        .class(buttonClasses.primary)
                        .on('click', OverviewMessage.ClickedReview({ threadId: newest.threadId }))
                        .children(h.span.class(iconMasks.file).attr('aria-hidden', 'true'), 'Open in viewer'),
                    ),
                  ]
                : []),
            ]),
      ),
  ]
}

const threadStateWords = { working: 'Working', waiting: 'Waiting on you', failed: 'Stopped', idle: 'Idle' } as const

const workingArea = (h: Html.H<OverviewMsg>, model: OverviewModel) => {
  const value = model.threads
  const header = sectionHeader(h, {
    project: model.project,
    title: 'Working now',
    kind: 'threads',
    action: {
      label: 'All threads',
      attr: 'data-projects-all-threads',
      tabId: 'threads.project',
      onClick: OverviewMessage.ClickedTab({ tab: 'threads.project' }),
    },
  })
  if (value === null)
    return [
      h.section
        .class(styles.section)
        .attr('data-projects-section', 'threads')
        .attr('aria-busy', 'true')
        .children(header, PanelParts.loading(h, { label: 'Reading threads…' })),
    ]
  if (value._tag === 'Unknown')
    return [
      h.section
        .class(styles.section)
        .attr('data-projects-section', 'threads')
        .children(header, unknownBlock(h, 'threads', value)),
    ]
  if (value._tag !== 'Threads') return []
  const reviewThreads = new Set(model.reviews?._tag === 'Reviews' ? model.reviews.threadIds : [])
  const rows = value.items
    .filter(item => !(item.state === 'waiting' && reviewThreads.has(item.id)))
    .slice(0, 3)
    .map(item => {
      const glyph = item.state === 'failed' ? crossGlyph(h) : item.state === 'waiting' ? diamondGlyph(h) : dotGlyph(h)
      return h.button
        .key(item.id)
        .attr('type', 'button')
        .attr('data-projects-thread', item.id)
        .class(styles.itemButton)
        .on('click', OverviewMessage.ClickedThread({ threadId: item.id, title: item.title }))
        .children(
          glyph,
          h.div
            .class(styles.itemBody)
            .children(
              h.div.class(styles.itemTitle).children(item.title === '' ? item.id : item.title),
              h.div.class(styles.itemSub).children(h.span.class(styles.itemSubText).children(threadStateWords[item.state])),
            ),
        )
    })
  return [
    h.section
      .class(styles.section)
      .attr('data-projects-section', 'threads')
      .children(header, ...(rows.length > 0 ? rows : [h.p.class(styles.emptyLine).children('Nothing is running')])),
  ]
}

const pullRequestStatus = (row: PullRequestsPart['newest'][number]) => {
  if (row.checks === 'failing') return { glyph: 'cross' as const, text: 'Checks failing' }
  if (row.reviewDecision === 'REVIEW_REQUIRED') return { glyph: 'diamond' as const, text: 'Review required' }
  if (row.checks === 'pending') return { glyph: 'diamond' as const, text: 'Checks running' }
  if (row.checks === 'passing') return { glyph: 'tick' as const, text: 'Checks passing' }
  if (row.checks === 'unknown') return { glyph: 'dot' as const, text: 'Checks unknown' }
  return { glyph: 'dot' as const, text: 'No checks' }
}

const statusGlyph = (h: Html.H<OverviewMsg>, glyph: 'tick' | 'cross' | 'diamond' | 'dot') => {
  if (glyph === 'cross') return crossGlyph(h)
  if (glyph === 'tick') return tickGlyph(h)
  if (glyph === 'diamond') return diamondGlyph(h)
  return dotGlyph(h)
}

const pullRequestsArea = (h: Html.H<OverviewMsg>, model: OverviewModel) => {
  const value = model.pullRequests
  const action: SectionAction | undefined =
    value !== null && value._tag === 'PullRequests'
      ? {
          label: `${cappedCount(value.open, value.capped)} open`,
          attr: 'data-projects-pull-requests-open',
          tabId: 'workspace.pull-requests',
          onClick: OverviewMessage.ClickedTab({ tab: 'workspace.pull-requests' }),
        }
      : undefined
  const header = sectionHeader(h, { project: model.project, title: 'Pull requests', kind: 'pullRequests', action })
  if (value === null)
    return [
      h.section
        .class(styles.section)
        .attr('data-projects-section', 'pullRequests')
        .attr('aria-busy', 'true')
        .children(header, PanelParts.loading(h, { label: 'Reading pull requests…' })),
    ]
  if (value._tag === 'Unknown')
    return [
      h.section
        .class(styles.section)
        .attr('data-projects-section', 'pullRequests')
        .children(
          header,
          value.reason === 'noRemote'
            ? h.p.class(styles.emptyLine).attr('data-projects-no-remote', '').children('No remote yet, so no pull requests')
            : unknownBlock(h, 'pullRequests', value),
        ),
    ]
  if (value._tag !== 'PullRequests') return []
  const rows = value.newest.map(row => {
    const status = pullRequestStatus(row)
    const glyph = statusGlyph(h, status.glyph)
    return h.button
      .key(String(row.number))
      .attr('type', 'button')
      .attr('data-projects-pull-request', String(row.number))
      .class(styles.itemButton)
      .on('click', OverviewMessage.ClickedPullRequest({ number: row.number }))
      .children(
        glyph,
        h.div
          .class(styles.itemBody)
          .children(
            h.div.class(styles.itemTitle).children(row.title),
            h.div
              .class(styles.itemSub)
              .children(
                h.span.class(styles.itemSubText).children(h.span.class(styles.mono).children(`#${row.number}`), ', '),
                h.span.class(styles.itemSubText).attr('data-pr-status', '').children(status.text),
              ),
          ),
      )
  })
  return [
    h.section
      .class(styles.section)
      .attr('data-projects-section', 'pullRequests')
      .children(header, ...(rows.length > 0 ? rows : [h.p.class(styles.emptyLine).children('No open pull request')])),
  ]
}

const historyArea = (h: Html.H<OverviewMsg>, model: OverviewModel) => {
  const value = model.history
  const noRemote = model.pullRequests?._tag === 'Unknown' && model.pullRequests.reason === 'noRemote'
  const fetchNote =
    value !== null && value._tag === 'History' && !noRemote
      ? value.fetchedAt === null
        ? 'Never fetched'
        : `Fetched ${TextKit.age({ now: model.now, at: value.fetchedAt, style: 'detail' })}`
      : undefined
  const header = sectionHeader(h, {
    project: model.project,
    title: 'History',
    kind: 'history',
    note: fetchNote,
    action: {
      label: 'All',
      attr: 'data-projects-all-history',
      tabId: 'workspace.history',
      onClick: OverviewMessage.ClickedTab({ tab: 'workspace.history' }),
    },
  })
  if (value === null)
    return [
      h.section
        .class(styles.section)
        .attr('data-projects-section', 'history')
        .attr('aria-busy', 'true')
        .children(header, PanelParts.loading(h, { label: 'Reading history…' })),
    ]
  if (value._tag === 'Unknown')
    return [
      h.section
        .class(styles.section)
        .attr('data-projects-section', 'history')
        .children(header, unknownBlock(h, 'history', value)),
    ]
  if (value._tag !== 'History') return []
  const last = value.last
  const row =
    last === null
      ? [h.p.class(styles.emptyLine).children('No revision yet')]
      : [
          h.div
            .class(styles.item)
            .attr('data-projects-history', '')
            .attr('data-tip', last.commitId)
            .children(
              tickGlyph(h),
              h.div
                .class(styles.itemBody)
                .children(
                  h.div.class(styles.itemTitle).children(last.description === '' ? last.shortId : (last.description.split('\n')[0] ?? last.shortId)),
                  h.div
                    .class(styles.itemSub)
                    .children(
                      h.span
                        .class(styles.itemSubText)
                        .children(
                          `${last.author}, ${TextKit.age({ now: model.now, at: last.at, style: 'detail' })}${checksFor(model, [last.commitId], last.bookmarks) === '' ? '' : `, ${checksFor(model, [last.commitId], last.bookmarks)}`}`,
                        ),
                    ),
                ),
            ),
        ]
  return [
    h.section
      .class(styles.section)
      .attr('data-projects-section', 'history')
      .children(header, ...row),
  ]
}

const isCalm = (model: OverviewModel): boolean => {
  const threads = model.threads
  const reviews = model.reviews
  const pullRequests = model.pullRequests
  const history = model.history
  return (
    threads !== null &&
    ((threads._tag === 'Threads' && threads.working === 0 && threads.waiting === 0 && threads.failed === 0 && threads.items.length === 0) ||
      isFactUnknown(threads)) &&
    reviews !== null &&
    ((reviews._tag === 'Reviews' && reviews.waiting === 0 && reviews.newest === null) || isFactUnknown(reviews)) &&
    pullRequests !== null &&
    ((pullRequests._tag === 'PullRequests' && pullRequests.open === 0 && pullRequests.failing === 0 && pullRequests.newest.length === 0) ||
      isFactUnknown(pullRequests)) &&
    history !== null &&
    (history._tag === 'History' || isFactUnknown(history))
  )
}

const overviewView = (h: Html.H<OverviewMsg>, model: OverviewModel) => {
  if (model.project === '') return h.div.class(styles.overview).attr('data-projects-overview', '')
  if (isCalm(model)) {
    const name = nameOfPath(model.project)
    return h.div
      .class(styles.overview)
      .attr('data-projects-overview', model.project)
      .attr('data-projects-calm', '')
      .children(
        h.div
          .class(styles.calm)
          .children(
            tickGlyph(h),
            h.div
              .class(styles.calmBody)
              .children(
                h.div.class(styles.calmTitle).children('Nothing waits for you'),
                h.div.class(styles.calmText).children('No thread is working, no pull request is open.'),
              ),
          ),
        ...historyArea(h, model),
        ...(pageOperations.serves(['threads.create'])
          ? [
              h.div
                .class(styles.newThread)
                .children(
                  h.button
                    .attr('type', 'button')
                    .attr('data-projects-new-thread', '')
                    .class(styles.newThreadButton)
                    .on('click', OverviewMessage.ClickedNewThread())
                    .children(h.span.class(iconMasks.plus).attr('aria-hidden', 'true'), `New thread in ${name}`),
                ),
            ]
          : []),
      )
  }
  const busy = model.threads === null || model.reviews === null || model.pullRequests === null || model.history === null
  return h.div
    .class(styles.overview)
    .attr('data-projects-overview', model.project)
    .attr('aria-busy', String(busy))
    .children(...reviewArea(h, model), ...workingArea(h, model), ...pullRequestsArea(h, model), ...historyArea(h, model))
}

export const OverviewNoDeps = OverviewDef.make({
  init: $ => $.set({ project: '', threads: null, reviews: null, pullRequests: null, history: null, checks: null, now: 0 }).run(ReadProject.make({})),
  update: {
    Opened: ($, { project }) => $.evolve({ project }),
    Loaded: ($, { part, rows, now }) => {
      if (!isPartName(part)) return $
      const value = rows.find(row => row.project === $.model.project)?.value
      if (value === undefined) return $.evolve({ now })
      if (part === 'threads') return $.evolve({ threads: value, now })
      if (part === 'reviews') return $.evolve({ reviews: value, now })
      if (part === 'pullRequests') return $.evolve({ pullRequests: value, now })
      if (part === 'history') return $.evolve({ history: value, now })
      return $.evolve({ checks: value, now })
    },
    Failed: ($, { part, projects, value }) => {
      if (!isPartName(part) || !projects.includes($.model.project)) return $
      const current = currentPart($.model, part)
      if (current !== null && current._tag !== 'Unknown') return $
      if (part === 'threads') return $.evolve({ threads: value })
      if (part === 'reviews') return $.evolve({ reviews: value })
      if (part === 'pullRequests') return $.evolve({ pullRequests: value })
      if (part === 'history') return $.evolve({ history: value })
      return $.evolve({ checks: value })
    },
    ClickedTab: ($, { tab }) => $.emit(IslandEvents.ParamsChanged({ params: { tab } })),
    ClickedThread: ($, { threadId, title }) =>
      $.emit(
        IslandEvents.RunCommand({
          command: 'thread.open',
          input: title === '' ? { threadId } : { threadId, title },
        }),
      ),
    ClickedReview: ($, { threadId }) =>
      $.emit(
        IslandEvents.RunCommand({
          command: 'codeviewer.open',
          input: { source: { _tag: 'ChangeSet', thread: threadId } },
        }),
      ),
    ClickedPullRequest: ($, { number }) =>
      $.emit(
        IslandEvents.OpenPanel({
          kind: 'repository-pull-request',
          params: { root: $.model.project, number: String(number) },
        }),
      ),
    ClickedNewThread: $ => $.emit(IslandEvents.RunCommand({ command: 'thread.new', input: { project: $.model.project } })),
  },
  subscriptions: $ => {
    const project = $.model.project
    if (project === '') return []
    return SummaryParts.map(part =>
      Subscription.make('projects-summary', [part, project], () =>
        LiveRead.follow({
          changes: summaryChanges(part),
          read: KernelClient.use(client => readSummaryRows(client, part, [project])).pipe(
            Effect.map(({ rows, now }) => OverviewMessage.Loaded({ part, rows, now })),
          ),
          failed: error => OverviewMessage.Failed({ part, projects: [project], value: unknownFromError(error) }),
        }),
      ),
    )
  },
  view: (h, model) => overviewView(h, model),
})

/** The Overview tab as an Effect UI island: its reads go through the page's connection. */
const Overview = OverviewNoDeps.pipe(Component.provide([ReadProject.layer], { local: true }))

export default { component: Overview, events: IslandEvents } satisfies IslandModule
