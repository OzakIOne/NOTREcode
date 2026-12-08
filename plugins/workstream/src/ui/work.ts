import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { TextKit } from '@maocode/runtime-contracts/text'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { copyText } from '@maocode/web-plugin/clipboard'
import { srOnly, truncate } from '@maocode/web-plugin/design'
import { describeError } from '@maocode/web-plugin/errors'
import { PanelParts, panelClasses, panelIcons } from '@maocode/web-plugin/panel'
import { SelectField } from '@maocode/web-plugin/select-field'
import { PanelUrl } from '@maocode/web-plugin/url-state'
import { Clock, Effect, Option, Schema, Stream } from 'effect'
import { type BoardRow, BoardStage, BoardView, workstreamAsksClose, workstreamBoard } from '../contracts.ts'

/**
 * The Work panel (owner 2026-12-07, docs/research/work-panel-2026-12-07.md): every work item and ask of every project in
 * one place, by where it is on its way to the main line. Linear's list grouped by status is the default view (32 px rows,
 * a status glyph, the crumb beside the title, a count per group), Linear's and GitHub Projects' board the desktop
 * alternative over the same rows, and a Changelog of the landed `Changelog:` lines grouped by day then project, as
 * Changesets words a release. "Needs you" is Linear's Inbox as a preset over the stages, not a stage. A row opens a detail
 * pane (Linear's peek) with its threads, its commits and, for an ask that waits for the person, Close and Decline.
 *
 * Every read is one `workstream.board` call; every filter is the panel's own URL state, so two Work panels keep their own
 * view and a link reopens the same rows.
 */

const View = Schema.Literals(['list', 'board', 'changelog'])
const Kind = Schema.Literals(['all', 'item', 'ask'])
const Window = Schema.Literals(['7d', '30d', '90d'])
type Window = typeof Window.Type

const workUrlFields = {
  view: View,
  q: Schema.String,
  stage: Schema.Literals(['all', ...BoardStage.literals]),
  project: Schema.String,
  kind: Kind,
  needs: Schema.Literals(['', 'yes']),
  thread: Schema.String,
  item: Schema.String,
  window: Window,
}
const WorkUrlValues = Schema.Struct(workUrlFields)

export const workUrl = PanelUrl.make({
  plugin: 'workstream',
  fields: workUrlFields,
  defaults: { view: 'list', q: '', stage: 'all', project: '', kind: 'all', needs: '', thread: '', item: '', window: '7d' },
})

type WorkUrl = typeof workUrl.defaults

const day = 24 * 3_600_000
const windowDays = { '7d': 7, '30d': 30, '90d': 90 } as const satisfies Record<Window, number>

export const WorkMessage = UiSchema.TaggedEnum({
  Loaded: { board: BoardView, now: Schema.Int },
  /** The panel's own params (`thread`, `item`): what the thread's Work card opened it on. */
  Opened: { thread: Schema.String, item: Schema.String },
  Failed: { message: Schema.String },
  ReadUrl: { values: WorkUrlValues },
  Picked: { patch: Schema.Record(Schema.String, Schema.String) },
  ClickedRefresh: {},
  Selected: { key: Schema.String },
  ClosedDetail: {},
  OpenedThread: { threadId: Schema.String },
  ClickedCopy: { text: Schema.String, what: Schema.String },
  Copied: { what: Schema.String, ok: Schema.Boolean },
  /** The person starts closing or declining the selected ask: a field for their words opens. */
  ClickedResolve: { state: Schema.Literals(['closed-by-owner', 'declined']) },
  TypedWords: { value: Schema.String },
  CancelledResolve: {},
  ConfirmedResolve: {},
  Resolved: { id: Schema.String, state: Schema.String },
})

/** The params the panel was opened with, read once. */
export class ReadOpening extends Command.Service<ReadOpening>()('work-island/ReadOpening', {
  args: {},
  success: WorkMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams
      return () => Effect.succeed(WorkMessage.Opened({ thread: params['thread'] ?? '', item: params['item'] ?? '' }))
    }),
  )
}

/** One `workstream.board` read over the window the URL names. */
export class LoadBoard extends Command.Service<LoadBoard>()('work-island/LoadBoard', {
  args: { window: Window },
  success: WorkMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ window }: { readonly window: Window }) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis
          const board = yield* client.invoke(workstreamBoard, { since: now - windowDays[window] * day })
          return WorkMessage.Loaded({ board, now })
        }).pipe(
          Effect.match({
            onSuccess: message => message,
            onFailure: error => WorkMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** The person's close or decline of one ask, with their words: `workstream.asks.close` refuses any agent caller. */
export class ResolveAsk extends Command.Service<ResolveAsk>()('work-island/ResolveAsk', {
  args: { root: Schema.String, id: Schema.String, state: Schema.Literals(['closed-by-owner', 'declined']), words: Schema.String },
  success: WorkMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return (input: { readonly root: string; readonly id: string; readonly state: 'closed-by-owner' | 'declined'; readonly words: string }) =>
        client.invoke(workstreamAsksClose, { root: input.root, id: input.id, state: input.state, words: input.words, by: 'owner', apply: true }).pipe(
          Effect.match({
            onSuccess: answer => WorkMessage.Resolved({ id: answer.ask.id, state: answer.ask.state }),
            onFailure: error => WorkMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

export class CopyValue extends Command.Service<CopyValue>()('work-island/CopyValue', {
  args: { text: Schema.String, what: Schema.String },
  success: WorkMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ text, what }: { readonly text: string; readonly what: string }) => Effect.map(copyText(text), ok => WorkMessage.Copied({ what, ok }))),
  )
}

const WorkModel = Schema.Struct({
  ...workUrlFields,
  board: Schema.NullOr(BoardView),
  now: Schema.Int,
  loaded: Schema.Boolean,
  busy: Schema.Boolean,
  error: Schema.String,
  notice: Schema.String,
  /** The close or decline being worded for the selected ask, `''` when none. */
  resolving: Schema.Literals(['', 'closed-by-owner', 'declined']),
  words: Schema.String,
})
type WorkModel = typeof WorkModel.Type

const WorkDef = Html.component({ name: 'Work', model: WorkModel, message: WorkMessage, events: IslandEvents })

const stageWords = {
  queued: 'Queued',
  'in-progress': 'In progress',
  built: 'Built',
  landed: 'Landed',
  closed: 'Closed',
} as const satisfies Record<BoardStage, string>

/** The row's own state, said where it adds to the stage (an ask answered, an item ticked without a trailer). */
const stateWords = {
  open: '',
  answered: 'answered',
  decided: 'decided',
  built: '',
  landed: '',
  done: '',
  claimed: 'ticked, no trailer',
  partial: 'partly landed',
  declined: 'declined',
  'closed-by-owner': 'closed by you',
} as const satisfies Record<BoardRow['state'], string>

const stalledWords = {
  'answered-not-built': 'answered, not built',
  'built-not-landed': 'built, not landed',
  'landed-not-closed': 'landed, not closed',
} as const

const keyOf = (row: Pick<BoardRow, 'key'>) => row.key

const nameOf = (root: string) =>
  root
    .split('/')
    .filter(part => part !== '')
    .at(-1) ?? root

/** The rows the URL's filters keep, in the order the board answered. */
const visible = (rows: ReadonlyArray<BoardRow>, filters: Pick<WorkUrl, 'q' | 'stage' | 'project' | 'kind' | 'needs' | 'thread'>): ReadonlyArray<BoardRow> => {
  const query = filters.q.trim().toLowerCase()
  return rows.filter(
    row =>
      (filters.stage === 'all' || row.stage === filters.stage) &&
      (filters.project === '' || row.project === filters.project) &&
      (filters.kind === 'all' || row.kind === filters.kind) &&
      (filters.needs === '' || row.attention !== null) &&
      (filters.thread === '' || row.threads.some(thread => thread.id === filters.thread)) &&
      (query === '' ||
        row.text.toLowerCase().includes(query) ||
        (row.workstream?.title.toLowerCase().includes(query) ?? false) ||
        (row.plan?.title.toLowerCase().includes(query) ?? false)),
  )
}

/** The landed `Changelog:` entries by day, then project, newest day first: same-day entries share one heading. */
const changelogDays = (entries: BoardView['changelog'], project: string) => {
  const days = new Map<number, Map<string, Array<BoardView['changelog'][number]>>>()
  for (const entry of entries) {
    if (project !== '' && entry.project !== project) continue
    const date = new Date(entry.at)
    const day = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
    const projects = days.get(day) ?? new Map<string, Array<BoardView['changelog'][number]>>()
    projects.set(entry.project, [...(projects.get(entry.project) ?? []), entry])
    days.set(day, projects)
  }
  return [...days.entries()]
    .toSorted(([left], [right]) => right - left)
    .map(([day, projects]) => ({ day, projects: [...projects.entries()].map(([root, list]) => ({ root, entries: list })) }))
}

const dayTitle = (day: number) => new Date(day).toLocaleDateString('en', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })

/** The changelog as Markdown, what Copy puts on the clipboard: one heading per day and project, one bullet per line. */
const changelogMarkdown = (entries: BoardView['changelog'], project: string) =>
  changelogDays(entries, project)
    .map(week =>
      [
        `## ${dayTitle(week.day)}`,
        ...week.projects.flatMap(group => ['', `### ${nameOf(group.root)}`, ...group.entries.flatMap(entry => entry.lines.map(line => `- ${line}`))]),
      ].join('\n'),
    )
    .join('\n\n')

const glyph = {
  display: 'inline-flex',
  flex: 'none',
  width: '14px',
  height: '14px',
  backgroundColor: 'currentColor',
  maskRepeat: 'no-repeat',
  maskPosition: 'center',
  maskSize: 'contain',
} as const

/** Linear's status circles: dashed for not started, a filling disc as it moves, a check once landed. */
const stageGlyphs = {
  queued: css.class(glyph, {
    color: 'fg-subtle',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='9' stroke-dasharray='3.2 3'/%3E%3C/svg%3E")`,
  }),
  'in-progress': css.class(glyph, {
    color: 'warning-ink',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='9'/%3E%3Cpath d='M12 7a5 5 0 0 1 0 10z' fill='black' stroke='none'/%3E%3C/svg%3E")`,
  }),
  built: css.class(glyph, {
    color: 'info-ink',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='9'/%3E%3Cpath d='M12 7a5 5 0 1 1-5 5h5z' fill='black' stroke='none'/%3E%3C/svg%3E")`,
  }),
  landed: css.class(glyph, {
    color: 'success-ink',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='9'/%3E%3Cpath d='m8.5 12.5 2.5 2.5 4.5-5'/%3E%3C/svg%3E")`,
  }),
  closed: css.class(glyph, {
    color: 'fg-subtle',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='9'/%3E%3Cpath d='m9.5 9.5 5 5'/%3E%3Cpath d='m14.5 9.5-5 5'/%3E%3C/svg%3E")`,
  }),
} as const satisfies Record<BoardStage, string>

const rowLine = {
  boxSizing: 'border-box',
  display: 'flex',
  alignItems: 'center',
  gap: 1,
  width: '100%',
  minWidth: 0,
  minHeight: '32px',
  paddingInline: 1.5,
  border: 'none',
  backgroundColor: 'transparent',
  color: 'fg',
  font: 'inherit',
  fontSize: 'sm',
  textAlign: 'start',
  cursor: 'pointer',
  _hover: { backgroundColor: 'bg-hover' },
  _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-2px' },
  phone: { minHeight: '44px' },
} as const

const styles = {
  layout: css.class({ display: 'flex', gap: 2, minWidth: 0, alignItems: 'flex-start' }),
  main: css.class({ flex: '1 1 0', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }),
  searchBox: css.class({
    display: 'flex',
    flex: '1 1 200px',
    minWidth: 0,
    maxWidth: '320px',
    '& > input': { maxWidth: 'none' },
    phone: { maxWidth: 'none', flexBasis: '100%' },
  }),
  group: css.class({ margin: 0, padding: 0, listStyle: 'none' }),
  groupHead: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '32px',
    paddingInline: 1.5,
    backgroundColor: 'bg-muted',
    borderRadius: 'sm',
    fontSize: 'sm',
    fontWeight: 'medium',
    color: 'fg',
    margin: 0,
  }),
  groupCount: css.class({ color: 'fg-subtle', fontWeight: 'normal', fontVariantNumeric: 'tabular-nums' }),
  row: css.class(rowLine, { '&[aria-current="true"]': { backgroundColor: 'bg-active' } }),
  text: css.class({ flex: '1 1 auto', minWidth: 0, fontWeight: 'medium' }),
  crumb: css.class({ flex: '0 0 200px', minWidth: 0, color: 'fg-subtle', phone: { display: 'none' } }),
  detailHead: css.class({ display: 'flex', alignItems: 'center', gap: 1.5, minWidth: 0 }),
  meta: css.class({ display: 'inline-flex', alignItems: 'center', gap: 1, flex: 'none', color: 'fg-subtle', fontSize: 'xs', phone: { display: 'none' } }),
  kind: css.class({ flex: 'none', color: 'fg-subtle', fontSize: 'xs' }),
  needs: css.class({ flex: 'none', color: 'accent-ink', fontSize: 'xs', fontWeight: 'medium' }),
  stalled: css.class({ flex: 'none', color: 'warning-ink', fontSize: 'xs' }),
  board: css.class({
    display: 'grid',
    gridTemplateColumns: 'repeat(5, minmax(150px, 1fr))',
    gap: 1.5,
    overflowX: 'auto',
    paddingBottom: 1,
    phone: { display: 'none' },
  }),
  phoneOnly: css.class({ display: 'none', phone: { display: 'flex', flexDirection: 'column', gap: 2 } }),
  column: css.class({ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }),
  card: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.5,
    boxSizing: 'border-box',
    width: '100%',
    padding: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'start',
    cursor: 'pointer',
    _hover: { borderColor: 'border-strong' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '1px' },
    '&[aria-current="true"]': { borderColor: 'accent' },
  }),
  cardMeta: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1, color: 'fg-subtle', fontSize: 'xs' }),
  detail: css.class({
    flex: '0 0 340px',
    boxSizing: 'border-box',
    position: 'sticky',
    top: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    padding: 2,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    phone: { flexBasis: 'auto', width: '100%', position: 'static' },
  }),
  detailTitle: css.class({ margin: 0, fontSize: 'md', fontWeight: 'medium', overflowWrap: 'anywhere' }),
  facts: css.class({
    display: 'grid',
    gridTemplateColumns: 'auto 1fr',
    columnGap: 1.5,
    rowGap: 0.75,
    margin: 0,
    fontSize: 'sm',
    '& dt': { color: 'fg-subtle' },
    '& dd': { margin: 0, minWidth: 0, overflowWrap: 'anywhere' },
  }),
  questions: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    paddingBlock: 1.5,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
  }),
  question: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5 }),
  questionText: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'medium', overflowWrap: 'anywhere' }),
  optionList: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, margin: 0, padding: 0, listStyle: 'none' }),
  option: css.class({ display: 'flex', alignItems: 'baseline', gap: 1, fontSize: 'sm' }),
  optionLabel: css.class({ flex: 'none', color: 'fg-subtle', fontFamily: 'mono', fontSize: 'xs' }),
  optionText: css.class({ minWidth: 0, overflowWrap: 'anywhere' }),
  optionMark: css.class({ flex: 'none', color: 'accent-ink', fontSize: 'xs' }),
  decision: css.class({ margin: 0, color: 'fg-subtle', fontSize: 'xs' }),
  linkButton: css.class({
    padding: 0,
    border: 'none',
    background: 'none',
    color: 'accent-ink',
    font: 'inherit',
    cursor: 'pointer',
    textAlign: 'start',
    _hover: { textDecoration: 'underline' },
    phone: { minHeight: '44px' },
  }),
  commit: css.class({ display: 'flex', alignItems: 'center', gap: 1, fontFamily: 'mono', fontSize: 'xs' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
  words: css.class({ display: 'flex', flexDirection: 'column', gap: 1 }),
  week: css.class({ display: 'flex', flexDirection: 'column', gap: 1.5 }),
  entry: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.5,
    paddingBlock: 1,
    paddingInline: 1.5,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    '&:last-child': { borderBottomWidth: 0 },
  }),
  entryLines: css.class({ margin: 0, paddingInlineStart: '20px', fontSize: 'sm' }),
  entryMeta: css.class({ display: 'flex', alignItems: 'center', gap: 1, color: 'fg-subtle', fontSize: 'xs', minWidth: 0 }),
  hideOnPhone: css.class({ phone: { display: 'none' } }),
  /** The board needs width: a phone offers List and Changelog only. */
  views: css.class({ display: 'contents', phone: { '& [data-work-view="board"]': { display: 'none' } } }),
}

const ageOf = (model: WorkModel, at: number | null) => (at === null ? '' : TextKit.age({ now: model.now, at, style: 'row' }))

/** The row's quiet signals after its title: what the person owes, the handoff that stalled, the queue place. */
const signals = (h: Html.H<typeof WorkMessage.Type>, model: WorkModel, row: BoardRow) => [
  row.attention === null
    ? []
    : h.span
        .attr('data-work-needs', row.attention.action)
        .class(styles.needs)
        .children(row.attention.action === 'close' ? 'Needs your close' : 'Needs your decision'),
  row.stalled === null
    ? []
    : h.span
        .attr('data-work-stalled', row.stalled.kind)
        .class(styles.stalled)
        .children(`${stalledWords[row.stalled.kind]} · ${ageOf(model, row.stalled.since)}`),
  row.queue === null
    ? []
    : h.span
        .attr('data-work-queue', String(row.queue.position))
        .class(styles.stalled)
        .children(`#${String(row.queue.position)} to land`),
]

const rowView = WorkDef.fragment((h, model: WorkModel, row: BoardRow, multiProject: boolean) => {
  const key = keyOf(row)
  const crumb = [row.workstream?.title, row.plan?.title].filter(part => part !== undefined).join(' › ')
  const state = stateWords[row.state]
  return h.li.key(key).children(
    h.button
      .attr('type', 'button')
      .attr('data-work-row', row.id)
      .attr('data-work-stage', row.stage)
      .attr('aria-current', String(model.item === key))
      .class(styles.row)
      .on('click', WorkMessage.Selected({ key }))
      .children(
        h.span.attr('aria-hidden', 'true').class(stageGlyphs[row.stage]),
        h.span.class(srOnly).children(`${stageWords[row.stage]}:`),
        row.kind === 'ask' ? h.span.class(styles.kind).children('Ask') : [],
        h.span.attr('data-work-text', '').class(`${styles.text} ${truncate}`).children(row.text),
        ...signals(h, model, row),
        h.span.class(`${styles.crumb} ${truncate}`).children(crumb),
        h.span
          .class(styles.meta)
          .children(
            state === '' ? [] : h.span.attr('data-work-state', row.state).children(state),
            row.threads.length === 0
              ? []
              : h.span.class(truncate).children(row.threads.length === 1 ? (row.threads[0]?.title ?? '') : `${String(row.threads.length)} threads`),
            multiProject ? h.span.children(nameOf(row.project)) : [],
          ),
      ),
  )
})

const listView = WorkDef.fragment((h, model: WorkModel, rows: ReadonlyArray<BoardRow>, multiProject: boolean) =>
  h.div
    .attr('data-work-list', '')
    .class(panelClasses.section)
    .children(
      ...BoardStage.literals.flatMap(stage => {
        const inStage = rows.filter(row => row.stage === stage)
        if (inStage.length === 0) return []
        return [
          h.section
            .key(stage)
            .attr('data-work-group', stage)
            .children(
              h.h2
                .class(styles.groupHead)
                .children(
                  h.span.attr('aria-hidden', 'true').class(stageGlyphs[stage]),
                  stageWords[stage],
                  h.span.class(styles.groupCount).children(String(inStage.length)),
                ),
              h.ul.class(styles.group).children(...inStage.map(row => rowView(h, model, row, multiProject))),
            ),
        ]
      }),
    ),
)

const boardView = WorkDef.fragment((h, model: WorkModel, rows: ReadonlyArray<BoardRow>) =>
  h.div
    .attr('data-work-board', '')
    .class(styles.board)
    .children(
      ...BoardStage.literals.map(stage => {
        const inStage = rows.filter(row => row.stage === stage)
        return h.section
          .key(stage)
          .attr('data-work-column', stage)
          .class(styles.column)
          .children(
            h.h2
              .class(styles.groupHead)
              .children(
                h.span.attr('aria-hidden', 'true').class(stageGlyphs[stage]),
                stageWords[stage],
                h.span.class(styles.groupCount).children(String(inStage.length)),
              ),
            ...inStage.map(row => {
              const key = keyOf(row)
              return h.button
                .key(key)
                .attr('type', 'button')
                .attr('data-work-card', row.id)
                .attr('aria-current', String(model.item === key))
                .class(styles.card)
                .on('click', WorkMessage.Selected({ key }))
                .children(
                  h.span.children(row.text),
                  h.span
                    .class(styles.cardMeta)
                    .children(
                      row.kind === 'ask' ? h.span.class(styles.kind).children('Ask') : [],
                      row.plan?.title ?? row.workstream?.title ?? '',
                      ...signals(h, model, row),
                    ),
                )
            }),
          )
      }),
    ),
)

const changelogView = WorkDef.fragment((h, model: WorkModel) => {
  const weeks = changelogDays(model.board?.changelog ?? [], model.project)
  if (weeks.length === 0)
    return PanelParts.empty(h, {
      marker: 'data-work-changelog-empty',
      icon: panelIcons.list,
      title: 'Nothing landed for users in this window',
      text: 'A landed revision names what changed in a Changelog: line.',
    })
  return h.div
    .attr('data-work-changelog', '')
    .class(panelClasses.section)
    .children(
      ...weeks.map(week =>
        h.section
          .key(String(week.day))
          .attr('data-work-day', String(week.day))
          .class(styles.week)
          .children(
            h.h2.class(panelClasses.sectionTitle).children(dayTitle(week.day)),
            ...week.projects.map(group =>
              h.div.key(group.root).children(
                weeks.length > 0 && (model.board?.projects.length ?? 0) > 1 ? h.h3.class(styles.groupHead).children(nameOf(group.root)) : [],
                h.ul.class(panelClasses.list).children(
                  ...group.entries.map(entry =>
                    h.li
                      .key(entry.commit)
                      .attr('data-work-entry', entry.commit)
                      .class(styles.entry)
                      .children(
                        h.ul.class(styles.entryLines).children(...entry.lines.map(line => h.li.children(line))),
                        h.div.class(styles.entryMeta).children(
                          h.span.class(truncate).children(entry.title),
                          h.button
                            .attr('type', 'button')
                            .attr('data-tip', `Copy ${entry.commit}`)
                            .attr('data-work-copy', entry.commit)
                            .class(styles.linkButton)
                            .on('click', WorkMessage.ClickedCopy({ text: entry.commit, what: 'commit id' }))
                            .children(entry.commit.slice(0, 8)),
                        ),
                      ),
                  ),
                ),
              ),
            ),
          ),
      ),
    )
})

const detailView = WorkDef.fragment((h, model: WorkModel, row: BoardRow) => {
  const resolvable = row.kind === 'ask' && row.stage !== 'closed'
  return h.aside
    .attr('id', 'work-detail')
    .attr('data-work-detail', row.id)
    .attr('aria-label', 'Work item')
    .class(styles.detail)
    .children(
      h.div.class(styles.detailHead).children(
        Button(h, { props: { type: 'button' }, onPress: WorkMessage.ClosedDetail() })
          .attr('data-work-action', 'close-detail')
          .class(buttonClasses.secondarySm)
          .children('Back'),
        h.h2.class(styles.detailTitle).children(row.text),
      ),
      resolvable && model.resolving === ''
        ? h.div.class(styles.actions).children(
            Button(h, { props: { type: 'button' }, onPress: WorkMessage.ClickedResolve({ state: 'closed-by-owner' }) })
              .attr('data-work-action', 'close-ask')
              .class(row.attention?.action === 'close' ? buttonClasses.primarySm : buttonClasses.secondarySm)
              .children('Close'),
            Button(h, { props: { type: 'button' }, onPress: WorkMessage.ClickedResolve({ state: 'declined' }) })
              .attr('data-work-action', 'decline-ask')
              .class(buttonClasses.secondarySm)
              .children('Decline'),
          )
        : [],
      resolvable && model.resolving !== ''
        ? h.div.class(styles.words).children(
            h.label
              .attr('for', 'work-words')
              .class(panelClasses.filterLabel)
              .children(model.resolving === 'declined' ? 'Why you decline it' : 'Why it is done'),
            h.input
              .attr('id', 'work-words')
              .attr('data-work-words', '')
              .attr('autocomplete', 'off')
              .class(panelClasses.input)
              .value(model.words)
              .on('input', ({ value }) => WorkMessage.TypedWords({ value })),
            h.div.class(styles.actions).children(
              Button(h, { props: { type: 'button', disabled: model.words.trim() === '' || model.busy }, onPress: WorkMessage.ConfirmedResolve() })
                .attr('data-work-action', 'confirm-resolve')
                .class(buttonClasses.primarySm)
                .children(model.resolving === 'declined' ? 'Decline ask' : 'Close ask'),
              Button(h, { props: { type: 'button' }, onPress: WorkMessage.CancelledResolve() })
                .attr('data-work-action', 'cancel-resolve')
                .class(buttonClasses.secondarySm)
                .children('Cancel'),
            ),
          )
        : [],
      row.kind === 'ask' && row.questions.length > 0
        ? h.section
            .attr('data-work-questions', '')
            .class(styles.questions)
            .children(
              ...row.questions.map((question, index) =>
                h.div
                  .key(String(index))
                  .attr('data-work-question', String(index + 1))
                  .class(styles.question)
                  .children(
                    h.p.class(styles.questionText).children(question.question),
                    h.ul.class(styles.optionList).children(
                      ...question.options.map(option =>
                        h.li
                          .key(option.label)
                          .attr('data-work-option', option.label)
                          .class(styles.option)
                          .children(
                            h.span.class(styles.optionLabel).children(`${option.label}.`),
                            h.span.class(styles.optionText).children(option.text),
                            question.recommended === option.label ? h.span.class(styles.optionMark).children('recommended') : [],
                            question.decision?.option === option.label ? h.span.class(styles.optionMark).children('chosen') : [],
                          ),
                      ),
                    ),
                    question.decision === null
                      ? []
                      : h.p
                          .attr('data-work-decision', question.decision.option)
                          .class(styles.decision)
                          .children(`Decided ${question.decision.option} on ${question.decision.date} by ${question.decision.by}`),
                  ),
              ),
            )
        : [],
      h.dl.class(styles.facts).children(
        h.dt.children('Stage'),
        h.dd.attr('data-work-detail-stage', row.stage).children([row.stageText, stateWords[row.state]].filter(part => part !== '').join(' · ')),
        row.workstream === null ? [] : [h.dt.children('Workstream'), h.dd.children(row.workstream.title)],
        row.plan === null ? [] : [h.dt.children('Plan'), h.dd.children(row.plan.title)],
        h.dt.children('Project'),
        h.dd.children(nameOf(row.project)),
        h.dt.children('Threads'),
        h.dd.children(
          row.threads.length === 0
            ? 'None yet'
            : row.threads.map(thread =>
                h.div.key(thread.id).children(
                  h.button
                    .attr('type', 'button')
                    .attr('data-work-thread', thread.id)
                    .class(styles.linkButton)
                    .on('click', WorkMessage.OpenedThread({ threadId: thread.id }))
                    .children(thread.title),
                ),
              ),
        ),
        h.dt.children('Commits'),
        h.dd.children(
          row.commits.length === 0
            ? 'None yet'
            : row.commits.map(commit =>
                h.div
                  .key(commit.id)
                  .class(styles.commit)
                  .children(
                    h.button
                      .attr('type', 'button')
                      .attr('data-tip', `Copy ${commit.id}`)
                      .class(styles.linkButton)
                      .on('click', WorkMessage.ClickedCopy({ text: commit.id, what: 'commit id' }))
                      .children(commit.id.slice(0, 8)),
                    h.span.attr('data-work-on-trunk', String(commit.onTrunk)).children(commit.onTrunk ? 'on trunk' : 'not on trunk'),
                  ),
              ),
        ),
        h.dt.children('File'),
        h.dd.children(
          h.button
            .attr('type', 'button')
            .attr('data-tip', `Copy ${row.path}:${String(row.line)}`)
            .class(styles.linkButton)
            .on('click', WorkMessage.ClickedCopy({ text: `${row.path}:${String(row.line)}`, what: 'location' }))
            .children(`${row.path.split('/').at(-1) ?? row.path}:${String(row.line)}`),
        ),
      ),
    )
})

const toolbarView = WorkDef.fragment((h, model: WorkModel) => {
  const board = model.board
  const projects = board?.projects ?? []
  return h.div
    .attr('data-work-toolbar', '')
    .class(panelClasses.toolbar)
    .children(
      h.div.class(styles.views).children(
        PanelParts.segmented(h, {
          label: 'View',
          value: model.view,
          marker: 'data-work-view',
          options: [
            { value: 'list', label: 'List' },
            { value: 'board', label: 'Board' },
            { value: 'changelog', label: 'Changelog' },
          ],
          onPick: value => WorkMessage.Picked({ patch: { view: value } }),
        }),
      ),
      model.view === 'changelog'
        ? PanelParts.segmented(h, {
            label: 'Window',
            value: model.window,
            marker: 'data-work-window',
            options: [
              { value: '7d', label: '7 days' },
              { value: '30d', label: '30 days' },
              { value: '90d', label: '90 days' },
            ],
            onPick: value => WorkMessage.Picked({ patch: { window: value } }),
          })
        : [
            h.label.class(styles.searchBox).children(
              h.span.class(srOnly).children('Filter work'),
              h.input
                .attr('data-work-search', '')
                .attr('type', 'search')
                .attr('autocomplete', 'off')
                .attr('placeholder', 'Filter by title, workstream or plan')
                .class(panelClasses.search)
                .value(model.q)
                .on('input', ({ value }) => WorkMessage.Picked({ patch: { q: value } })),
            ),
            h.button
              .attr('type', 'button')
              .attr('data-work-needs-filter', '')
              .attr('aria-pressed', String(model.needs === 'yes'))
              .class(buttonClasses.secondarySm)
              .on('click', WorkMessage.Picked({ patch: { needs: model.needs === 'yes' ? '' : 'yes' } }))
              .children(`Needs you ${String(board?.counts.needsYou ?? 0)}`),
            SelectField(h, {
              key: 'stage',
              props: {
                id: 'work-stage',
                label: 'Stage',
                value: model.stage,
                options: [{ value: 'all', label: 'Every stage' }, ...BoardStage.literals.map(stage => ({ value: stage, label: stageWords[stage] }))],
              },
              onEmit: ({ value }) => WorkMessage.Picked({ patch: { stage: value } }),
            }),
            h.div.class(styles.hideOnPhone).children(
              SelectField(h, {
                key: 'kind',
                props: {
                  id: 'work-kind',
                  label: 'Kind',
                  value: model.kind,
                  options: [
                    { value: 'all', label: 'Items and asks' },
                    { value: 'item', label: 'Items' },
                    { value: 'ask', label: 'Asks' },
                  ],
                },
                onEmit: ({ value }) => WorkMessage.Picked({ patch: { kind: value } }),
              }),
            ),
          ],
      projects.length > 1
        ? SelectField(h, {
            key: 'project',
            props: {
              id: 'work-project',
              label: 'Project',
              value: model.project,
              options: [{ value: '', label: 'Every project' }, ...projects.map(project => ({ value: project.root, label: project.name }))],
            },
            onEmit: ({ value }) => WorkMessage.Picked({ patch: { project: value } }),
          })
        : [],
      model.thread === ''
        ? []
        : h.button
            .attr('type', 'button')
            .attr('data-work-thread-filter', model.thread)
            .attr('data-tip', 'Show every thread')
            .class(buttonClasses.secondarySm)
            .on('click', WorkMessage.Picked({ patch: { thread: '' } }))
            .children(`Thread: ${board?.rows.flatMap(row => row.threads).find(thread => thread.id === model.thread)?.title ?? 'this thread'} ×`),
    )
})

const bodyView = WorkDef.fragment((h, model: WorkModel) => {
  if (model.error !== '' && model.board === null)
    return PanelParts.error(h, {
      id: 'work-error',
      message: model.error,
      recovery: 'Check that jj can read the repository, then retry.',
      action: { label: 'Retry', onPress: WorkMessage.ClickedRefresh() },
    })
  if (!model.loaded || model.board === null) return PanelParts.loading(h, { label: 'Reading work', marker: 'data-work-loading' })
  if (model.view === 'changelog') return changelogView(h, model)
  if (model.board.rows.length === 0)
    return PanelParts.empty(h, {
      marker: 'data-work-empty',
      icon: panelIcons.list,
      title: 'No work items or asks yet',
      text: 'A checklist line with an id in a work file under plans/ shows here.',
    })
  const rows = visible(model.board.rows, model)
  if (rows.length === 0)
    return PanelParts.empty(h, {
      marker: 'data-work-filtered',
      icon: panelIcons.search,
      title: 'No work matches the filters',
      action: { label: 'Clear filters', onPress: WorkMessage.Picked({ patch: { q: '', stage: 'all', kind: 'all', needs: '', thread: '', project: '' } }) },
    })
  const multiProject = model.board.projects.length > 1
  const selected = model.board.rows.find(row => keyOf(row) === model.item)
  return h.div
    .class(styles.layout)
    .children(
      h.div
        .class(`${styles.main} ${selected === undefined ? '' : styles.hideOnPhone}`)
        .children(
          model.view === 'board'
            ? [boardView(h, model, rows), h.div.class(styles.phoneOnly).children(listView(h, model, rows, multiProject))]
            : listView(h, model, rows, multiProject),
        ),
      selected === undefined ? [] : detailView(h, model, selected),
    )
})

export const WorkNoDeps = WorkDef.make({
  init: $ =>
    $.set({ ...workUrl.defaults, board: null, now: 0, loaded: false, busy: true, error: '', notice: '', resolving: '', words: '' }).run(
      workUrl.load(values => WorkMessage.ReadUrl({ values })),
      ReadOpening.make({}),
    ),
  update: {
    ReadUrl: ($, { values }) => {
      const windowMoved = values.window !== $.model.window || !$.model.loaded
      const next = $.evolve({ ...values })
      return windowMoved ? next.evolve({ busy: true }).run(LoadBoard.make({ window: values.window })) : next
    },
    Opened: ($, { thread, item }) => {
      if (thread === '' && item === '') return $
      const values = { ...workUrlValues($.model), thread: thread === '' ? $.model.thread : thread, item: item === '' ? $.model.item : item }
      return $.evolve(values).run(workUrl.save(values))
    },
    Loaded: ($, { board, now }) => $.evolve({ board, now, loaded: true, busy: false, error: '' }),
    Failed: ($, { message }) => $.evolve({ busy: false, loaded: true, error: message }),
    Picked: ($, { patch }) => {
      const decoded = Schema.decodeUnknownOption(WorkUrlValues)({ ...workUrlValues($.model), ...patch })
      if (Option.isNone(decoded)) return $
      const values = decoded.value
      const next = $.evolve({ ...values }).run(workUrl.save(values))
      return values.window === $.model.window ? next : next.evolve({ busy: true }).run(LoadBoard.make({ window: values.window }))
    },
    ClickedRefresh: $ => $.evolve({ busy: true, error: '' }).run(LoadBoard.make({ window: $.model.window })),
    Selected: ($, { key }) => {
      const item = key === $.model.item ? '' : key
      return $.evolve({ item, resolving: '', words: '' }).run(workUrl.save({ ...workUrlValues($.model), item }))
    },
    ClosedDetail: $ => $.evolve({ item: '', resolving: '', words: '' }).run(workUrl.save({ ...workUrlValues($.model), item: '' })),
    OpenedThread: ($, { threadId }) => $.emit(IslandEvents.RunCommand({ command: 'thread.open', input: { threadId, newTab: true } })),
    ClickedCopy: ($, { text, what }) => $.run(CopyValue.make({ text, what })),
    Copied: ($, { what, ok }) => $.evolve({ notice: ok ? `Copied the ${what}.` : `Copy the ${what} by hand: the clipboard is not available here.` }),
    ClickedResolve: ($, { state }) => $.evolve({ resolving: state, words: '' }),
    TypedWords: ($, { value }) => $.evolve({ words: value }),
    CancelledResolve: $ => $.evolve({ resolving: '', words: '' }),
    ConfirmedResolve: $ => {
      const row = $.model.board?.rows.find(each => keyOf(each) === $.model.item)
      if (row === undefined || $.model.resolving === '' || $.model.words.trim() === '') return $
      return $.evolve({ busy: true }).run(ResolveAsk.make({ root: row.project, id: row.id, state: $.model.resolving, words: $.model.words.trim() }))
    },
    Resolved: ($, { state }) =>
      $.evolve({ resolving: '', words: '', notice: state === 'declined' ? 'Declined the ask.' : 'Closed the ask.' }).run(
        LoadBoard.make({ window: $.model.window }),
      ),
  },
  view: (h, model) =>
    h.section
      .attr('id', 'work-panel')
      .attr('data-panel-page', '')
      .attr('aria-busy', String(model.busy))
      .class(panelClasses.pageLane)
      .children(
        PanelParts.header(h, {
          title: 'Work',
          count: model.board === null || model.view === 'changelog' ? undefined : visible(model.board.rows, model).length,
          actions: [
            ...(model.view === 'changelog' && (model.board?.changelog.length ?? 0) > 0
              ? [
                  Button(h, {
                    props: { type: 'button' },
                    onPress: WorkMessage.ClickedCopy({ text: changelogMarkdown(model.board?.changelog ?? [], model.project), what: 'changelog' }),
                  })
                    .attr('data-work-action', 'copy-changelog')
                    .class(buttonClasses.secondarySm)
                    .children('Copy as Markdown'),
                ]
              : []),
            Button(h, { props: { type: 'button', disabled: model.busy }, onPress: WorkMessage.ClickedRefresh() })
              .attr('data-work-action', 'refresh')
              .class(buttonClasses.secondarySm)
              .children(model.busy && model.loaded ? 'Reading…' : 'Refresh'),
          ],
        }),
        h.div.class(model.item === '' ? '' : styles.hideOnPhone).children(toolbarView(h, model)),
        model.notice === '' ? [] : h.p.attr('role', 'status').attr('data-work-notice', '').class(panelClasses.notice).children(model.notice),
        model.error !== '' && model.board !== null ? h.p.attr('role', 'alert').class(panelClasses.notice).children(model.error) : [],
        bodyView(h, model),
      ),
  subscriptions: () => [Subscription.make('workUrl', workUrl.changes.pipe(Stream.map(values => WorkMessage.ReadUrl({ values }))))],
})

const workUrlValues = (model: WorkModel): WorkUrl => ({
  view: model.view,
  q: model.q,
  stage: model.stage,
  project: model.project,
  kind: model.kind,
  needs: model.needs,
  thread: model.thread,
  item: model.item,
  window: model.window,
})

/** How the panel reads its answer: the rows the filters keep, the changelog by week, and the Markdown Copy writes. */
export class WorkRows {
  static readonly visible = visible
  static readonly changelogDays = changelogDays
  static readonly changelogMarkdown = changelogMarkdown
  static readonly keyOf = keyOf
}

export const WorkEvents = IslandEvents

export const Work = WorkNoDeps.pipe(Component.provide([ReadOpening.layer, LoadBoard.layer, ResolveAsk.layer, CopyValue.layer], { local: true }))

export default { component: Work, events: WorkEvents } satisfies IslandModule
