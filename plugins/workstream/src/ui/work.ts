import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html, HtmlCommand } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { TextKit } from '@maocode/runtime-contracts/text'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { copyText } from '@maocode/web-plugin/clipboard'
import { classes, phoneTargets, srOnly, truncate } from '@maocode/web-plugin/design'
import { closeButton, dialogClasses } from '@maocode/web-plugin/dialog-chrome'
import { iconMasks } from '@maocode/web-plugin/icons'
import { describeError } from '@maocode/web-plugin/errors'
import { PanelParts, panelClasses, panelIcons } from '@maocode/web-plugin/panel'
import { SelectField } from '@maocode/web-plugin/select-field'
import { PanelUrl } from '@maocode/web-plugin/url-state'
import { Clock, Effect, Option, Schema, Stream } from 'effect'
import { type BoardRow, BoardStage, BoardView, workstreamAsksClose, workstreamBoard } from '../contracts.ts'

/**
 * The Workstreams panel (owner 2026-12-07; redesigned 2026-12-08, docs/research/workstream-panel-2026-12-08.md): every
 * work item and ask of every project by where it is on its way to the main line.
 *
 * - List (default): Linear's list grouped by stage (36 px rows, a quiet band per stage with its count), each row the
 *   stage's glyph, the clean title, then its plan (or workstream) in its own muted column right beside the title (council
 *   round 8: the label sat ~600 px away on the right), its threads and commits as small icons, its queue place and
 *   "You" right after it, and one right column that every row carries: its age when any date is known (a commit, what the
 *   person owes, a missed handoff), otherwise the line's place in its plan (`#12 in plan`), so that column is never blank
 *   in the 143-row queue. The author's own `Not started` / `In flight` is never repeated here: it stages the row.
 * - Board: Linear's and Plane's board, one column per stage, cards whose height follows their title (one or two lines,
 *   clamped) so a short card never ends on a blank foot, that scroll inside their column, an empty lane folded to a
 *   narrow header strip with its count, each column's `+N` footer outside that scroll so it never covers a card, and a
 *   fade where the right edge cuts a lane. A card's state (`decided`, `answered`) is a dot and a word, not a tag.
 * - Changelog: the landed `Changelog:` lines by day, then project.
 *
 * A row opens a docked side sheet at the panel's right edge, full height: the list keeps its scroll and gives the sheet
 * its width, so a long title ellipsizes before the sheet's edge instead of running under it. The sheet has a property grid
 * that keeps only what has a value (Stage, Threads, Commits, Age, File, and Plan only when the page header does not name
 * it), the ledger line's own words as prose under it (Plane's description block), the row's words in the header (Copy id,
 * Open in thread), up to three related rows of the same plan or file, and an ask's Close and Decline in its header. A
 * narrow pane or a phone gives the sheet the whole body. j/k move, Enter opens, Esc closes (Linear), and an open sheet
 * follows the caret.
 * The page is the shared document column, so the shell's width handle draws beside it.
 *
 * Every read is one `workstream.board` call; every filter is the panel's own URL state, so two panels keep their own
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
  /** The panel's own params (`thread`, `item`): what the thread's card opened it on. */
  Opened: { thread: Schema.String, item: Schema.String },
  Failed: { message: Schema.String },
  ReadUrl: { values: WorkUrlValues },
  Picked: { patch: Schema.Record(Schema.String, Schema.String) },
  ClickedRefresh: {},
  Selected: { key: Schema.String },
  /** A row took the focus (Tab or a click): j/k go on from it. */
  FocusedRow: { key: Schema.String },
  /** A key the panel answers (j, k, the arrows, Enter, Escape), outside a text field. */
  Keyed: { key: Schema.String },
  /** Show every row of one stage. */
  Expanded: { stage: BoardStage },
  /** Fold or unfold one stage's group in the list, from its header. */
  Collapsed: { stage: BoardStage },
  /** Open or close the phone's Filters sheet. */
  ToggledFilters: {},
  Focused: {},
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
  /** The row j/k stand on (Linear's caret); transient, so it stays out of the URL. */
  caret: Schema.String,
  /** The stages whose every row is drawn; the others draw their first `groupCap` (Plane's Load more). Transient. */
  expanded: Schema.Array(BoardStage),
  /** The list's folded groups, from their headers. Transient. */
  collapsed: Schema.Array(BoardStage),
  /** The phone's Filters sheet is open. Transient. */
  filtersOpen: Schema.Boolean,
  /** The close or decline being worded for the selected ask, `''` when none. */
  resolving: Schema.Literals(['', 'closed-by-owner', 'declined']),
  words: Schema.String,
})
type WorkModel = typeof WorkModel.Type

const WorkDef = Html.component({ name: 'Workstreams', model: WorkModel, message: WorkMessage, events: IslandEvents })

const stageWords = {
  queued: 'Queued',
  'in-progress': 'In progress',
  built: 'Built',
  landed: 'Landed',
  closed: 'Closed',
} as const satisfies Record<BoardStage, string>

/** The line's own state in a word, said in a row only when the stage has not already said it. */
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

/** The row's own state, said where it adds to the stage (an ask answered, an item ticked without a trailer). */
const stalledWords = {
  'answered-not-built': 'answered, not built',
  'built-not-landed': 'built, not landed',
  'landed-not-closed': 'landed, not closed',
} as const

/** What a row says beside its glyph: its state when that adds to the stage; `''` for a plain row. */
const statusWord = (row: BoardRow) => stateWords[row.state]

/** What a screen reader hears for a row: its stage, then the state only when the stage has not already said it. */
const statusOf = (row: BoardRow) => (statusWord(row) === '' ? stageWords[row.stage] : `${stageWords[row.stage]}, ${statusWord(row)}`)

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

/** A stage draws this many rows until the person asks for the rest, then a `Show N more` row (council round 10). */
const groupCap = 20

/** One stage's drawn rows: all when expanded or short, else its first cap, stretched to reach the open row. */
const drawnIn = (input: { readonly rows: ReadonlyArray<BoardRow>; readonly expanded: boolean; readonly item: string }) => {
  const cap = groupCap
  if (input.expanded || input.rows.length <= cap) return input.rows
  const open = input.rows.findIndex(row => keyOf(row) === input.item)
  return input.rows.slice(0, Math.max(cap, open + 1))
}

/** The rows as drawn, top to bottom: stage by stage, the board's order within one. What j/k walk. */
const drawnOrder = (
  rows: ReadonlyArray<BoardRow>,
  view: { readonly expanded: ReadonlyArray<BoardStage>; readonly item: string; readonly collapsed?: ReadonlyArray<BoardStage> },
) =>
  BoardStage.literals.flatMap(stage =>
    (view.collapsed ?? []).includes(stage)
      ? []
      : drawnIn({ rows: rows.filter(row => row.stage === stage), expanded: view.expanded.includes(stage), item: view.item }),
  )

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

const focusRing = { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-2px' } as const

/** Everything one list row is, except its column widths. */
const rowFrame = {
  boxSizing: 'border-box',
  display: 'grid',
  alignItems: 'center',
  columnGap: 1.5,
  width: '100%',
  minWidth: 0,
  minHeight: '36px',
  paddingInline: 2,
  border: 'none',
  borderBottomWidth: '1px',
  borderBottomStyle: 'solid',
  borderBottomColor: 'border',
  backgroundColor: 'transparent',
  color: 'fg',
  font: 'inherit',
  fontSize: 'sm',
  textAlign: 'start',
  cursor: 'pointer',
  _hover: { backgroundColor: 'bg-hover' },
  _focusVisible: focusRing,
  '&[data-caret="true"]': { backgroundColor: 'bg-hover' },
  '&[aria-current="true"]': { backgroundColor: 'bg-active', $raw: { boxShadow: 'inset 2px 0 0 var(--mao-color-accent)' } },
  // A narrow pane or a phone: the glyph, then the title over a line of its status and plan (Linear's mobile rows).
  paneCompact: { gridTemplateColumns: '14px minmax(0, 1fr) auto', alignItems: 'start', paddingInline: 1.5, paddingBlock: 1 },
  phone: { gridTemplateColumns: '14px minmax(0, 1fr) auto', alignItems: 'start', minHeight: '44px', paddingInline: 1.5, paddingBlock: 1 },
} as const

const styles = {
  /** The page fills its pane: the header and toolbar stay, the list scrolls inside the body. */
  fill: css.class({ height: '100%', minHeight: 0, overflow: 'hidden' }),
  /** The scrolling area and the peek's frame: the peek floats in it, so it never moves the list. */
  body: css.class({
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    flex: '1 1 auto',
    minHeight: 0,
    minWidth: 0,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    overflow: 'hidden',
    phone: { borderWidth: 0, borderRadius: 0, backgroundColor: 'transparent' },
  }),
  scroller: css.class({ flex: '1 1 auto', minHeight: 0, minWidth: 0, overflowY: 'auto', overscrollBehavior: 'contain' }),
  /** The list under an open sheet gives the sheet its width back: rows end at its left edge, so a title ellipsizes right there. */
  underSheet: css.class({
    $raw: { paddingInlineEnd: 'min(460px, max(360px, 40%))' },
    paneCompact: { $raw: { paddingInlineEnd: '0px' } },
    phone: { $raw: { paddingInlineEnd: '0px' } },
  }),
  searchBox: css.class({
    display: 'flex',
    flex: '1 1 200px',
    minWidth: 0,
    maxWidth: '320px',
    // As tall as the view switch beside it: its 44 px segments sit in a 2 px track on a phone.
    '& > input': { maxWidth: 'none', phone: { height: '48px' } },
    // A phone: the Filter field and the Filters button share the one row.
    phone: { maxWidth: 'none', flex: '1 1 160px' },
  }),
  /** The phone's Filters button: as tall as the Filter field beside it. */
  filtersButton: css.class({ display: 'none', phone: { display: 'inline-flex', alignItems: 'center', gap: 0.75, height: '48px', flex: 'none' } }),
  /** On a desktop the filters sit in the toolbar's own row; on a phone they wait behind the Filters button. */
  filtersClosed: css.class({ display: 'contents', phone: { display: 'none' } }),
  /** The Filters sheet's controls: one per line, full width, in thumb reach. */
  filtersBody: css.class({ display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 1.5, '& > *': { width: '100%' } }),
  group: css.class({ margin: 0, padding: 0, listStyle: 'none' }),
  /** Air between groups (council round 11): the next stage's header starts 12 px under the last row. */
  groupSection: css.class({ '&:not(:first-child)': { marginTop: 1.5 } }),
  /**
   * A light group header (council round 9): sticky over its rows on the list's own surface, the stage's glyph, its name
   * and its count, with no filled band behind them.
   */
  groupHead: css.class({
    position: 'sticky',
    top: 0,
    zIndex: 1,
    display: 'flex',
    alignItems: 'center',
    minHeight: '40px',
    margin: 0,
    paddingInline: 1,
    paddingTop: 1,
    backgroundColor: 'bg-raised',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    fontSize: 'xs',
    fontWeight: 'medium',
    color: 'fg-muted',
    phone: { paddingInline: 1.5, backgroundColor: 'bg' },
  }),
  /** The header's whole line folds its group: Linear's group header, with the chevron showing on hover. */
  groupToggle: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '28px',
    paddingInline: 1,
    border: 'none',
    borderRadius: 'sm',
    background: 'none',
    color: 'inherit',
    font: 'inherit',
    cursor: 'pointer',
    _hover: { color: 'fg' },
    _focusVisible: focusRing,
    '&:hover > [data-work-chevron]': { opacity: 1 },
    '&:focus-visible > [data-work-chevron]': { opacity: 1 },
    '&[aria-expanded="false"] > [data-work-chevron]': { opacity: 1, transform: 'rotate(-90deg)' },
    phone: { minHeight: '44px' },
  }),
  groupChevron: css.class({ width: '12px', height: '12px', opacity: 0 }),
  groupCount: css.class({ color: 'fg-subtle', fontWeight: 'normal', fontVariantNumeric: 'tabular-nums' }),
  /**
   * One row: id, the stage's glyph, the title, then the meta packed against the right edge in fixed-width cells (council
   * round 9): a field the row lacks is not drawn, so the rest closes up instead of leaving a dead band beside the title.
   */
  row: css.class({
    ...rowFrame,
    gridTemplateColumns: '60px auto minmax(0, 1fr) auto',
  }),
  /** The mono id stays quiet so the title leads the row. */
  rowId: css.class({
    color: 'fg-subtle',
    opacity: 0.7,
    fontFamily: 'mono',
    fontSize: '2xs',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
    paneCompact: { display: 'none' },
    phone: { display: 'none' },
  }),
  /** The stage's glyph, alone: the stage band names the stage, so no row repeats an author's word beside it. */
  status: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.75,
    justifySelf: 'start',
    minWidth: 0,
    color: 'fg-muted',
    fontSize: 'xs',
    paneCompact: { display: 'none' },
    phone: { display: 'none' },
  }),
  /** A narrow pane or a phone keeps the glyph alone in the first column. */
  compactGlyph: css.class({ display: 'none', paneCompact: { display: 'inline-flex', marginTop: 0.5 }, phone: { display: 'inline-flex', marginTop: 0.5 } }),
  title: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0 }),
  titleLine: css.class({ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }),
  titleText: css.class({
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontWeight: 'medium',
    // A phone wraps a long title to two lines rather than cutting it (Linear's mobile list).
    paneCompact: { whiteSpace: 'normal', display: '-webkit-box', $raw: { WebkitLineClamp: '2', WebkitBoxOrient: 'vertical' } },
    phone: { whiteSpace: 'normal', display: '-webkit-box', $raw: { WebkitLineClamp: '2', WebkitBoxOrient: 'vertical' } },
  }),
  more: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    width: '100%',
    minHeight: '36px',
    paddingInline: 2,
    border: 'none',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    background: 'none',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _focusVisible: focusRing,
    phone: { minHeight: '44px', paddingInline: 1.5 },
  }),
  /** A lane's `Show N more`, after its last card in the cards' own flow: the rest is one click without covering a card. */
  laneMore: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    flex: 'none',
    width: '100%',
    minHeight: '32px',
    border: 'none',
    borderRadius: 'md',
    background: 'none',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _focusVisible: focusRing,
    phone: { minHeight: '44px' },
  }),
  /**
   * The row's meta: one right-aligned cluster in the row's last track on a desktop; one wrapped muted line under the title
   * on a phone, as Linear's mobile row.
   */
  metaCell: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 1.5,
    minWidth: 0,
    paneCompact: {
      $raw: { gridColumn: '2 / 4', gridRow: '2' },
      display: 'flex',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 1,
      paddingBlock: 0.25,
    },
    phone: {
      $raw: { gridColumn: '2 / 4', gridRow: '2' },
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'flex-start',
      flexWrap: 'wrap',
      gap: 0.5,
      paddingBlock: 0.25,
    },
  }),
  /** A column's cell a row has no value for: blank space on a desktop so the column lines up, nothing on a phone's meta line. */
  emptyCell: css.class({ paneCompact: { display: 'none' }, phone: { display: 'none' } }),
  cellQueue: css.class({
    display: 'inline-flex',
    justifyContent: 'flex-end',
    flex: 'none',
    width: '76px',
    paneCompact: { display: 'none' },
    phone: { display: 'none' },
  }),
  /** The owner's cell: the thread's mark and its name, one fixed width so the column lines up down a group. */
  cellOwner: css.class({
    display: 'inline-flex',
    justifyContent: 'flex-start',
    flex: 'none',
    width: '128px',
    minWidth: 0,
    paneCompact: { width: 'auto', maxWidth: '50%' },
    phone: { width: 'auto', maxWidth: '50%' },
  }),
  /** Under an open sheet the owner keeps its mark alone. */
  cellOwnerNarrow: css.class({ display: 'inline-flex', justifyContent: 'center', flex: 'none', width: '24px' }),
  owner: css.class({ display: 'inline-flex', alignItems: 'center', gap: 0.75, minWidth: 0, color: 'fg-muted', fontSize: 'xs' }),
  ownerName: css.class({ minWidth: 0 }),
  /** A thread's mark: its initial in an 18 px disc on the quiet ramp (no identity hue ships yet). */
  avatar: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flex: 'none',
    width: '18px',
    height: '18px',
    borderRadius: 'full',
    backgroundColor: 'bg-muted',
    color: 'fg-muted',
    fontSize: '2xs',
    fontWeight: 'medium',
    lineHeight: 'none',
  }),
  /** The kind and state chip before a title and on a card: small, never wrapping. */
  kindChip: css.class({ flex: 'none', whiteSpace: 'nowrap' }),
  /** A card's owner slot, fixed in its top-right corner on every card, blank when nobody holds it. */
  cardOwner: css.class({ display: 'inline-flex', flex: 'none', width: '18px', height: '18px', marginInlineStart: 'auto' }),
  /** The source's words fill their cell, so the label's box is the column's. */
  sourceText: css.class({ flex: '1 1 auto', minWidth: 0 }),
  /** The row's source: the plan (or workstream) it comes from, in a fixed cell on a desktop so the labels form a column. */
  source: css.class({
    display: 'inline-flex',
    flex: 'none',
    width: '120px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    color: 'fg-subtle',
    fontSize: 'xs',
    paneCompact: { width: 'auto', maxWidth: '60%' },
    phone: { width: 'auto', maxWidth: '60%' },
  }),
  /** The `·` between the plan and its position: only on the phone's one muted meta line (`Asks · #4 in plan`). */
  metaDot: css.class({ display: 'none', color: 'fg-subtle', fontSize: 'xs', paneCompact: { display: 'inline' }, phone: { display: 'inline' } }),
  /** The threads and commits on a row, as small icons and their counts; a count of 0 draws nothing at all. */
  activity: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 1,
    flex: 'none',
    color: 'fg-subtle',
    fontSize: 'xs',
    paneCompact: { display: 'none' },
    phone: { display: 'none' },
  }),
  activityCount: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  }),
  fieldGlyph: css.class({ width: '12px', height: '12px' }),
  queue: css.class({
    color: 'fg-muted',
    fontSize: 'xs',
    whiteSpace: 'nowrap',
    paneCompact: { display: 'none' },
    phone: { display: 'none' },
  }),
  /** The row's last cell, its age or else its place in the plan: one fixed width on a desktop, so the column lines up. */
  when: css.class({
    flex: 'none',
    width: '84px',
    color: 'fg-subtle',
    fontSize: 'xs',
    fontVariantNumeric: 'tabular-nums',
    textAlign: 'end',
    whiteSpace: 'nowrap',
    paneCompact: { width: 'auto', textAlign: 'start' },
    phone: { width: 'auto', textAlign: 'start' },
  }),
  /** The same cell on a card: left-aligned in the card's foot, never floating at a fixed width. */
  cardWhen: css.class({ flex: 'none', color: 'fg-subtle', fontSize: 'xs', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }),
  you: css.class({ flex: 'none', fontSize: 'xs', fontWeight: 'medium' }),
  /** Linear's board: one column per stage, each scrolling its own cards; the board scrolls sideways past five. */
  board: css.class({
    display: 'flex',
    gap: 1,
    height: '100%',
    minHeight: 0,
    padding: 1,
    boxSizing: 'border-box',
    overflowX: 'auto',
    // A phone snaps one lane to the viewport at a time, so a card's state (`decided`) is never cut at the edge.
    phone: { $raw: { scrollSnapType: 'x mandatory', scrollPaddingInline: '8px' } },
  }),
  /**
   * The board's frame: the sideways scroll, and a mask over the last 24 px of the visible box (not of the scrolled
   * content), so the lane the right edge cuts visibly fades out on every theme instead of ending as a clipped card.
   */
  boardFrame: css.class({
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    flex: '1 1 auto',
    minHeight: 0,
    minWidth: 0,
    $raw: {
      maskImage: 'linear-gradient(to right, #000 calc(100% - 24px), transparent)',
      WebkitMaskImage: 'linear-gradient(to right, #000 calc(100% - 24px), transparent)',
    },
  }),
  /** A lane cut by the right edge fades out over 24 px, the same on a desktop and a phone: more board, not a clipped card. */
  boardFade: css.class({
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    zIndex: 2,
    width: '24px',
    pointerEvents: 'none',
    $raw: { backgroundImage: 'linear-gradient(to right, transparent, var(--mao-color-bg-raised))' },
  }),
  column: css.class({
    display: 'flex',
    flexDirection: 'column',
    flex: '1 1 200px',
    // Five lanes fit the panel's ~930 px body (four filled lanes and a collapsed one); a narrower pane or a phone
    // scrolls sideways instead of squeezing a card.
    minWidth: '200px',
    minHeight: 0,
    borderRadius: 'md',
    backgroundColor: 'bg-sidebar',
    phone: { flex: '0 0 calc(100% - 32px)', minWidth: 0, $raw: { scrollSnapAlign: 'start' } },
  }),
  columnHead: css.class({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 0.25,
    flex: 'none',
    paddingBlock: 1,
    paddingInline: 1.5,
    margin: 0,
    fontSize: 'md',
    fontWeight: 'medium',
  }),
  columnTitle: css.class({ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }),
  /**
   * An empty lane collapses to a narrow strip: its glyph, its count and its name read vertically, instead of a tall empty
   * column with a full header (council round 7). The name comes before the count in the DOM and after it on screen.
   */
  columnEmpty: css.class({
    display: 'flex',
    flex: '0 0 56px',
    minWidth: '56px',
    minHeight: 0,
    alignItems: 'center',
    paddingBlock: 1,
    borderRadius: 'md',
    backgroundColor: 'bg-sidebar',
  }),
  columnEmptyHead: css.class({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 1,
    margin: 0,
    color: 'fg-subtle',
    fontSize: 'xs',
    fontWeight: 'normal',
  }),
  columnEmptyCount: css.class({ order: 1, color: 'fg-muted', fontVariantNumeric: 'tabular-nums' }),
  columnEmptyName: css.class({ order: 2, $raw: { writingMode: 'vertical-rl', textOrientation: 'mixed' } }),
  /** What the lane waits on, under its name: GitHub's board description. */
  columnWaits: css.class({ color: 'fg-subtle', fontSize: 'xs', fontWeight: 'normal' }),
  columnCards: css.class({
    display: 'flex',
    flexDirection: 'column',
    flex: '1 1 auto',
    gap: 0.75,
    minHeight: 0,
    overflowY: 'auto',
    paddingInline: 0.75,
    paddingBottom: 0.75,
  }),
  /** Plane's and Linear's card: two lines of title at most, then the status and what it waits on; the plan under it. */
  card: css.class({
    display: 'flex',
    flexDirection: 'column',
    flex: 'none',
    gap: 0.75,
    boxSizing: 'border-box',
    width: '100%',
    padding: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    // Its own title decides the height inside one clamp (council round 8): a short card never ends on a blank foot.
    maxHeight: '112px',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'start',
    cursor: 'pointer',
    _hover: { borderColor: 'border-strong' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '1px' },
    '&[data-caret="true"]': { borderColor: 'border-strong' },
    '&[aria-current="true"]': { borderColor: 'accent' },
    overflow: 'hidden',
  }),
  /** Two lines are the most a card's title takes, so a long title never pushes the foot out of the clamp. */
  cardTitle: css.class({
    display: '-webkit-box',
    overflow: 'hidden',
    lineHeight: 'snug',
    $raw: { WebkitLineClamp: '2', WebkitBoxOrient: 'vertical', overflowWrap: 'anywhere' },
  }),
  /** The card's top line: its id, which truncates, and its state, which never collides with it. */
  cardTop: css.class({ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0, minHeight: '18px' }),
  /** The card's foot: one left-aligned line under the title on every card, holding only the marks the card has. */
  cardMeta: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-start',
    flexWrap: 'nowrap',
    overflow: 'hidden',
    minHeight: '16px',
    gap: 1.25,
    color: 'fg-subtle',
    fontSize: 'xs',
    minWidth: 0,
  }),
  cardId: css.class({
    display: 'block',
    flex: '0 1 auto',
    minWidth: 0,
    color: 'fg-subtle',
    fontFamily: 'mono',
    fontSize: 'xs',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  }),
  /**
   * The item's sheet: docked to the right edge of the body at full height, as Linear's peek and GitHub's issue pane, so the
   * list keeps its width and a long item never clips the rows under it. A narrow pane or a phone gives the sheet the whole
   * body.
   */
  peek: css.class({
    position: 'absolute',
    top: 0,
    right: 0,
    zIndex: 3,
    // On a desktop the sheet ends at its content (council round 10), up to the body's height; a phone keeps it whole.
    maxHeight: '100%',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    borderBottomLeftRadius: 'md',
    $raw: { boxShadow: '0 8px 24px -12px rgb(0 0 0 / 0.25)' },
    display: 'flex',
    flexDirection: 'column',
    width: 'min(460px, max(360px, 40%))',
    minWidth: 0,
    overflow: 'hidden',
    borderLeftWidth: '1px',
    borderLeftStyle: 'solid',
    borderLeftColor: 'border',
    backgroundColor: 'bg-raised',
    paneCompact: { left: 0, bottom: 0, width: 'auto', borderLeftWidth: 0, borderBottomWidth: 0, borderBottomLeftRadius: 0, $raw: { boxShadow: 'none' } },
    phone: { left: 0, bottom: 0, width: 'auto', borderLeftWidth: 0, borderBottomWidth: 0, borderBottomLeftRadius: 0, $raw: { boxShadow: 'none' } },
  }),
  /** The peek's title bar: fixed at the top, the body scrolls under it. */
  peekBar: css.class({
    flex: 'none',
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '44px',
    paddingInline: 2,
    backgroundColor: 'bg-raised',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    phone: { paddingInline: 1.5 },
  }),
  peekStage: css.class({ display: 'inline-flex', alignItems: 'center', gap: 0.75, flex: '1 1 auto', minWidth: 0, fontSize: 'sm', color: 'fg-muted' }),
  /** The scrolling middle: on a phone the footer stays at the bottom without scrolling away. */
  peekBody: css.class({
    display: 'flex',
    flexDirection: 'column',
    flex: '1 1 auto',
    gap: 2,
    minHeight: 0,
    padding: 2.5,
    minWidth: 0,
    overflowY: 'auto',
    phone: { padding: 1.5 },
  }),
  peekId: css.class({
    minWidth: 0,
    margin: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontFamily: 'mono',
    fontSize: 'xs',
    color: 'fg-subtle',
  }),
  peekTitle: css.class({ margin: 0, fontSize: 'lg', fontWeight: 'semibold', lineHeight: 'snug', overflowWrap: 'anywhere' }),
  peekHead: css.class({ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }),
  closeX: css.class({ phone: { display: 'none' } }),
  copyId: css.class({ flex: 'none', marginInlineStart: 'auto' }),
  barActions: css.class({ display: 'inline-flex', alignItems: 'center', gap: 1, flex: 'none', phone: { display: 'none' } }),
  /** The sheet's footer: the person's verbs in words, the primary first; on a phone it stays in thumb reach. */
  peekFooter: css.class({
    display: 'flex',
    flex: 'none',
    gap: 1,
    paddingInline: 2.5,
    paddingBlock: 1.25,
    backgroundColor: 'bg-raised',
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    phone: { paddingInline: 1.5 },
  }),
  linkMono: css.class({ fontFamily: 'mono' }),
  /**
   * A Related row (council round 9): one hoverable row with the stage's glyph, the item's title (two lines at most), its
   * stage on the right of the same line, then the way into its thread when it has one.
   */
  relatedRow: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '32px',
    paddingInline: 1,
    marginInline: -1,
    borderRadius: 'sm',
    _hover: { backgroundColor: 'bg-hover' },
    phone: { minHeight: '44px' },
  }),
  relatedOpen: css.class({
    display: 'flex',
    alignItems: 'center',
    flex: '1 1 auto',
    gap: 0.75,
    minWidth: 0,
    minHeight: '32px',
    padding: 0,
    border: 'none',
    background: 'none',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'start',
    cursor: 'pointer',
    _focusVisible: focusRing,
    phone: { minHeight: '44px' },
  }),
  relatedGlyph: css.class({ flex: 'none', width: '12px', height: '12px' }),
  relatedId: css.class({ flex: 'none', width: '64px', color: 'fg-subtle', fontFamily: 'mono', fontSize: '2xs', whiteSpace: 'nowrap' }),
  relatedTitle: css.class({ flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  relatedStage: css.class({ flex: 'none', color: 'fg-subtle', fontSize: 'xs', whiteSpace: 'nowrap' }),
  back: css.class({ display: 'none', phone: { display: 'inline-flex' } }),
  backGlyph: css.class({ width: '16px', height: '16px' }),
  /** The sheet's labelled properties: small label/value pairs in a wrapping row, each value one line with its whole text in a tip. */
  props: css.class({
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(96px, 1fr))',
    gap: 1.5,
    margin: 0,
    minWidth: 0,
  }),
  prop: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0 }),
  propLabel: css.class({ color: 'fg-subtle', fontSize: 'xs' }),
  propValue: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 0.75,
    minWidth: 0,
    margin: 0,
    overflow: 'hidden',
    whiteSpace: 'nowrap',
    color: 'fg',
    fontSize: 'sm',
  }),
  /** Previous and next in the sheet's bar. */
  stepper: css.class({ display: 'inline-flex', alignItems: 'center', gap: 0.25, flex: 'none' }),
  chevronUp: css.class({ transform: 'rotate(180deg)' }),
  /** The footer's verbs share its width: full-width targets, Close ask first. */
  footerButton: css.class({ flex: '1 1 0', minWidth: 0, justifyContent: 'center' }),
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
  peekSection: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    minWidth: 0,
    paddingTop: 1.5,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
  }),
  /** The sheet's description: the ledger line's own words, prose under the property grid (Plane's description block). */
  note: css.class({ margin: 0, fontSize: 'sm', lineHeight: 'base', color: 'fg-muted', overflowWrap: 'anywhere' }),
  phoneRefresh: css.class({ display: 'none', phone: { display: 'inline-flex' } }),
  peekSectionTitle: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'medium', color: 'fg' }),
  peekList: css.class({ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column' }),
  linkRow: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    width: '100%',
    minHeight: '32px',
    paddingInline: 1,
    marginInline: -1,
    border: 'none',
    borderRadius: 'sm',
    background: 'none',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'start',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: focusRing,
    phone: { minHeight: '44px' },
  }),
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
  mono: css.class({ fontFamily: 'mono', fontSize: 'xs' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
  words: css.class({ display: 'flex', flexDirection: 'column', gap: 1 }),
  changelog: css.class({ display: 'flex', flexDirection: 'column', gap: 2, padding: 2, phone: { padding: 1.5 } }),
  week: css.class({ display: 'flex', flexDirection: 'column', gap: 1 }),
  projectHead: css.class({ margin: 0, fontSize: 'xs', fontWeight: 'medium', color: 'fg-subtle' }),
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
  views: css.class({ display: 'flex', order: -1 }),
}

const rowRef = (key: string) => Html.ref(`WorkRow-${key}`, 'button')

const ageOf = (model: Pick<WorkModel, 'now'>, at: number | null) => (at === null ? '' : TextKit.age({ now: model.now, at, style: 'row' }))

/** The row's own date: its newest commit, else what the person owes or the handoff that stalled. Never invented. */ const rowDate = (row: BoardRow) => {
  const newest = row.commits.reduce<number | null>((at, commit) => (commit.at === null ? at : at === null ? commit.at : Math.max(at, commit.at)), null)
  if (newest !== null) return { at: newest, waiting: false }
  if (row.attention !== null && row.attention.since !== null) return { at: row.attention.since, waiting: true }
  if (row.stalled !== null) return { at: row.stalled.since, waiting: true }
  return null
}

/** The plan (or workstream, else the file) a row comes from: every row has one. */
const sourceTitle = (row: BoardRow) => row.plan?.title ?? row.workstream?.title ?? row.path.split('/').at(-1) ?? row.path

/** Its short name: the words before the first comma, clipped, so `Open work ledger, 2026-12-07` reads `Open work ledger`. */
const sourceName = (row: BoardRow) => TextKit.clip({ text: (sourceTitle(row).split(', ')[0] ?? sourceTitle(row)).trim(), max: 24 })

/**
 * The plan or workstream most visible rows share, when it covers more than half of them: the page header names it once and
 * the rows leave it out, so the meta column carries only what differs per row (council round 6). A row from another plan
 * keeps its own name, because that is the signal telling it apart.
 */
const sharedSource = (rows: ReadonlyArray<BoardRow>): string | null => {
  if (rows.length === 0) return null
  const counts = new Map<string, number>()
  for (const row of rows) counts.set(sourceTitle(row), (counts.get(sourceTitle(row)) ?? 0) + 1)
  let best: string | null = null
  let bestCount = 0
  for (const [title, count] of counts) {
    if (count > bestCount) {
      best = title
      bestCount = count
    }
  }
  return best !== null && bestCount * 2 > rows.length ? best : null
}

/** The note without the title the sheet already shows above it; empty when it only repeats that title (council round 6). */
const sheetNote = (row: Pick<BoardRow, 'title' | 'note'>): string => {
  const note = row.note.trim()
  if (note === '' || note === row.title) return ''
  if (!note.startsWith(row.title)) return note
  return note
    .slice(row.title.length)
    .replace(/^[\s:;,—–-]+/u, '')
    .trim()
}

/**
 * The rows of the same plan (else the same file) around one row, the nearest three by line: the sheet's Related block, so
 * an item never sits over an empty half with nothing else of its plan in reach (council round 7).
 */
const relatedOf = (rows: ReadonlyArray<BoardRow>, row: BoardRow, max = 3): ReadonlyArray<BoardRow> => {
  const groupKey = (each: BoardRow) => each.plan?.id ?? each.path
  return rows
    .filter(each => each.key !== row.key && groupKey(each) === groupKey(row))
    .toSorted((left, right) => Math.abs(left.line - row.line) - Math.abs(right.line - row.line) || left.line - right.line)
    .slice(0, max)
    .toSorted((left, right) => left.line - right.line)
}

/**
 * The row's place in the order its own plan (else its ledger file) lists it, 1 first: what fills a queued row's right
 * column when no date exists, instead of guessing one (never invented: it is a position, not a time).
 */
const placeOf = (rows: ReadonlyArray<BoardRow>, row: BoardRow): { readonly position: number; readonly label: string } | null => {
  const groupKey = (each: BoardRow) => each.plan?.id ?? each.path
  const group = rows.filter(each => groupKey(each) === groupKey(row)).toSorted((left, right) => left.line - right.line || (left.id < right.id ? -1 : 1))
  const position = group.findIndex(each => each.key === row.key) + 1
  if (position === 0) return null
  const label = row.plan === null ? TextKit.clip({ text: row.workstream?.title ?? nameOf(row.path), max: 16 }) : 'plan'
  return { position, label }
}

/** One labelled property of the sheet, drawn only when it has a value (council round 6). */
interface SheetFact {
  readonly key: 'stage' | 'owner' | 'age' | 'source' | 'file'
  readonly label: string
  readonly value: string
  readonly tip?: string | undefined
  /** The text Copy puts on the clipboard, when the value is a copyable location. */
  readonly copy?: string | undefined
}

/**
 * The sheet's labelled properties that have a value (council round 11: Stage, Owner, Age, Source, File as small
 * label/value pairs under the title); an empty one draws nothing, so the row reads dense instead of half dashed.
 */
const sheetFacts = (row: BoardRow, model: Pick<WorkModel, 'now'>): ReadonlyArray<SheetFact> => {
  const date = rowDate(row)
  const owner = ownerOf(row)
  const file = `${row.path.split('/').at(-1) ?? row.path}:${String(row.line)}`
  return [
    { key: 'stage', label: 'Stage', value: `${row.stageText}${row.stalled === null ? '' : ` · ${stalledWords[row.stalled.kind]}`}` },
    ...(owner === null ? [] : [{ key: 'owner' as const, label: 'Owner', value: owner.name, tip: owner.name }]),
    ...(date === null
      ? []
      : [
          {
            key: 'age' as const,
            label: 'Age',
            value: date.waiting ? `waiting ${ageOf(model, date.at)}` : ageOf(model, date.at),
            tip: TextKit.timestamp({ at: date.at }),
          },
        ]),
    { key: 'source', label: 'Source', value: sourceName(row), tip: sourceTitle(row) },
    { key: 'file', label: 'File', value: file, copy: `${row.path}:${String(row.line)}` },
  ]
}

/** The threads and commits on a row as small icons and their counts; a count of 0 draws nothing at all. */
const activityOf = (h: Html.H<typeof WorkMessage.Type>, row: BoardRow) =>
  row.threads.length === 0 && row.commits.length === 0
    ? []
    : [
        h.span
          .attr('data-work-activity', '')
          .class(styles.activity)
          .children(
            row.threads.length === 0
              ? []
              : h.span
                  .attr('data-work-threads', String(row.threads.length))
                  .attr('data-tip', TextKit.plural({ count: row.threads.length, one: 'thread' }))
                  .class(styles.activityCount)
                  .children(h.span.attr('aria-hidden', 'true').class(`${iconMasks.chat} ${styles.fieldGlyph}`), String(row.threads.length)),
            row.commits.length === 0
              ? []
              : h.span
                  .attr('data-work-commits', String(row.commits.length))
                  .attr('data-tip', TextKit.plural({ count: row.commits.length, one: 'commit' }))
                  .class(styles.activityCount)
                  .children(h.span.attr('aria-hidden', 'true').class(`${iconMasks.branch} ${styles.fieldGlyph}`), String(row.commits.length)),
          ),
      ]

/** A built row's place in its thread's landing queue. */
const queueOf = (h: Html.H<typeof WorkMessage.Type>, row: BoardRow) =>
  row.queue === null
    ? []
    : [
        h.span
          .attr('data-work-queue', String(row.queue.position))
          .class(styles.queue)
          .children(`#${String(row.queue.position)} to land`),
      ]

/**
 * Who holds the row: the person when it waits on them, else the thread working it; null when nobody does yet. Never
 * invented: an item no thread took has no owner.
 */
const ownerOf = (row: BoardRow): { readonly name: string; readonly you: boolean } | null => {
  if (row.attention !== null) return { name: 'You', you: true }
  const thread = row.threads[0]
  return thread === undefined ? null : { name: thread.title, you: false }
}

/** The owner's mark: their initial in a small disc, the thread's own mark (DESIGN "identity"). */
const avatarOf = (h: Html.H<typeof WorkMessage.Type>, name: string) =>
  h.span.attr('aria-hidden', 'true').attr('data-work-avatar', '').class(styles.avatar).children(name.trim().slice(0, 1).toUpperCase())

/**
 * The row's owner: `You` as a chip when the row waits on the person, else the thread's mark and its name; `compact`
 * keeps the mark alone (an open sheet narrows the list's meta, never hides it).
 */
const ownerCellOf = (h: Html.H<typeof WorkMessage.Type>, row: BoardRow, compact = false) => {
  const owner = ownerOf(row)
  if (owner === null) return []
  if (owner.you && row.attention !== null)
    return [
      h.span
        .attr('data-work-needs', row.attention.action)
        .attr('data-tip', row.attention.action === 'close' ? 'Needs your close' : 'Needs your decision')
        .class(`${panelClasses.chipAccent} ${styles.you}`)
        .children('You'),
    ]
  return [
    h.span
      .attr('data-work-owner', owner.name)
      .attr('data-tip', owner.name)
      .class(styles.owner)
      .children(
        avatarOf(h, owner.name),
        compact ? h.span.class(srOnly).children(owner.name) : h.span.class(`${truncate} ${styles.ownerName}`).children(owner.name),
      ),
  ]
}

/**
 * The row's kind and its own state as one chip (`Ask`, `Ask · decided`, `Item · ticked, no trailer`): the one state
 * language of the list and the board. A plain item says nothing, so its title starts where the chip would.
 */
const kindWords = (row: BoardRow) => {
  const kind = row.kind === 'ask' ? 'Ask' : 'Item'
  const state = statusWord(row)
  if (state === '') return row.kind === 'ask' ? kind : ''
  return `${kind} · ${state}`
}

const kindChip = (h: Html.H<typeof WorkMessage.Type>, row: BoardRow) => {
  const words = kindWords(row)
  return words === ''
    ? []
    : [
        h.span
          .attr('data-work-kind', row.kind)
          .attr('data-work-status', statusWord(row) === '' ? undefined : statusWord(row))
          .class(`${row.kind === 'ask' ? panelClasses.chipWarning : panelClasses.chip} ${styles.kindChip}`)
          .children(words),
      ]
}

/**
 * A row's last cell: its age when the read knows a date, else its place in the plan (`#12 in plan`), never an invented age;
 * nothing at all when it has neither, so the cells before it close up.
 */
const whenCell = (h: Html.H<typeof WorkMessage.Type>, model: WorkModel, row: BoardRow, className: string, sourceShown = false) => {
  const date = rowDate(row)
  if (date !== null)
    return [
      h.span
        .attr('data-work-age', '')
        .attr('data-tip', TextKit.timestamp({ at: date.at }))
        .class(className)
        .children(date.waiting ? `waiting ${ageOf(model, date.at)}` : ageOf(model, date.at)),
    ]
  if (row.stage !== 'queued') return []
  const place = placeOf(model.board?.rows ?? [row], row)
  if (place === null) return []
  return [
    h.span
      .attr('data-work-place', '')
      .attr('data-tip', `#${String(place.position)} in the ${place.label}`)
      .class(className)
      // Beside the plan's own name the label says `plan` instead of repeating it (`Asks · #4 in plan`).
      .children(`#${String(place.position)} in ${sourceShown ? 'plan' : place.label}`),
  ]
}

/** A row's last cell has something to say: a date, or a queued row's place in its plan. */
const hasWhen = (rows: ReadonlyArray<BoardRow>, row: BoardRow) => rowDate(row) !== null || (row.stage === 'queued' && placeOf(rows, row) !== null)

/** The meta columns one group draws: a column only when some row of that group has a value for it (never a dash column). */
interface MetaColumns {
  readonly owner: boolean
  readonly queue: boolean
  readonly source: boolean
  readonly when: boolean
}

const metaColumns = (group: ReadonlyArray<BoardRow>, all: ReadonlyArray<BoardRow>, shared: string | null): MetaColumns => ({
  owner: group.some(row => ownerOf(row) !== null),
  queue: group.some(row => row.queue !== null),
  source: group.some(row => shared === null || sourceTitle(row) !== shared),
  when: group.some(row => hasWhen(all, row)),
})

/**
 * The row's meta, packed right in fixed-width cells on a desktop and one muted line under the title on a phone
 * (`Asks · #4 in plan`). Owner and age earn the space (council round 11); a group draws a column only when one of its rows
 * fills it, and a row without that value keeps a blank cell so the column lines up, never a dash. Under an open sheet the
 * meta narrows to the owner's mark and the age, so the sheet never covers it.
 */
const rowFields = (h: Html.H<typeof WorkMessage.Type>, model: WorkModel, row: BoardRow, shared: string | null, columns: MetaColumns) => {
  const narrow = model.item !== ''
  const showsSource = shared === null || sourceTitle(row) !== shared
  const when = whenCell(h, model, row, '', showsSource)
  const cell = (name: string, width: string, content: ReadonlyArray<ReturnType<typeof queueOf>[number]>) =>
    content.length > 0
      ? h.span
          .attr('data-work-cell', name)
          .class(width)
          .children(...content)
      : h.span.attr('data-work-cell', name).attr('data-work-cell-empty', '').attr('aria-hidden', 'true').class(`${width} ${styles.emptyCell}`)
  return h.span
    .attr('data-work-row-meta', '')
    .attr('data-work-meta-narrow', String(narrow))
    .class(styles.metaCell)
    .children(
      columns.source && !narrow
        ? cell(
            'source',
            styles.source,
            showsSource
              ? [h.span.attr('data-work-source', '').attr('data-tip', sourceTitle(row)).class(`${truncate} ${styles.sourceText}`).children(sourceName(row))]
              : [],
          )
        : [],
      columns.queue && !narrow ? cell('queue', styles.cellQueue, queueOf(h, row)) : [],
      columns.owner ? cell('owner', narrow ? styles.cellOwnerNarrow : styles.cellOwner, ownerCellOf(h, row, narrow)) : [],
      showsSource && !narrow && when.length > 0 ? h.span.attr('aria-hidden', 'true').class(styles.metaDot).children('·') : [],
      columns.when ? cell('when', styles.when, when) : [],
    )
}

/**
 * A card's foot, on every card (council round 10: one card anatomy, id, title, foot): its activity, its queue place and
 * its age or its place in the plan, and the plan it comes from when it has none of those. The owner sits in the card's
 * top-right corner.
 */
const cardFields = (h: Html.H<typeof WorkMessage.Type>, model: WorkModel, row: BoardRow) => {
  const marks = [...activityOf(h, row), ...queueOf(h, row), ...whenCell(h, model, row, styles.cardWhen)]
  return marks.length > 0
    ? marks
    : [h.span.attr('data-work-card-source', '').attr('data-tip', sourceTitle(row)).class(`${styles.cardWhen} ${truncate}`).children(sourceName(row))]
}

/** What a stage's rows wait on, under its name (GitHub's board descriptions, the council's round 3 note). */
const columnWaits = {
  queued: 'no thread yet',
  'in-progress': 'waits on the build',
  built: 'waits on the land',
  landed: 'waits on your close',
  closed: 'settled',
} as const satisfies Record<BoardStage, string>

/** Plane's Load more, at a stage's end: `Show N more` (council round 9: a bare `+N` read as a count, not an action). */
const moreButton = (h: Html.H<typeof WorkMessage.Type>, stage: BoardStage, hidden: number, className: string = styles.more) =>
  hidden <= 0
    ? []
    : [
        h.button
          .attr('type', 'button')
          .attr('data-work-more', stage)
          .class(className)
          .on('click', WorkMessage.Expanded({ stage }))
          .children(`Show ${String(hidden)} more`),
      ]

/** The plans a stage's rows come from are not repeated in its band: it names the stage and its count alone. */

const rowView = WorkDef.fragment((h, model: WorkModel, row: BoardRow, shared: string | null, columns: MetaColumns) => {
  const key = keyOf(row)
  return h.li.key(key).children(
    h.button
      .attr('type', 'button')
      .attr('data-work-row', row.id)
      .attr('data-work-stage', row.stage)
      .attr('data-caret', String(model.caret === key))
      .attr('aria-current', String(model.item === key))
      .attr('aria-controls', model.item === key ? 'work-detail' : undefined)
      .ref(rowRef(key))
      .class(styles.row)
      .on('click', WorkMessage.Selected({ key }))
      .on('focus', WorkMessage.FocusedRow({ key }))
      .children(
        h.span.class(styles.rowId).children(row.id),
        h.span.attr('aria-hidden', 'true').class(styles.compactGlyph).children(h.span.class(stageGlyphs[row.stage])),
        h.span.attr('data-work-status', statusOf(row)).class(styles.status).children(h.span.attr('aria-hidden', 'true').class(stageGlyphs[row.stage])),
        h.span.class(styles.title).children(
          h.span.class(styles.titleLine).children(
            h.span.class(srOnly).children(`${stageWords[row.stage]}:`),
            // The kind and state chip only where it says something: a plain item's title starts at the row's edge, so
            // titles and the phone's meta line share one x (council round 11).
            ...kindChip(h, row),
            h.span.attr('data-work-text', '').class(styles.titleText).children(row.title),
          ),
        ),
        rowFields(h, model, row, shared, columns),
      ),
  )
})

const listView = WorkDef.fragment((h, model: WorkModel, rows: ReadonlyArray<BoardRow>, shared: string | null) => {
  const all = model.board?.rows ?? rows
  return h.div
    .attr('data-work-list', '')
    .attr('data-work-under-sheet', String(model.item !== ''))
    .attr('data-work-shared-source', shared ?? undefined)
    .class(model.item === '' ? '' : styles.underSheet)
    .children(
      ...BoardStage.literals.flatMap(stage => {
        const inStage = rows.filter(row => row.stage === stage)
        if (inStage.length === 0) return []
        const drawn = drawnIn({ rows: inStage, expanded: model.expanded.includes(stage), item: model.item })
        const open = !model.collapsed.includes(stage)
        const columns = metaColumns(drawn, all, shared)
        return [
          h.section
            .key(stage)
            .attr('data-work-group', stage)
            .class(styles.groupSection)
            .children(
              h.h2.class(styles.groupHead).children(
                // Linear's group header: the stage, its count, and a chevron that shows on hover and folds the group.
                h.button
                  .attr('type', 'button')
                  .attr('data-work-collapse', stage)
                  .attr('aria-expanded', String(open))
                  .class(styles.groupToggle)
                  .on('click', WorkMessage.Collapsed({ stage }))
                  .children(
                    h.span.attr('aria-hidden', 'true').class(stageGlyphs[stage]),
                    stageWords[stage],
                    h.span.class(styles.groupCount).children(String(inStage.length)),
                    h.span.attr('aria-hidden', 'true').attr('data-work-chevron', '').class(`${iconMasks.chevronDown} ${styles.groupChevron}`),
                  ),
              ),
              open ? h.ul.class(styles.group).children(...drawn.map(row => rowView(h, model, row, shared, columns))) : [],
              open ? moreButton(h, stage, inStage.length - drawn.length) : [],
            ),
        ]
      }),
    )
})

const boardView = WorkDef.fragment((h, model: WorkModel, rows: ReadonlyArray<BoardRow>) =>
  h.div
    .attr('data-work-board', '')
    .class(styles.board)
    .children(
      ...BoardStage.literals.map(stage => {
        const inStage = rows.filter(row => row.stage === stage)
        const drawn = drawnIn({ rows: inStage, expanded: model.expanded.includes(stage), item: model.item })
        const empty = inStage.length === 0
        const lane = empty
          ? [
              h.h2
                .class(styles.columnEmptyHead)
                .children(
                  h.span.attr('aria-hidden', 'true').class(stageGlyphs[stage]),
                  h.span.class(styles.columnEmptyName).children(stageWords[stage]),
                  h.span.class(styles.columnEmptyCount).children(String(0)),
                ),
            ]
          : [
              h.h2
                .class(styles.columnHead)
                .children(
                  h.span
                    .class(styles.columnTitle)
                    .children(
                      h.span.attr('aria-hidden', 'true').class(stageGlyphs[stage]),
                      stageWords[stage],
                      h.span.class(styles.groupCount).children(String(inStage.length)),
                    ),
                  h.span.class(styles.columnWaits).children(columnWaits[stage]),
                ),
              h.div
                .attr('data-work-cards', '')
                .class(styles.columnCards)
                .children(
                  ...drawn.map(row => {
                    const key = keyOf(row)
                    return h.button
                      .key(key)
                      .attr('type', 'button')
                      .attr('data-work-card', row.id)
                      .attr('data-caret', String(model.caret === key))
                      .attr('aria-current', String(model.item === key))
                      .ref(rowRef(key))
                      .class(styles.card)
                      .on('click', WorkMessage.Selected({ key }))
                      .on('focus', WorkMessage.FocusedRow({ key }))
                      .children(
                        // One anatomy per card: the id and its kind chip, the owner's slot fixed in the top-right corner
                        // (blank when nobody holds it), the title, the foot.
                        h.span.class(styles.cardTop).children(
                          h.span.class(styles.cardId).children(row.id),
                          ...kindChip(h, row),
                          h.span
                            .attr('data-work-card-owner', ownerOf(row)?.name ?? '')
                            .attr('data-tip', ownerOf(row)?.name)
                            .class(styles.cardOwner)
                            .children(ownerOf(row) === null ? [] : avatarOf(h, ownerOf(row)?.name ?? '')),
                        ),
                        h.span.attr('data-work-text', '').class(styles.cardTitle).children(row.title),
                        h.span
                          .attr('data-work-card-meta', '')
                          .class(styles.cardMeta)
                          .children(...cardFields(h, model, row)),
                      )
                  }),
                  // The lane's rest comes after its last card, in the cards' own flow: it never sits over one.
                  ...moreButton(h, stage, inStage.length - drawn.length, styles.laneMore),
                ),
            ]
        return h.section
          .key(stage)
          .attr('data-work-column', stage)
          .attr('data-work-column-empty', String(empty))
          .class(empty ? styles.columnEmpty : styles.column)
          .children(...lane)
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
    .class(styles.changelog)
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
                (model.board?.projects.length ?? 0) > 1 ? h.h3.class(styles.projectHead).children(nameOf(group.root)) : [],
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
  const facts = sheetFacts(row, model)
  const order = drawnOrder(visible(model.board?.rows ?? [], model), model).map(keyOf)
  const at = order.indexOf(keyOf(row))
  const note = sheetNote(row)
  const related = relatedOf(model.board?.rows ?? [], row)
  /**
   * The header's verbs are icons with their names in tooltips, so they never squeeze the id (council round 10); the
   * footer, on every viewport, holds the same verbs in words with the primary one first.
   */
  const iconAction = (input: { readonly action: string; readonly label: string; readonly icon: string; readonly onPress: typeof WorkMessage.Type }) =>
    h.button
      .attr('type', 'button')
      .attr('data-work-action', input.action)
      .attr('aria-label', input.label)
      .attr('data-tip', input.label)
      .class(buttonClasses.iconSm)
      .on('click', input.onPress)
      .children(h.span.attr('aria-hidden', 'true').class(input.icon))
  const threadId = row.threads[0]?.id ?? ''
  // The header keeps two icons, Copy id and Open in thread (council round 11): the person's verbs live in the footer only.
  const barThread =
    row.threads.length === 0
      ? []
      : h.span
          .attr('data-work-actions', 'bar')
          .class(styles.barActions)
          .children(iconAction({ action: 'open-thread', label: 'Open in thread', icon: iconMasks.chat, onPress: WorkMessage.OpenedThread({ threadId }) }))
  const itemActions = () =>
    row.kind !== 'item' || row.threads.length === 0
      ? []
      : h.span
          .attr('data-work-actions', 'footer')
          .class(styles.peekFooter)
          .children(
            Button(h, { props: { type: 'button' }, onPress: WorkMessage.OpenedThread({ threadId }) })
              .attr('data-work-footer-action', 'open-thread')
              .class(buttonClasses.primarySm)
              .children('Open in thread'),
          )
  const resolveActions = () =>
    resolvable && model.resolving === ''
      ? h.span
          .attr('data-work-actions', 'footer')
          .class(styles.peekFooter)
          .children(
            Button(h, { props: { type: 'button' }, onPress: WorkMessage.ClickedResolve({ state: 'closed-by-owner' }) })
              .attr('data-work-footer-action', 'close-ask')
              .class(`${row.attention?.action === 'decide' ? buttonClasses.secondarySm : buttonClasses.primarySm} ${styles.footerButton}`)
              .children('Close ask…'),
            Button(h, { props: { type: 'button' }, onPress: WorkMessage.ClickedResolve({ state: 'declined' }) })
              .attr('data-work-footer-action', 'decline-ask')
              .class(`${buttonClasses.secondarySm} ${styles.footerButton}`)
              .children('Decline…'),
          )
      : []
  return h.aside
    .key(keyOf(row))
    .attr('id', 'work-detail')
    .attr('data-work-detail', row.id)
    .attr('data-work-sheet', 'true')
    .attr('aria-label', row.title)
    .class(classes(styles.peek, phoneTargets))
    .children(
      h.div.class(styles.peekBar).children(
        h.button
          .attr('type', 'button')
          .attr('data-work-action', 'back')
          .class(`${buttonClasses.ghostSm} ${styles.back}`)
          .on('click', WorkMessage.ClosedDetail())
          .children(h.span.attr('aria-hidden', 'true').class(`${iconMasks.arrowLeft} ${styles.backGlyph}`), 'Workstreams'),
        h.span
          .class(`${styles.peekStage} ${styles.closeX}`)
          .children(h.span.class(styles.peekId).children(`${row.id} · ${row.kind === 'ask' ? 'Ask' : 'Item'}`)),
        // Copying the id is a small header action, never the sheet's main verb.
        h.button
          .attr('type', 'button')
          .attr('data-work-action', 'copy-id')
          .attr('aria-label', 'Copy id')
          .attr('data-tip', `Copy ${row.id}`)
          .class(`${buttonClasses.iconSm} ${styles.copyId}`)
          .on('click', WorkMessage.ClickedCopy({ text: row.id, what: 'id' }))
          .children(h.span.attr('aria-hidden', 'true').class(iconMasks.copy)),
        barThread,
        // Previous and next step through the rows without closing the sheet: the same move as k and j.
        h.span
          .attr('data-work-stepper', '')
          .class(styles.stepper)
          .children(
            h.button
              .attr('type', 'button')
              .attr('data-work-action', 'previous')
              .attr('aria-label', 'Previous item')
              .attr('data-tip', 'Previous item (k)')
              .attr('disabled', at <= 0 ? '' : undefined)
              .class(buttonClasses.iconSm)
              .on('click', WorkMessage.Keyed({ key: 'k' }))
              .children(h.span.attr('aria-hidden', 'true').class(`${iconMasks.chevronDown} ${styles.chevronUp}`)),
            h.button
              .attr('type', 'button')
              .attr('data-work-action', 'next')
              .attr('aria-label', 'Next item')
              .attr('data-tip', 'Next item (j)')
              .attr('disabled', at === -1 || at >= order.length - 1 ? '' : undefined)
              .class(buttonClasses.iconSm)
              .on('click', WorkMessage.Keyed({ key: 'j' }))
              .children(h.span.attr('aria-hidden', 'true').class(iconMasks.chevronDown)),
          ),
        h.span
          .attr('data-work-action', 'close-detail')
          .class(styles.closeX)
          .children(closeButton(h, { onPress: WorkMessage.ClosedDetail(), label: 'Close (Esc)' })),
      ),
      h.div.class(styles.peekBody).children(
        h.div.class(styles.peekHead).children(h.h2.attr('data-work-detail-title', '').class(styles.peekTitle).children(row.title)),
        // The labelled properties under the title (council round 11): small label/value pairs, only those with a value.
        h.dl
          .attr('data-work-props', '')
          .class(styles.props)
          .children(
            ...facts.map(fact =>
              h.div
                .key(fact.key)
                .attr('data-work-prop', fact.key)
                .class(styles.prop)
                .children(
                  h.dt.class(styles.propLabel).children(fact.label),
                  h.dd
                    .attr('data-work-fact', fact.key)
                    .attr('data-tip', fact.tip)
                    .class(styles.propValue)
                    .children(
                      fact.key === 'stage' ? h.span.attr('aria-hidden', 'true').class(stageGlyphs[row.stage]) : [],
                      fact.copy === undefined
                        ? h.span.class(truncate).children(fact.value)
                        : h.button
                            .attr('type', 'button')
                            .attr('data-tip', `Copy ${fact.copy}`)
                            .class(`${styles.linkButton} ${styles.linkMono} ${truncate}`)
                            .on('click', WorkMessage.ClickedCopy({ text: fact.copy, what: 'location' }))
                            .children(fact.value),
                    ),
                ),
            ),
          ),
        // The ledger line's own words, as the item's description (Linear's and Plane's description block).
        note === ''
          ? []
          : h.section
              .class(styles.peekSection)
              .children(h.h3.class(styles.peekSectionTitle).children('Note'), h.p.attr('data-work-detail-note', '').class(styles.note).children(note)),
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
        // The rest of the item's plan (or file) in reach: three rows that fill the sheet instead of leaving it empty.
        related.length === 0
          ? []
          : h.section.class(styles.peekSection).children(
              h.h3.class(styles.peekSectionTitle).children('Related'),
              h.ul.class(styles.peekList).children(
                ...related.map(each =>
                  h.li
                    .key(each.key)
                    .class(styles.relatedRow)
                    .children(
                      // A list row in small (council round 10): the glyph, the id, a one-line title and the stage on that line.
                      h.button
                        .attr('type', 'button')
                        .attr('data-work-related', each.id)
                        .class(styles.relatedOpen)
                        .on('click', WorkMessage.Selected({ key: each.key }))
                        .children(
                          h.span.attr('aria-hidden', 'true').class(`${stageGlyphs[each.stage]} ${styles.relatedGlyph}`),
                          h.span.class(styles.relatedId).children(each.id),
                          h.span.attr('data-work-related-title', '').attr('data-tip', each.title).class(styles.relatedTitle).children(each.title),
                          h.span.class(styles.relatedStage).children(stageWords[each.stage]),
                        ),
                      each.threads.length === 0
                        ? []
                        : h.button
                            .attr('type', 'button')
                            .attr('data-work-related-thread', each.id)
                            .attr('aria-label', `Open ${each.title} in its thread`)
                            .attr('data-tip', 'Open in thread')
                            .class(buttonClasses.iconSm)
                            .on('click', WorkMessage.OpenedThread({ threadId: each.threads[0]?.id ?? '' }))
                            .children(h.span.attr('aria-hidden', 'true').class(iconMasks.chat)),
                    ),
                ),
              ),
            ),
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
        row.threads.length === 0
          ? []
          : h.section.class(styles.peekSection).children(
              h.h3.class(styles.peekSectionTitle).children('Threads'),
              h.ul.class(styles.peekList).children(
                ...row.threads.map(thread =>
                  h.li.key(thread.id).children(
                    h.button
                      .attr('type', 'button')
                      .attr('data-work-thread', thread.id)
                      .class(styles.linkRow)
                      .on('click', WorkMessage.OpenedThread({ threadId: thread.id }))
                      .children(h.span.class(truncate).children(thread.title)),
                  ),
                ),
              ),
            ),
        row.commits.length === 0
          ? []
          : h.section.class(styles.peekSection).children(
              h.h3.class(styles.peekSectionTitle).children('Commits'),
              h.ul.class(styles.peekList).children(
                ...row.commits.map(commit =>
                  h.li.key(commit.id).children(
                    h.button
                      .attr('type', 'button')
                      .attr('data-tip', `Copy ${commit.id}`)
                      .class(styles.linkRow)
                      .on('click', WorkMessage.ClickedCopy({ text: commit.id, what: 'commit id' }))
                      .children(
                        h.span.class(styles.mono).children(commit.id.slice(0, 8)),
                        h.span
                          .attr('data-work-on-trunk', String(commit.onTrunk))
                          .class(commit.onTrunk ? panelClasses.chipSuccess : panelClasses.chip)
                          .children(commit.onTrunk ? 'on trunk' : 'not on trunk'),
                      ),
                  ),
                ),
              ),
            ),
      ),
      row.kind === 'ask' ? resolveActions() : itemActions(),
    )
})

/** How many of the sheet's filters differ from their defaults: the phone's Filters button says it (`Filters 2`). */
const filtersSet = (model: Pick<WorkModel, 'stage' | 'kind' | 'needs' | 'project' | 'thread'>) =>
  [model.stage !== 'all', model.kind !== 'all', model.needs !== '', model.project !== '', model.thread !== ''].filter(Boolean).length

const toolbarView = WorkDef.fragment((h, model: WorkModel) => {
  const board = model.board
  const projects = board?.projects ?? []
  const viewSwitch = h.div.class(styles.views).children(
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
  )
  const filters = [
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
  ]
  const search =
    model.view === 'changelog'
      ? []
      : h.label.class(styles.searchBox).children(
          h.span.class(srOnly).children('Filter work'),
          h.input
            .attr('data-work-search', '')
            .attr('type', 'search')
            .attr('autocomplete', 'off')
            .attr('placeholder', 'Filter')
            .class(panelClasses.search)
            .value(model.q)
            .on('input', ({ value }) => WorkMessage.Picked({ patch: { q: value } })),
        )
  const set = filtersSet(model)
  const controls = [
    viewSwitch,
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
      : filters,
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
    h.span.class(styles.phoneRefresh).children(refreshButton(h, model)),
  ]
  return h.div
    .attr('data-work-toolbar', '')
    .class(panelClasses.toolbar)
    .children(
      search,
      // A phone keeps one row of controls (council round 10): the Filter field and one Filters button; the view, the
      // filters and Refresh open in a sheet under it.
      h.button
        .attr('type', 'button')
        .attr('data-work-filters', '')
        .attr('aria-expanded', String(model.filtersOpen))
        .attr('aria-controls', 'work-filters')
        .class(`${buttonClasses.secondarySm} ${styles.filtersButton}`)
        .on('click', WorkMessage.ToggledFilters())
        .children(h.span.attr('aria-hidden', 'true').class(iconMasks.filter), set === 0 ? 'Filters' : `Filters ${String(set)}`),
      // A phone's Filters open a bottom sheet (the shared dialog frame, as Settings' sheets): never an inline block that
      // pushes the list down (council round 11). A desktop keeps them in the toolbar's own row.
      model.filtersOpen
        ? h.div
            .attr('data-work-filters-layer', '')
            .class(dialogClasses.layer)
            .children(
              h.div.attr('aria-hidden', 'true').class(dialogClasses.backdrop).on('click', WorkMessage.ToggledFilters()),
              h.div
                .attr('id', 'work-filters')
                .attr('role', 'dialog')
                .attr('aria-modal', 'true')
                .attr('aria-labelledby', 'work-filters-title')
                .attr('data-work-filters-sheet', 'true')
                .class(`${dialogClasses.sheet} ${phoneTargets}`)
                .children(
                  h.div.class(dialogClasses.head).children(
                    h.h2
                      .attr('id', 'work-filters-title')
                      .class(dialogClasses.title)
                      .children(set === 0 ? 'Filters' : `Filters · ${String(set)} set`),
                    closeButton(h, { onPress: WorkMessage.ToggledFilters(), label: 'Close filters' }),
                  ),
                  h.div.class(styles.filtersBody).children(...controls),
                ),
            )
        : h.div
            .attr('id', 'work-filters')
            .attr('data-work-filters-sheet', 'false')
            .class(styles.filtersClosed)
            .children(...controls),
    )
})

/** Refresh, an icon with its name in the tooltip (Linear's view header): in the header, and on a phone at the toolbar's end. */
const refreshButton = (h: Html.H<typeof WorkMessage.Type>, model: WorkModel) =>
  h.button
    .attr('type', 'button')
    .attr('data-work-action', 'refresh')
    .attr('aria-label', model.busy && model.loaded ? 'Reading…' : 'Refresh')
    .attr('data-tip', 'Refresh')
    .attr('disabled', model.busy ? '' : undefined)
    .class(buttonClasses.iconSm)
    .on('click', WorkMessage.ClickedRefresh())
    .children(h.span.attr('aria-hidden', 'true').class(iconMasks.refresh))

const bodyView = WorkDef.fragment((h, model: WorkModel) => {
  if (model.error !== '' && model.board === null)
    return PanelParts.error(h, {
      id: 'work-error',
      message: model.error,
      recovery: 'Check that jj can read the repository, then retry.',
      action: { label: 'Retry', onPress: WorkMessage.ClickedRefresh() },
    })
  if (!model.loaded || model.board === null) return PanelParts.loading(h, { label: 'Reading work', marker: 'data-work-loading' })
  if (model.view === 'changelog') return h.div.class(styles.body).children(h.div.class(styles.scroller).children(changelogView(h, model)))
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
  const selected = model.board.rows.find(row => keyOf(row) === model.item)
  const shared = sharedSource(rows)
  return h.div.class(styles.body).children(
    model.view === 'board'
      ? h.div
          .key('board')
          .class(styles.boardFrame)
          .children(
            h.div.class(styles.scroller).children(boardView(h, model, rows)),
            // The lane the right edge cuts fades out over 24 px, so the sideways scroll reads as more board.
            h.div.attr('data-work-board-fade', '').class(styles.boardFade),
          )
      : h.div
          .key('list')
          .class(styles.scroller)
          .children(listView(h, model, rows, shared)),
    // The peek floats over the list's right: it is out of the list's flow, so opening an item never moves a row.
    h.div.key('peek-slot').children(...(selected === undefined ? [] : [detailView(h, model, selected)])),
  )
})

/** Keys the panel answers; any other keeps its default (typing, tabbing, scrolling). */
const answered = new Set(['j', 'k', 'ArrowDown', 'ArrowUp', 'Enter', 'Escape'])

const keyHandler =
  (model: WorkModel) =>
  ({ key, editable, ctrl, meta, alt }: Html.KeyPayload): typeof WorkMessage.Type | undefined => {
    if (!answered.has(key) || ctrl || meta || alt) return undefined
    if (editable && key !== 'Escape') return undefined
    if (key === 'Escape' && model.item === '' && model.resolving === '' && !model.filtersOpen) return undefined
    if (key === 'Enter' && model.caret === '') return undefined
    return WorkMessage.Keyed({ key })
  }

const focusRow = (key: string) => HtmlCommand.focus(rowRef(key), () => WorkMessage.Focused())

export const WorkNoDeps = WorkDef.make({
  init: $ =>
    $.set({
      ...workUrl.defaults,
      board: null,
      now: 0,
      loaded: false,
      busy: true,
      error: '',
      notice: '',
      caret: '',
      expanded: [],
      collapsed: [],
      filtersOpen: false,
      resolving: '',
      words: '',
    }).run(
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
      return $.evolve({ ...values, caret: values.item }).run(workUrl.save(values))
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
      return $.evolve({ item, caret: key, resolving: '', words: '' }).run(workUrl.save({ ...workUrlValues($.model), item }))
    },
    FocusedRow: ($, { key }) => (key === $.model.caret ? $ : $.evolve({ caret: key })),
    Focused: $ => $,
    Expanded: ($, { stage }) => ($.model.expanded.includes(stage) ? $ : $.evolve({ expanded: [...$.model.expanded, stage] })),
    Collapsed: ($, { stage }) =>
      $.evolve({ collapsed: $.model.collapsed.includes(stage) ? $.model.collapsed.filter(each => each !== stage) : [...$.model.collapsed, stage] }),
    ToggledFilters: $ => $.evolve({ filtersOpen: !$.model.filtersOpen }),
    Keyed: ($, { key }) => {
      if (key === 'Escape') {
        if ($.model.filtersOpen) return $.evolve({ filtersOpen: false })
        if ($.model.resolving !== '') return $.evolve({ resolving: '', words: '' })
        const back = $.model.item
        const closed = $.evolve({ item: '', resolving: '', words: '' }).run(workUrl.save({ ...workUrlValues($.model), item: '' }))
        return back === '' ? closed : closed.run(focusRow(back))
      }
      if (key === 'Enter') {
        const item = $.model.caret
        return $.evolve({ item, resolving: '', words: '' }).run(workUrl.save({ ...workUrlValues($.model), item }))
      }
      const order = drawnOrder(visible($.model.board?.rows ?? [], $.model), $.model).map(keyOf)
      if (order.length === 0) return $
      const at = order.indexOf($.model.caret === '' ? $.model.item : $.model.caret)
      const step = key === 'j' || key === 'ArrowDown' ? 1 : -1
      const caret = order[at === -1 ? (step === 1 ? 0 : order.length - 1) : Math.min(order.length - 1, Math.max(0, at + step))] ?? ''
      // An open peek follows the caret (Linear's peek under j/k): the next item opens in its place.
      if ($.model.item === '') return $.evolve({ caret }).run(focusRow(caret))
      return $.evolve({ caret, item: caret, resolving: '', words: '' }).run(workUrl.save({ ...workUrlValues($.model), item: caret }), focusRow(caret))
    },
    ClosedDetail: $ => {
      const back = $.model.item
      const closed = $.evolve({ item: '', resolving: '', words: '' }).run(workUrl.save({ ...workUrlValues($.model), item: '' }))
      return back === '' ? closed : closed.run(focusRow(back))
    },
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
  view: (h, model) => {
    const shown = model.board === null || model.view === 'changelog' ? [] : visible(model.board.rows, model)
    const shared = sharedSource(shown)
    return h.section
      .attr('id', 'work-panel')
      .attr('data-panel-page', '')
      .attr('aria-busy', String(model.busy))
      .class(`${panelClasses.page} ${styles.fill}`)
      .on('keydown', keyHandler(model), { preventDefault: true })
      .children(
        h.div.class(model.item === '' ? '' : styles.hideOnPhone).children(
          PanelParts.header(h, {
            title: 'Workstreams',
            count: model.board === null || model.view === 'changelog' ? undefined : shown.length,
            // The plan most rows share is named here once, instead of on every row (council round 6).
            subtitle: shared === null ? undefined : shared,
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
              h.span.class(styles.hideOnPhone).children(refreshButton(h, model)),
            ],
          }),
        ),
        // A phone's peek takes the body: the filters step aside so the item has the screen.
        h.div.class(model.item === '' ? '' : styles.hideOnPhone).children(toolbarView(h, model)),
        model.notice === '' ? [] : h.p.attr('role', 'status').attr('data-work-notice', '').class(panelClasses.notice).children(model.notice),
        model.error !== '' && model.board !== null ? h.p.attr('role', 'alert').class(panelClasses.notice).children(model.error) : [],
        bodyView(h, model),
      )
  },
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
  static readonly drawnOrder = drawnOrder
  static readonly changelogDays = changelogDays
  static readonly changelogMarkdown = changelogMarkdown
  static readonly keyOf = keyOf
  static readonly sharedSource = sharedSource
  static readonly sheetNote = sheetNote
  static readonly sheetFacts = sheetFacts
  static readonly relatedOf = relatedOf
  static readonly placeOf = placeOf
}

export const WorkEvents = IslandEvents

export const Work = WorkNoDeps.pipe(Component.provide([ReadOpening.layer, LoadBoard.layer, ResolveAsk.layer, CopyValue.layer], { local: true }))

export default { component: Work, events: WorkEvents } satisfies IslandModule
