import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { ContextCards } from '@maocode/runtime-contracts/context-cards'
import { TextKit } from '@maocode/runtime-contracts/text'
import { threadsList } from '@maocode/threads/contracts'
import { threadsSeen } from '@maocode/threads/seen'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { KernelClient } from '@maocode/web-plugin/client'
import { describeError } from '@maocode/web-plugin/errors'
import { srOnly } from '@maocode/web-plugin/design'
import { iconMasks } from '@maocode/web-plugin/icons'
import { PanelParts } from '@maocode/web-plugin/panel'
import { SelectField } from '@maocode/web-plugin/select-field'
import { PanelUrl } from '@maocode/web-plugin/url-state'
import { Effect, Schema, Stream } from 'effect'
import { QuestionNames, QuestionState } from '../question-board.ts'
import { QuestionBoard as QuestionBoardSchema, type QuestionRow, questionsAnswer, questionsBoard } from '../question-contracts.ts'

/**
 * The Questions panel (`docs/research/thread-questions-2026-12-08.md` §8.3): the owner's "everything asked and
 * answered", one list. Questions read "Asked you" and the work items the workstream contributes "You asked"; three tabs
 * (Open, Answered, History) are the filter and the settled groups fold to one counted line at the end, as GitHub folds a
 * pull request's resolved conversations, and one direction menu keeps the bar on one row on a phone. An open row answers
 * in place through `questions.answer` — the same command the timeline card and the CLI call, never a second composer. A
 * proposed chat reply gets one press: "Use this reply".
 *
 * Borrowed from GitHub's review threads (unresolved first, a resolved thread folds to a counted chevron) and Linear's
 * issue list and comments (a grouped list, a row that expands in place, filters in the URL). Every filter and the open
 * row are the panel's own URL state, so two Questions panels keep their own view, and the thread card opens one on a row.
 */

const Group = Schema.Literals(['open', 'answered', 'history'])
type Group = typeof Group.Type

type Direction = 'all' | 'asked-me' | 'me-asked'
const DirectionSchema = Schema.Literals(['all', 'asked-me', 'me-asked'])
const directionOf = (value: string): Direction => (value === 'asked-me' || value === 'me-asked' ? value : 'all')

const questionsUrlFields = {
  thread: Schema.String,
  item: Schema.String,
  status: Group,
  direction: DirectionSchema,
  q: Schema.String,
}
const QuestionsUrlValues = Schema.Struct(questionsUrlFields)

export const questionsUrl = PanelUrl.make({
  plugin: 'questions',
  fields: questionsUrlFields,
  defaults: { thread: '', item: '', status: 'open', direction: 'all', q: '' },
})

type QuestionsUrl = typeof questionsUrl.defaults

/** One open row's draft: the choices pressed and the words typed, kept per row so two rows never share a draft. */
const Draft = Schema.Struct({ selected: Schema.Array(Schema.String), custom: Schema.String })
type Draft = typeof Draft.Type

/** One thread of the viewer's list, for the "where" a row names: the panel reads titles, never rescans a thread. */
const ThreadRef = Schema.Struct({ id: Schema.String, title: Schema.String })
type ThreadRef = typeof ThreadRef.Type

/** One row of a given status group, and the words the tabs and the counted folds use. */
const groups: ReadonlyArray<{ readonly id: Group; readonly title: string; readonly empty: string }> = [
  { id: 'open', title: 'Open', empty: 'No open questions.' },
  { id: 'answered', title: 'Answered', empty: 'No answered questions.' },
  { id: 'history', title: 'History', empty: 'Nothing settled.' },
]

export const QuestionsMessage = UiSchema.TaggedEnum({
  /** The panel's URL state, as it opened or as Back and Forward left it. */
  ReadUrl: { thread: Schema.String, item: Schema.String, status: Group, direction: DirectionSchema, q: Schema.String },
  /** The params the panel was opened with: what the thread card pressed. */
  Opened: { thread: Schema.String, item: Schema.String },
  Loaded: { board: QuestionBoardSchema, threads: Schema.optionalKey(Schema.Array(ThreadRef)), now: Schema.optionalKey(Schema.Number) },
  Failed: { message: Schema.String },
  Searched: { value: Schema.String },
  Filtered: { status: Group },
  Directed: { direction: DirectionSchema },
  Cleared: {},
  ToggledRow: { id: Schema.String },
  Choice: { id: Schema.String, label: Schema.String },
  Typed: { id: Schema.String, text: Schema.String },
  Answer: { id: Schema.String },
  Skip: { id: Schema.String },
  UseReply: { id: Schema.String, messageId: Schema.String },
  OpenedLink: { threadId: Schema.String, revision: Schema.String },
  Answered: { id: Schema.String },
  /** This device's last look at the list: what the "new since" divider counts from when no thread is pinned. */
  Saw: { at: Schema.Number },
  /** The viewer's last read of the pinned thread (`threads.seen`): the same baseline the thread's card counts from. */
  SawThread: { thread: Schema.String, at: Schema.NullOr(Schema.Number) },
})

const historyOf: ReadonlySet<string> = new Set(['skipped', 'withdrawn', 'expired', 'closed', 'declined'])

/** Which group a row reads in: what waits, what was answered, and everything settled (GitHub's unresolved first). */
const groupOf = (row: QuestionRow): Exclude<Group, 'all'> =>
  row.needsPerson || row.status === 'open' ? 'open' : historyOf.has(row.status) ? 'history' : 'answered'

/** The rows a search and a direction leave: the same board filters every tab, so the tabs need no second read. */
const matching = (rows: ReadonlyArray<QuestionRow>, url: QuestionsUrl): ReadonlyArray<QuestionRow> => {
  const words = url.q
    .toLowerCase()
    .split(/\s+/u)
    .filter(word => word !== '')
  return rows.filter(row => {
    if (url.direction !== 'all' && row.direction !== url.direction) return false
    const haystack =
      `${row.text} ${row.detail} ${row.directionText} ${row.links.map(link => `${link.kind} ${link.value} ${link.label ?? ''}`).join(' ')}`.toLowerCase()
    return words.every(word => haystack.includes(word))
  })
}

/** The params the panel was opened with (`thread`, `item`): the row the thread's Questions card pressed. */
export class ReadOpening extends Command.Service<ReadOpening>()('questions-island/ReadOpening', {
  args: {},
  success: QuestionsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams
      return () => Effect.succeed(QuestionsMessage.Opened({ thread: params['thread'] ?? '', item: params['item'] ?? '' }))
    }),
  )
}

/** One `questions.board` read: the thread the panel is pinned to, or the person's own list, with the titles rows name. */
export class LoadBoard extends Command.Service<LoadBoard>()('questions-island/LoadBoard', {
  args: { thread: Schema.String },
  success: QuestionsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const read = ({ thread }: { readonly thread: string }) => {
        const input = thread === '' ? {} : { threadId: thread }
        const threads = client.invoke(threadsList, { includeArchived: true, limit: 200 }).pipe(
          Effect.map(page => page.threads.map(each => ({ id: each.id, title: each.title }))),
          Effect.orElseSucceed((): ReadonlyArray<ThreadRef> => []),
        )
        return Effect.all([
          client
            .invoke(questionsBoard, input)
            .pipe(Effect.match({ onSuccess: board => ({ board, message: '' }), onFailure: error => ({ board: null, message: describeError(error) }) })),
          threads,
        ]).pipe(
          Effect.map(([answer, titles]) =>
            answer.board === null
              ? QuestionsMessage.Failed({ message: answer.message })
              : QuestionsMessage.Loaded({ board: answer.board, threads: titles, now: Date.now() }),
          ),
        )
      }
      return read
    }),
  )
}

/** The question a row stands for: a row id is `q:<question id>`, and `questions.answer` takes the bare id. */
const questionIdOf = (rowId: string): string => (rowId.startsWith('q:') ? rowId.slice('q:'.length) : rowId)

/** One row's answer over the page's connection: the message the panel reads back, answered or failed with why. */
export const answerRow = (
  client: (typeof KernelClient)['Service'],
  row: { readonly id: string; readonly selected: ReadonlyArray<string>; readonly custom: string },
) => {
  const text = row.custom.trim()
  const input = text === '' ? { id: questionIdOf(row.id), selected: row.selected } : { id: questionIdOf(row.id), selected: row.selected, custom: text }
  return client.invoke(questionsAnswer, input).pipe(
    Effect.match({
      onSuccess: () => QuestionsMessage.Answered({ id: row.id }),
      onFailure: error => QuestionsMessage.Failed({ message: describeError(error) }),
    }),
  )
}

/** `questions.answer`: the person's choice, or a skip with nothing chosen. */
export class AnswerQuestion extends Command.Service<AnswerQuestion>()('questions-island/Answer', {
  args: { id: Schema.String, selected: Schema.Array(Schema.String), custom: Schema.String },
  success: QuestionsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return row => answerRow(client, row)
    }),
  )
}

/** `questions.answer` with the reply the agent proposed: the one press that confirms it, never an agent's own. */
export class UseReplyCommand extends Command.Service<UseReplyCommand>()('questions-island/UseReply', {
  args: { id: Schema.String, messageId: Schema.String },
  success: QuestionsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id, messageId }) =>
        client.invoke(questionsAnswer, { id: questionIdOf(id), fromMessageId: messageId }).pipe(
          Effect.match({
            onSuccess: () => QuestionsMessage.Answered({ id }),
            onFailure: error => QuestionsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** Where the viewer last read the pinned thread: the card's own baseline, so both name the same rows as new. */
export class ReadThreadSeen extends Command.Service<ReadThreadSeen>()('questions-island/ReadThreadSeen', {
  args: { thread: Schema.String },
  success: QuestionsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ thread }) =>
        client.invoke(threadsSeen, { thread }).pipe(
          Effect.map(seen => QuestionsMessage.SawThread({ thread, at: seen.at })),
          Effect.orElseSucceed(() => QuestionsMessage.SawThread({ thread, at: null })),
        )
    }),
  )
}

/** This device's last look at the list, read then moved to now: the next open marks what changed since. */
const seenKey = 'maocode.questions.seen'
export const ReadSeen = Command.make('ReadSeen', { args: {} }, () =>
  Effect.sync(() => {
    const previous = Number(globalThis.localStorage?.getItem(seenKey) ?? 0) || 0
    try {
      globalThis.localStorage?.setItem(seenKey, String(Date.now()))
    } catch {
      // A browser that refuses storage (private mode) simply never draws the marker.
    }
    return QuestionsMessage.Saw({ at: previous })
  }),
)

const styles = {
  panel: css.class({ display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%', padding: 2 }),
  /** One left edge: the title, the filters and the list share the 720 px column, nothing sits at the page's edge. */
  column: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    width: '100%',
    maxWidth: '720px',
    marginInline: 'auto',
    minWidth: 0,
    minHeight: 0,
    flex: '1 1 auto',
  }),
  header: css.class({ display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }),
  title: css.class({ margin: 0, fontSize: 'lg', fontWeight: 'semibold', flex: 'none' }),
  // The search sits beside the title, so the filter bar stays one row on a phone.
  search: css.class({
    boxSizing: 'border-box',
    flex: '1 1 120px',
    minWidth: 0,
    maxWidth: '260px',
    height: '28px',
    marginInlineStart: 'auto',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'bg',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    _placeholder: { color: 'fg-subtle' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent', outlineOffset: '-1px' },
    phone: { height: '44px', fontSize: 'field' },
  }),
  filters: css.class({ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'nowrap', minWidth: 0 }),
  /** On a phone the tabs take the row's width and the direction select keeps its own size beside them. */
  tabs: css.class({
    flex: 'none',
    minWidth: 0,
    phone: {
      flex: '1 1 auto',
      '& > [role="group"]': { width: '100%', flexWrap: 'nowrap' },
      '& > [role="group"] > button': { flex: '1 1 auto', paddingInline: 0.5 },
    },
  }),
  // GitHub's list rhythm: one 720 px lane, a 44-48 px row, the state in one fixed column, sections that fold.
  frame: css.class({ display: 'flex', flexDirection: 'column', minWidth: 0, overflowY: 'auto' }),
  list: css.class({ display: 'flex', flexDirection: 'column', margin: 0, padding: 0, listStyle: 'none' }),
  /** A group's header ("Needs you (3)"): the state said once, not on every row under it. */
  // "◆ Needs you 3 · 1 new since Mon 12:44": its state glyph in the rows' 16 px mark column, then the words, tight.
  group: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 0.5,
    margin: 0,
    paddingTop: 2,
    paddingBottom: 0.5,
    fontSize: 'xs',
    fontWeight: 'semibold',
    color: 'fg',
    '&:first-child': { paddingTop: 0 },
  }),
  groupCount: css.class({ color: 'fg-muted', fontWeight: 'medium', fontVariantNumeric: 'tabular-nums' }),
  groupNew: css.class({ color: 'fg-subtle', fontWeight: 'normal' }),
  /** The rows' mark column: 16 px, the group's state glyph or a row's new dot centred in it. */
  markCell: css.class({ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: 'none', width: '16px', alignSelf: 'stretch' }),
  // DESIGN's state marks, one per group: a diamond waits on you, a check is done, a ring is everything else.
  groupMark: css.class({
    flex: 'none',
    width: '8px',
    height: '8px',
    borderRadius: 'full',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
  }),
  groupMarkNeeds: css.class({ width: '7px', height: '7px', borderWidth: 0, borderRadius: 'px', backgroundColor: 'warning', transform: 'rotate(45deg)' }),
  groupMarkDone: css.class({ borderColor: 'success', backgroundColor: 'success' }),
  /** "3 new since Dec 7", then "Earlier": a thin labelled rule inside a group, never a caption floating above it. */
  divider: css.class({ display: 'flex', alignItems: 'center', gap: 1, paddingBlock: 0.75, paddingInlineStart: '16px', fontSize: '2xs', color: 'fg-subtle' }),
  dividerLine: css.class({ flex: 1, height: '1px', backgroundColor: 'border' }),
  row: css.class({
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    // The open row is one bounded block on the rows' own edges: its question, answer area and actions in one hairline.
    '&[data-open="true"]': { borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'md', marginBlock: 0.5 },
  }),
  // Two lines, 44-48 px: the question, then who asked, where, when and the state, one short text block.
  rowHead: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 0,
    width: '100%',
    minHeight: '48px',
    paddingBlock: 0.5,
    paddingInline: 0,
    border: 'none',
    backgroundColor: 'transparent',
    color: 'inherit',
    textAlign: 'left',
    font: 'inherit',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent', outlineOffset: '-2px' },
    '[data-open="true"] > &': { _hover: { backgroundColor: 'transparent' } },
  }),
  /** Closed rows point right, the open one down: a row reads as something that opens. */
  chevron: css.class({
    flex: 'none',
    width: '14px',
    height: '14px',
    marginInlineEnd: '8px',
    color: 'fg-subtle',
    transform: 'rotate(-90deg)',
    '[aria-expanded="true"] > &': { transform: 'none' },
  }),
  /** A 6 px dot hanging in the gutter left of a new row: the row's words keep the header's text edge. */
  newDot: css.class({
    flex: 'none',
    width: '6px',
    height: '6px',
    borderRadius: 'full',
    backgroundColor: 'accent',
    visibility: 'hidden',
    '&[data-question-new="true"]': { visibility: 'visible' },
  }),
  rowText: css.class({ flex: '1 1 0px', minWidth: 0, display: 'flex', flexDirection: 'column' }),
  question: css.class({
    fontSize: 'sm',
    color: 'fg',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    // The head trims a long question to keep the row rhythm; the open row shows every word in place.
    '&[data-open="true"]': { whiteSpace: 'normal', overflow: 'visible', textOverflow: 'clip', overflowWrap: 'anywhere' },
    // A phone has no state column to spare: the title wraps instead of losing its end.
    phone: { whiteSpace: 'normal', overflow: 'visible', textOverflow: 'clip', overflowWrap: 'anywhere' },
  }),
  metaLine: css.class({ display: 'flex', alignItems: 'baseline', gap: 0.75, flexWrap: 'wrap', fontSize: '2xs', minWidth: 0 }),
  meta: css.class({ color: 'fg-muted', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }),
  metaDot: css.class({ flex: 'none', color: 'fg-subtle' }),
  /** The state rides the meta line, next to the title, never a column at the lane's far edge. */
  status: css.class({
    flex: 'none',
    color: 'fg-muted',
    whiteSpace: 'nowrap',
    fontVariantNumeric: 'tabular-nums',
    '&[data-tone="waiting"]': { color: 'warning' },
    '&[data-tone="history"]': { color: 'fg-subtle' },
  }),
  // The open row's body starts at the question's own text edge.
  // The open row's body starts on the question's text edge, past the 16 px mark column.
  body: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, paddingInlineStart: '16px', paddingInlineEnd: '12px', paddingBottom: 1.5 }),
  answerArea: css.class({ display: 'flex', flexDirection: 'column', gap: 1 }),
  answeredBy: css.class({ margin: 0, fontSize: '2xs', color: 'fg-muted' }),
  detail: css.class({ margin: 0, fontSize: 'xs', color: 'fg-muted', overflowWrap: 'anywhere' }),
  links: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1, margin: 0, padding: 0, listStyle: 'none' }),
  // A linked revision is a link, as on the card: the link colour, underlined on hover.
  link: css.class({
    padding: 0,
    border: 'none',
    backgroundColor: 'transparent',
    color: 'accent',
    font: 'inherit',
    fontSize: 'xs',
    fontVariantNumeric: 'tabular-nums',
    textDecorationLine: 'none',
    textUnderlineOffset: '2px',
    cursor: 'pointer',
    _hover: { textDecorationLine: 'underline' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent', outlineOffset: '2px' },
  }),
  choice: css.class({
    display: 'flex',
    alignItems: 'flex-start',
    gap: 1.5,
    width: '100%',
    minHeight: '32px',
    // The ring starts on the question's text edge: the row reaches back over its own 8 px padding and hairline.
    marginInlineStart: '-9px',
    paddingInline: 1,
    paddingBlock: 0.5,
    textAlign: 'left',
    font: 'inherit',
    fontSize: 'sm',
    color: 'inherit',
    cursor: 'pointer',
    borderRadius: 'sm',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'transparent',
    backgroundColor: 'transparent',
    _hover: { backgroundColor: 'bg-hover' },
    '&[aria-pressed="true"]': { borderColor: 'accent', backgroundColor: 'bg-raised' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent' },
    phone: { minHeight: '44px' },
  }),
  /** A radio row: a ring, filled with the accent once picked, so the one-of-two decision reads as a choice. */
  choiceDot: css.class({
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '14px',
    height: '14px',
    marginTop: 0.25,
    borderWidth: '1.5px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'full',
  }),
  choiceDotOn: css.class({ borderWidth: '5px', borderColor: 'accent' }),
  choiceBody: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0 }),
  choiceLabel: css.class({ fontSize: 'sm', color: 'fg' }),
  choiceText: css.class({ fontSize: '2xs', color: 'fg-muted' }),
  proposal: css.class({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 1,
    padding: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'bg-muted',
  }),
  proposalText: css.class({ margin: 0, fontSize: 'sm', color: 'fg', overflowWrap: 'anywhere' }),
  input: css.class({
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '44px',
    padding: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'bg',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent', outlineOffset: '-1px' },
    touch: { resize: 'none' },
  }),
  // Answer and Skip share one right-aligned line, 28-32 px on a pointer and 44 on touch.
  actions: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 1, minHeight: '28px', phone: { minHeight: '44px' } }),
  action: css.class({
    minHeight: '28px',
    minWidth: '28px',
    paddingInline: 1.5,
    borderRadius: 'sm',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'xs',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    '&[disabled]': { opacity: 0.5, cursor: 'default' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent' },
    phone: { minHeight: '44px', minWidth: '44px', fontSize: 'sm' },
  }),
  primary: css.class({
    minHeight: '28px',
    minWidth: '28px',
    paddingInline: 1.5,
    borderRadius: 'sm',
    borderWidth: '1px',
    borderStyle: 'solid',
    // Filled accent once there is something to send: the one primary action of the open row.
    borderColor: 'accent',
    backgroundColor: 'accent',
    color: 'accent-fg',
    font: 'inherit',
    fontSize: 'xs',
    cursor: 'pointer',
    _hover: { opacity: 0.9 },
    // Nothing to send yet: quieter than Skip, a hairline and muted words rather than a greyed fill.
    '&[disabled]': { backgroundColor: 'transparent', borderColor: 'border', color: 'fg-subtle', opacity: 1, cursor: 'default' },
    '&:focus-visible': { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent' },
    phone: { minHeight: '44px', minWidth: '44px', fontSize: 'sm' },
  }),
  notice: css.class({ fontSize: '2xs', color: 'fg-muted' }),
  error: css.class({ fontSize: 'xs', color: 'danger' }),
  empty: css.class({ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 1, padding: 2, fontSize: 'sm', color: 'fg-muted' }),
}

const groupOfPick = (value: string): Group => (value === 'answered' || value === 'history' ? value : 'open')

const QuestionsModel = Schema.Struct({
  url: QuestionsUrlValues,
  board: Schema.NullOr(QuestionBoardSchema),
  threads: Schema.Array(ThreadRef),
  drafts: Schema.Record(Schema.String, Draft),
  open: Schema.Array(Schema.String),
  loaded: Schema.Boolean,
  error: Schema.String,
  /** When the list was read: the clock the rows' relative times count from. */
  now: Schema.Number,
  /** When this device last opened the panel: the baseline for the list across threads, 0 on a first visit. */
  lastSeen: Schema.Number,
  /** The pinned thread whose last read was asked for, and that read (`threads.seen`, null when never read). */
  seenThread: Schema.String,
  threadSeen: Schema.NullOr(Schema.Number),
})
type QuestionsModel = typeof QuestionsModel.Type

const QuestionsDef = Html.component({ name: 'Questions', model: QuestionsModel, message: QuestionsMessage, events: IslandEvents })

const draftOf = (model: QuestionsModel, id: string): Draft => model.drafts[id] ?? { selected: [], custom: '' }

const toggled = (row: QuestionRow, draft: Draft, label: string): Draft => {
  const on = draft.selected.includes(label)
  const selected = on ? draft.selected.filter(each => each !== label) : row.multiSelect ? [...draft.selected, label] : [label]
  return { ...draft, selected }
}

/** The words beside a row, and the one tone its state reads in: attention, a result, or the quiet past. */
const stateOf = (row: QuestionRow) => ({ text: QuestionState.text(row), tone: QuestionState.tone(row) })

/** Where a row was asked, only when the list spans threads: a panel pinned to one thread never repeats its title. */
const titleOf = (model: QuestionsModel, threadId: string | null): string =>
  threadId === null || model.url.thread !== '' ? '' : (model.threads.find(thread => thread.id === threadId)?.title ?? '')

/** The row's one meta line: who asked, where and when, never an eyebrow above the question. */
const metaOf = (model: QuestionsModel, row: QuestionRow): string =>
  [QuestionNames.asker(row, model.board?.viewer ?? ''), titleOf(model, row.threadId), row.age].filter(piece => piece !== '').join(' · ')

/** Who settled an answered row, and when: "You answered · 12m", a date past a day. */
const answeredByOf = (model: QuestionsModel, row: QuestionRow): string => {
  if (row.answer === null) return ''
  return `${QuestionNames.of(row.answer.by, model.board?.viewer ?? '')} answered · ${TextKit.recent({ now: model.now, at: row.answer.at })}`
}

/**
 * The open tab's groups: what waits on the person, what they asked for, and the rest, each said once in its header
 * ("Needs you (3)") instead of on every row. The other tabs are one group the tab already names.
 */
const sectionOf = (row: QuestionRow): { readonly id: string; readonly title: string } =>
  row.needsPerson
    ? { id: 'needs', title: 'Needs you' }
    : row.direction === 'me-asked'
      ? { id: 'asked', title: 'You asked' }
      : { id: 'waiting', title: 'Waiting' }

const sectionsOf = (
  rows: ReadonlyArray<QuestionRow>,
  status: Group,
): ReadonlyArray<{ readonly id: string; readonly title: string; readonly rows: ReadonlyArray<QuestionRow> }> => {
  if (status !== 'open') return [{ id: status, title: status === 'answered' ? 'Answered' : 'History', rows }]
  const order = ['needs', 'asked', 'waiting']
  return order.flatMap(id => {
    const members = rows.filter(row => sectionOf(row).id === id)
    const first = members[0]
    return first === undefined ? [] : [{ id, title: sectionOf(first).title, rows: members }]
  })
}

/** A row's state word, unless its group or tab already says it: "Needs you" under its header, "Answered" on its tab. */
const statedBy = (section: string, text: string): boolean => (section === 'needs' && text === 'Needs you') || (section === 'answered' && text === 'Answered')

/** The link a row presses: a revision the graph opens on, never a plan or a change request. */
const revisionLink = (row: QuestionRow): boolean => row.link !== null && ['change', 'commit', 'revset'].includes(row.link.kind)

/** Read the pinned thread's last read once per thread: a later read must not move the baseline under the person. */
const seenRead = (model: QuestionsModel, thread: string) => (thread === '' || thread === model.seenThread ? [] : [ReadThreadSeen.make({ thread })])

export const QuestionsNoDeps = QuestionsDef.make({
  init: $ =>
    $.set({
      url: { ...questionsUrl.defaults },
      board: null,
      threads: [],
      drafts: {},
      open: [],
      loaded: false,
      error: '',
      now: 0,
      lastSeen: 0,
      seenThread: '',
      threadSeen: null,
    }).run(
      ReadSeen.make(),
      ReadOpening.make(),
      LoadBoard.make({ thread: '' }),
      questionsUrl.load(values => QuestionsMessage.ReadUrl(values)),
    ),
  update: {
    // A tab, a direction and a search all read the board that is already here: one read per thread, no refetch per filter.
    ReadUrl: ($, values) => {
      // The thread the panel was opened on is the panel's own state until the URL names another: a read never drops it.
      const thread = values.thread === '' ? $.model.url.thread : values.thread
      const url = { ...values, thread, item: values.item === '' ? $.model.url.item : values.item }
      return $.evolve({ url }).run(LoadBoard.make({ thread }), ...seenRead($.model, thread))
    },
    Opened: ($, { thread, item }) => {
      const opened = $.model.url.thread === '' ? thread : $.model.url.thread
      const url = { ...$.model.url, thread: opened, item: $.model.url.item === '' ? item : $.model.url.item }
      return $.evolve({
        url,
        open: item === '' ? $.model.open : [...$.model.open.filter(each => each !== item), item],
      }).run(questionsUrl.save(url), LoadBoard.make({ thread: opened }), ...seenRead($.model, opened))
    },
    Loaded: ($, { board, threads, now }) => $.evolve({ board, threads: threads ?? [], now: now ?? 0, loaded: true, error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message, loaded: true }),
    Searched: ($, { value }) => $.evolve({ url: { ...$.model.url, q: value } }).run(questionsUrl.save({ ...$.model.url, q: value })),
    Filtered: ($, { status }) => $.evolve({ url: { ...$.model.url, status } }).run(questionsUrl.save({ ...$.model.url, status })),
    Directed: ($, { direction }) => $.evolve({ url: { ...$.model.url, direction } }).run(questionsUrl.save({ ...$.model.url, direction })),
    Cleared: ($, _) => {
      const url = { ...$.model.url, q: '', direction: 'all' as const }
      return $.evolve({ url }).run(questionsUrl.save(url))
    },
    ToggledRow: ($, { id }) =>
      $.evolve({ open: $.model.open.includes(id) ? $.model.open.filter(each => each !== id) : [...$.model.open, id] }).run(
        questionsUrl.save({ ...$.model.url, item: $.model.open.includes(id) ? '' : id }),
      ),
    Choice: ($, { id, label }) => {
      const row = $.model.board?.rows.find(each => each.id === id)
      if (row === undefined) return $
      return $.evolve({ drafts: { ...$.model.drafts, [id]: toggled(row, draftOf($.model, id), label) } })
    },
    Typed: ($, { id, text }) => $.evolve({ drafts: { ...$.model.drafts, [id]: { ...draftOf($.model, id), custom: text } } }),
    Answer: ($, { id }) => {
      const draft = draftOf($.model, id)
      // A disabled Answer says why and does nothing: nothing chosen, nothing typed.
      if (draft.selected.length === 0 && draft.custom.trim() === '') return $
      return $.run(AnswerQuestion.make({ id, selected: draft.selected, custom: draft.custom }))
    },
    Skip: ($, { id }) => $.run(AnswerQuestion.make({ id, selected: [], custom: '' })),
    UseReply: ($, { id, messageId }) => $.run(UseReplyCommand.make({ id, messageId })),
    OpenedLink: ($, { threadId, revision }) =>
      $.emit(IslandEvents.OpenPanel({ kind: 'vcs-history', params: threadId === '' ? { revision } : { threadId, revision } })),
    Answered: ($, { id }) =>
      $.evolve({ drafts: { ...$.model.drafts, [id]: { selected: [], custom: '' } } }).run(LoadBoard.make({ thread: $.model.url.thread })),
    Saw: ($, { at }) => $.evolve({ lastSeen: at }),
    SawThread: ($, { thread, at }) => $.evolve({ seenThread: thread, threadSeen: at }),
  },
  subscriptions: () => [Subscription.make('questionsUrl', questionsUrl.changes.pipe(Stream.map(values => QuestionsMessage.ReadUrl(values))))],
  view: (h, model) => {
    const rows = model.board?.rows ?? []
    const matches = matching(rows, model.url)
    const shown = matches.filter(row => groupOf(row) === model.url.status)
    const countOf = (group: Group) => matches.filter(row => groupOf(row) === group).length
    const active = groups.find(group => group.id === model.url.status) ?? { id: 'open', title: 'Open', empty: 'No open questions.' }
    // One baseline: a panel pinned to a thread counts from the viewer's last read of it, as the thread's card does; the
    // list across threads counts from this device's last look at the panel.
    const baseline = model.url.thread === '' ? model.lastSeen : (model.threadSeen ?? 0)
    // The card's own rule (ContextCards.isNew), so the panel and the card count the same rows as new.
    const isNew = (row: QuestionRow): boolean => ContextCards.isNew({ at: row.updatedAt, since: baseline === 0 ? null : baseline })
    const since = baseline === 0 ? '' : TextKit.moment({ at: baseline, now: model.now })
    const dividerView = (label: string, marker: string) =>
      h.li
        .key(`divider:${marker}`)
        .class(styles.divider)
        .attr('data-questions-divider', marker)
        .children(h.span.children(label), h.span.class(styles.dividerLine).attr('aria-hidden', 'true'))
    const rowView = (row: QuestionRow, section: string) => {
      const expanded = model.open.includes(row.id)
      const draft = draftOf(model, row.id)
      const canSubmit = draft.selected.length > 0 || draft.custom.trim() !== ''
      const state = stateOf(row)
      const proposal =
        row.proposal === null ? null : [...row.proposal.selected, ...(row.proposal.custom === null ? [] : [`“${row.proposal.custom}”`])].join(', ')
      const answerable = row.source === 'question' && row.status === 'open'
      const stated = statedBy(section, state.text)
      const fresh = isNew(row)
      return h.li
        .key(row.id)
        .class(styles.row)
        .attr('data-question-item', row.id)
        .attr('data-open', expanded ? 'true' : 'false')
        .children(
          h.button
            .attr('type', 'button')
            .attr('data-question-row', row.id)
            .attr('data-question-group', groupOf(row))
            .attr('data-question-source', row.source)
            .class(styles.rowHead)
            .attr('aria-expanded', expanded ? 'true' : 'false')
            .on('click', () => QuestionsMessage.ToggledRow({ id: row.id }))
            .children(
              h.span
                .class(styles.markCell)
                .attr('aria-hidden', 'true')
                .children(h.span.class(styles.newDot).attr('data-question-new', fresh ? 'true' : 'false')),
              fresh ? h.span.class(srOnly).children('New') : null,
              h.span.class(styles.rowText).children(
                h.span
                  .class(styles.question)
                  .attr('data-open', expanded ? 'true' : 'false')
                  .children(row.text),
                h.span
                  .class(styles.metaLine)
                  .children(
                    h.span.class(styles.meta).attr('data-question-meta', '').children(metaOf(model, row)),
                    ...(stated
                      ? []
                      : [
                          h.span.class(styles.metaDot).attr('aria-hidden', 'true').children('·'),
                          h.span.class(styles.status).attr('data-tone', state.tone).attr('data-question-state', '').children(state.text),
                        ]),
                  ),
              ),
              h.span.class(`${styles.chevron} ${iconMasks.chevronDown}`).attr('aria-hidden', 'true'),
            ),
          expanded
            ? h.div.class(styles.body).children(
                row.detail === '' ? null : h.p.class(styles.detail).children(row.detail),
                row.answer === null ? null : h.p.class(styles.answeredBy).attr('data-question-answered-by', '').children(answeredByOf(model, row)),
                row.links.length === 0
                  ? null
                  : h.ul
                      .class(styles.links)
                      .attr('aria-label', 'Linked work')
                      .children(
                        ...row.links.map((link, index) =>
                          h.li.key(`${link.kind}:${link.value}:${String(index)}`).children(
                            row.link !== null && revisionLink(row) && link.kind === row.link.kind && link.value === row.link.value
                              ? h.button
                                  .attr('type', 'button')
                                  .attr('data-question-link', link.value)
                                  .class(styles.link)
                                  .on('click', () => QuestionsMessage.OpenedLink({ threadId: row.threadId ?? model.url.thread, revision: link.value }))
                                  .children(`${link.kind} ${row.link.label ?? link.value}`)
                              : h.span.class(styles.link).children(`${link.kind} ${link.value}${link.label === undefined ? '' : ` · ${link.label}`}`),
                          ),
                        ),
                      ),
                answerable
                  ? h.div
                      .class(styles.answerArea)
                      .attr('data-question-answer', row.id)
                      .children(
                        ...row.options.map(option =>
                          h.button
                            .key(option.label)
                            .attr('type', 'button')
                            .attr('aria-pressed', draft.selected.includes(option.label) ? 'true' : 'false')
                            .attr('data-question-choice', option.label)
                            .class(styles.choice)
                            .on('click', () => QuestionsMessage.Choice({ id: row.id, label: option.label }))
                            .children(
                              h.span
                                .class(draft.selected.includes(option.label) ? `${styles.choiceDot} ${styles.choiceDotOn}` : styles.choiceDot)
                                .attr('aria-hidden', 'true'),
                              h.span
                                .class(styles.choiceBody)
                                .children(
                                  h.span.class(styles.choiceLabel).children(option.label),
                                  ...(option.description === null ? [] : [h.span.class(styles.choiceText).children(option.description)]),
                                ),
                            ),
                        ),
                        proposal === null
                          ? null
                          : h.div.class(styles.proposal).children(
                              h.p.class(styles.proposalText).children(proposal),
                              h.button
                                .attr('type', 'button')
                                .class(styles.primary)
                                .attr('data-question-use-reply', row.proposal?.messageId ?? '')
                                .on('click', () => QuestionsMessage.UseReply({ id: row.id, messageId: row.proposal?.messageId ?? '' }))
                                .children('Use this reply'),
                            ),
                        ...(row.allowCustom
                          ? [
                              h.textarea
                                .attr('aria-label', 'Your answer')
                                .attr('rows', '2')
                                .attr('placeholder', row.options.length === 0 ? 'Your answer' : 'Or type your own answer')
                                .class(styles.input)
                                .value(draft.custom)
                                .on('input', ({ value }) => QuestionsMessage.Typed({ id: row.id, text: value })),
                            ]
                          : []),
                        h.div.class(styles.actions).children(
                          h.button
                            .attr('type', 'button')
                            .class(styles.primary)
                            .attr('disabled', canSubmit ? undefined : '')
                            .attr('data-question-submit', row.id)
                            .on('click', () => QuestionsMessage.Answer({ id: row.id }))
                            .children('Answer'),
                          h.button
                            .attr('type', 'button')
                            .attr('data-question-skip', row.id)
                            .class(styles.action)
                            .on('click', () => QuestionsMessage.Skip({ id: row.id }))
                            .children('Skip'),
                        ),
                      )
                  : null,
              )
            : [],
        )
    }
    const body = () => {
      if (!model.loaded) return h.p.class(styles.notice).children('Reading the questions…')
      if (rows.length === 0)
        return h.div
          .class(styles.empty)
          .attr('data-questions-empty', '')
          .children('Nothing asked yet. An agent asks with `questions.ask`, and its question waits for your answer here.')
      const filtered = model.url.q !== '' || model.url.direction !== 'all'
      if (shown.length === 0)
        return h.div
          .class(styles.empty)
          .attr('data-questions-empty', '')
          .children(
            filtered ? 'No question matches these filters.' : active.empty,
            filtered
              ? h.button
                  .attr('type', 'button')
                  .class(styles.action)
                  .attr('data-questions-clear', '')
                  .on('click', () => QuestionsMessage.Cleared())
                  .children('Clear filters')
              : null,
          )
      return h.div
        .class(styles.frame)
        .attr('data-questions-list', '')
        .children(
          ...sectionsOf(shown, model.url.status).map(section => {
            const fresh = section.rows.filter(isNew)
            const earlier = section.rows.filter(row => !isNew(row))
            return h.section
              .key(section.id)
              .attr('data-questions-group', section.id)
              .attr('aria-label', section.title)
              .children(
                // Every group, on every tab, says its state, its count and what is new once, in its own header
                // ("◆ Needs you 3 · 1 new since Mon 12:44"); "Earlier" is the one rule inside it.
                h.h3
                  .class(styles.group)
                  .attr('data-questions-group-head', section.id)
                  .children(
                    h.span
                      .class(styles.markCell)
                      .attr('aria-hidden', 'true')
                      .children(
                        h.span.class(
                          section.id === 'needs'
                            ? `${styles.groupMark} ${styles.groupMarkNeeds}`
                            : section.id === 'answered'
                              ? `${styles.groupMark} ${styles.groupMarkDone}`
                              : styles.groupMark,
                        ),
                      ),
                    section.title,
                    h.span.class(styles.groupCount).children(String(section.rows.length)),
                    ...(fresh.length === 0
                      ? []
                      : [
                          h.span
                            .class(styles.groupNew)
                            .attr('data-questions-new', section.id)
                            .children(`· ${String(fresh.length)} new since ${since}`),
                        ]),
                  ),
                h.ul
                  .class(styles.list)
                  .children(
                    ...fresh.map(row => rowView(row, section.id)),
                    ...(fresh.length === 0 || earlier.length === 0 ? [] : [dividerView('Earlier', `${section.id}-earlier`)]),
                    ...earlier.map(row => rowView(row, section.id)),
                  ),
              )
          }),
        )
    }
    return h.section
      .attr('data-questions-panel', '')
      .attr('aria-label', 'Questions')
      .class(styles.panel)
      .children(
        h.div.class(styles.column).children(
          h.div.class(styles.header).children(
            h.h2.class(styles.title).children('Questions'),
            h.input
              .attr('type', 'search')
              .attr('aria-label', 'Search questions')
              .attr('placeholder', 'Search')
              .class(styles.search)
              .value(model.url.q)
              .on('input', ({ value }) => QuestionsMessage.Searched({ value })),
          ),
          h.div.class(styles.filters).children(
            h.div.class(styles.tabs).children(
              PanelParts.segmented(h, {
                label: 'Status',
                value: model.url.status,
                options: groups.map(group => ({ value: group.id, label: `${group.title} (${countOf(group.id)})` })),
                onPick: status => QuestionsMessage.Filtered({ status: groupOfPick(status) }),
                marker: 'data-questions-status',
              }),
            ),
            // Direction is one small dropdown (Everyone / Asked you / You asked), the page's own select, never a native one.
            h.span.attr('data-questions-direction', model.url.direction).children(
              SelectField(h, {
                key: 'direction',
                props: {
                  id: 'questions-direction',
                  label: 'Direction',
                  value: model.url.direction,
                  options: [
                    { value: 'all', label: 'Everyone' },
                    { value: 'asked-me', label: 'Asked you' },
                    { value: 'me-asked', label: 'You asked' },
                  ],
                },
                onEmit: ({ value }) => QuestionsMessage.Directed({ direction: directionOf(value) }),
              }),
            ),
          ),
          model.error === '' ? [] : h.p.attr('role', 'alert').attr('data-questions-error', '').class(styles.error).children(model.error),
          body(),
        ),
      )
  },
})

/** The panel on Effect UI: the read and the answer go through the page's own connection. */
export const Questions = QuestionsNoDeps.pipe(
  Component.provide([ReadOpening.layer, LoadBoard.layer, AnswerQuestion.layer, UseReplyCommand.layer, ReadThreadSeen.layer], { local: true }),
)

export default { component: Questions, events: IslandEvents } satisfies IslandModule
