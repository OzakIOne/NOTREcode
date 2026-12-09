import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { TextKit } from '@maocode/runtime-contracts/text'
import { threadsList } from '@maocode/threads/contracts'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { KernelClient } from '@maocode/web-plugin/client'
import { describeError } from '@maocode/web-plugin/errors'
import { iconMasks } from '@maocode/web-plugin/icons'
import { PanelParts } from '@maocode/web-plugin/panel'
import { PanelUrl } from '@maocode/web-plugin/url-state'
import { Effect, Schema, Stream } from 'effect'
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
  /** This device's last look at the list: what the "New since" marker counts from. */
  Saw: { at: Schema.Number },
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

/** `questions.answer`: the person's choice, or a skip with nothing chosen. */
export class AnswerQuestion extends Command.Service<AnswerQuestion>()('questions-island/Answer', {
  args: { id: Schema.String, selected: Schema.Array(Schema.String), custom: Schema.String },
  success: QuestionsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id, selected, custom }) => {
        const text = custom.trim()
        const input = text === '' ? { id, selected } : { id, selected, custom: text }
        return client.invoke(questionsAnswer, input).pipe(
          Effect.match({
            onSuccess: question => QuestionsMessage.Answered({ id: question.id }),
            onFailure: error => QuestionsMessage.Failed({ message: describeError(error) }),
          }),
        )
      }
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
        client.invoke(questionsAnswer, { id, fromMessageId: messageId }).pipe(
          Effect.match({
            onSuccess: question => QuestionsMessage.Answered({ id: question.id }),
            onFailure: error => QuestionsMessage.Failed({ message: describeError(error) }),
          }),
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
  panel: css.class({ display: 'flex', flexDirection: 'column', gap: 2, minHeight: 0, height: '100%', padding: 2 }),
  header: css.class({ display: 'flex', alignItems: 'baseline', gap: 2, minWidth: 0 }),
  title: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'medium', flex: 'none' }),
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
  /** The filters sit in the list's lane, not across the panel: a control lines up with the rows it filters. */
  lane: css.class({ display: 'flex', width: '100%', maxWidth: '720px', marginInline: 'auto', minWidth: 0 }),
  /** Direction is one small dropdown (Everyone / Asked you / You asked), never a second row of chips. */
  direction: css.class({
    boxSizing: 'border-box',
    flex: 'none',
    maxWidth: '150px',
    height: '32px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'bg',
    color: 'fg',
    font: 'inherit',
    fontSize: 'xs',
    cursor: 'pointer',
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent' },
    phone: { height: '44px', fontSize: 'field' },
  }),
  // GitHub's list rhythm: one 720 px lane, a 44-48 px row, the state in one fixed column, sections that fold.
  frame: css.class({ display: 'flex', flexDirection: 'column', width: '100%', maxWidth: '720px', marginInline: 'auto', minWidth: 0, overflowY: 'auto' }),
  list: css.class({ display: 'flex', flexDirection: 'column', margin: 0, padding: 0, listStyle: 'none' }),
  row: css.class({ borderBottomWidth: '1px', borderBottomStyle: 'solid', borderBottomColor: 'border' }),
  // Two lines, 44-48 px: the question, then who asked, where and when, with the state in its own column.
  rowHead: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1.5,
    width: '100%',
    minHeight: '48px',
    paddingBlock: 0.5,
    border: 'none',
    backgroundColor: 'transparent',
    color: 'inherit',
    textAlign: 'left',
    font: 'inherit',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent', outlineOffset: '-2px' },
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
  }),
  meta: css.class({ fontSize: '2xs', color: 'fg-muted', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  status: css.class({
    flex: '0 0 110px',
    fontSize: '2xs',
    color: 'fg-muted',
    textAlign: 'right',
    whiteSpace: 'nowrap',
    fontVariantNumeric: 'tabular-nums',
    '&[data-tone="waiting"]': { color: 'warning' },
    '&[data-tone="history"]': { color: 'fg-subtle' },
    // A phone gives the question the column's spare width: the state is one short word.
    phone: { flexBasis: '84px' },
  }),
  /** A section: the open group's header, and each settled group folded to the same shape (GitHub's resolved row). */
  section: css.class({ display: 'flex', alignItems: 'center', gap: 0.75, minHeight: '36px', paddingInline: 1, color: 'fg-muted', fontSize: 'xs' }),
  sectionButton: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 0.75,
    width: '100%',
    minHeight: '36px',
    paddingInline: 1,
    border: 'none',
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    fontSize: 'xs',
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent', outlineOffset: '-2px' },
    phone: { minHeight: '44px' },
  }),
  sectionLabel: css.class({ flex: 'none' }),
  sectionCount: css.class({ flex: 'none', color: 'fg-subtle', fontVariantNumeric: 'tabular-nums' }),
  sectionNew: css.class({ marginInlineStart: 'auto', color: 'fg-subtle', fontSize: '2xs' }),
  body: css.class({ display: 'flex', flexDirection: 'column', gap: 1, paddingInline: 1.5, paddingBottom: 1.5 }),
  detail: css.class({ margin: 0, fontSize: 'xs', color: 'fg-muted', overflowWrap: 'anywhere' }),
  links: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1, margin: 0, padding: 0, listStyle: 'none' }),
  link: css.class({
    padding: 0,
    border: 'none',
    backgroundColor: 'transparent',
    color: 'accent-ink',
    fontFamily: 'mono',
    fontSize: '2xs',
    textDecorationLine: 'underline',
    textUnderlineOffset: '2px',
    cursor: 'pointer',
    _hover: { color: 'accent' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent', outlineOffset: '2px' },
  }),
  choice: css.class({
    display: 'block',
    width: '100%',
    minHeight: '40px',
    paddingInline: 2,
    paddingBlock: 1,
    textAlign: 'left',
    font: 'inherit',
    fontSize: 'sm',
    color: 'inherit',
    cursor: 'pointer',
    borderRadius: 'sm',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    backgroundColor: 'transparent',
    '&[aria-pressed="true"]': { borderColor: 'accent', backgroundColor: 'bg-raised' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent' },
    phone: { minHeight: '44px' },
  }),
  choiceText: css.class({ display: 'block', fontSize: '2xs', color: 'fg-muted' }),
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
  }),
  // Answer and Skip share one right-aligned line, 28-32 px on a pointer and 44 on touch.
  actions: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 1, minHeight: '28px', phone: { minHeight: '44px' } }),
  why: css.class({ marginInlineEnd: 'auto', fontSize: '2xs', color: 'fg-subtle' }),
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
    borderColor: 'bg-inverse',
    backgroundColor: 'bg-inverse',
    color: 'fg-inverse',
    font: 'inherit',
    fontSize: 'xs',
    cursor: 'pointer',
    _hover: { opacity: 0.9 },
    '&[disabled]': { opacity: 0.5, cursor: 'default' },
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
  /** When this device last opened the panel: the day the "New since" marker counts from, 0 on a first visit. */
  lastSeen: Schema.Number,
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
const wordsOf = {
  open: 'Open',
  answered: 'Answered',
  skipped: 'Skipped',
  withdrawn: 'Withdrawn',
  expired: 'Expired',
  decided: 'Decided',
  built: 'Built',
  landed: 'Landed',
  closed: 'Closed',
  declined: 'Declined',
} satisfies Record<QuestionRow['status'], string>

const stateOf = (row: QuestionRow) => {
  if (row.needsPerson) return { text: 'Needs you', tone: 'waiting' }
  return { text: wordsOf[row.status], tone: historyOf.has(row.status) ? 'history' : 'answered' }
}

/** Who asked it, relative to the person reading: the agent's name, or you for what you asked for. */
const askerOf = (row: QuestionRow): string => {
  if (row.direction === 'me-asked') return 'You'
  const who = row.participant ?? ''
  if (who.startsWith('agent:')) return who.slice('agent:'.length)
  if (who.startsWith('person:')) return 'You'
  return who
}

const titleOf = (model: QuestionsModel, threadId: string | null): string =>
  threadId === null ? '' : (model.threads.find(thread => thread.id === threadId)?.title ?? '')

const ageOf = (row: QuestionRow, now: number): string => {
  const at = row.askedAt ?? row.updatedAt
  return at === null || now <= 0 ? '' : TextKit.age({ now, at, style: 'row' })
}

/** The row's one meta line: who asked, where and when, never an eyebrow above the question. */
const metaOf = (model: QuestionsModel, row: QuestionRow): string =>
  [askerOf(row), titleOf(model, row.threadId), ageOf(row, model.now)].filter(piece => piece !== '').join(' · ')

/** The link a row presses: a revision the graph opens on, never a plan or a change request. */
const revisionLink = (row: QuestionRow): boolean => row.link !== null && ['change', 'commit', 'revset'].includes(row.link.kind)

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
      return $.evolve({ url }).run(LoadBoard.make({ thread }))
    },
    Opened: ($, { thread, item }) => {
      const opened = $.model.url.thread === '' ? thread : $.model.url.thread
      const url = { ...$.model.url, thread: opened, item: $.model.url.item === '' ? item : $.model.url.item }
      return $.evolve({
        url,
        open: item === '' ? $.model.open : [...$.model.open.filter(each => each !== item), item],
      }).run(questionsUrl.save(url), LoadBoard.make({ thread: opened }))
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
  },
  subscriptions: () => [Subscription.make('questionsUrl', questionsUrl.changes.pipe(Stream.map(values => QuestionsMessage.ReadUrl(values))))],
  view: (h, model) => {
    const rows = model.board?.rows ?? []
    const matches = matching(rows, model.url)
    const shown = matches.filter(row => groupOf(row) === model.url.status)
    const countOf = (group: Group) => matches.filter(row => groupOf(row) === group).length
    const active = groups.find(group => group.id === model.url.status) ?? { id: 'open', title: 'Open', empty: 'No open questions.' }
    const newSince =
      model.lastSeen === 0 || !shown.some(row => (row.updatedAt ?? 0) > model.lastSeen)
        ? ''
        : `New since ${TextKit.day({ at: model.lastSeen, now: model.now })}`
    const rowView = (row: QuestionRow) => {
      const expanded = model.open.includes(row.id)
      const draft = draftOf(model, row.id)
      const canSubmit = draft.selected.length > 0 || draft.custom.trim() !== ''
      const state = stateOf(row)
      const proposal =
        row.proposal === null ? null : [...row.proposal.selected, ...(row.proposal.custom === null ? [] : [`“${row.proposal.custom}”`])].join(', ')
      const answerable = row.source === 'question' && row.status === 'open'
      return h.li
        .key(row.id)
        .class(styles.row)
        .attr('data-question-item', row.id)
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
              h.span.class(styles.rowText).children(
                h.span
                  .class(styles.question)
                  .attr('data-open', expanded ? 'true' : 'false')
                  .children(row.text),
                h.span.class(styles.meta).attr('data-question-meta', '').children(metaOf(model, row)),
              ),
              h.span.class(styles.status).attr('data-tone', state.tone).attr('data-question-state', '').children(state.text),
            ),
          expanded
            ? h.div.class(styles.body).children(
                row.detail === '' ? null : h.p.class(styles.detail).children(row.detail),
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
                                  .children(`${link.kind} ${link.value}`)
                              : h.span.class(styles.link).children(`${link.kind} ${link.value}${link.label === undefined ? '' : ` · ${link.label}`}`),
                          ),
                        ),
                      ),
                answerable
                  ? h.div
                      .class(styles.body)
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
                            .children(option.label, ...(option.description === null ? [] : [h.span.class(styles.choiceText).children(option.description)])),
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
                          canSubmit ? null : h.span.class(styles.why).children('Choose an option or type an answer'),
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
    const foldView = (group: (typeof groups)[number]) =>
      h.button
        .key(`fold:${group.id}`)
        .attr('type', 'button')
        .attr('data-questions-fold', group.id)
        .attr('aria-expanded', 'false')
        .class(styles.sectionButton)
        .on('click', () => QuestionsMessage.Filtered({ status: group.id }))
        .children(
          h.span.class(iconMasks.chevron).attr('aria-hidden', 'true'),
          h.span.class(styles.sectionLabel).children(group.title),
          h.span.class(styles.sectionCount).children(`(${countOf(group.id)})`),
        )
    /** The open group's own header: the same shape as the folds, so the settled groups read as sections of one list. */
    const sectionView = (group: (typeof groups)[number], count: number) =>
      h.div
        .key(`section:${group.id}`)
        .attr('data-questions-section', group.id)
        .class(styles.section)
        .children(
          h.span.class(iconMasks.chevron).style({ transform: 'rotate(90deg)' }).attr('aria-hidden', 'true'),
          h.span.class(styles.sectionLabel).children(group.title),
          h.span.class(styles.sectionCount).children(`(${count})`),
          newSince === '' ? null : h.span.class(styles.sectionNew).attr('data-questions-new', '').children(newSince),
        )
    const body = () => {
      if (!model.loaded) return h.p.class(styles.notice).children('Reading the questions…')
      if (rows.length === 0)
        return h.div
          .class(styles.empty)
          .attr('data-questions-empty', '')
          .children('Nothing asked yet. An agent asks with `questions.ask`, and its question waits for your answer here.')
      const folds = groups.filter(group => group.id !== model.url.status && countOf(group.id) > 0)
      const filtered = model.url.q !== '' || model.url.direction !== 'all'
      if (shown.length === 0 && folds.length === 0)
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
          sectionView(active, countOf(active.id)),
          shown.length === 0
            ? h.p.class(styles.notice).children(filtered ? 'No question matches these filters.' : active.empty)
            : h.ul.class(styles.list).children(...shown.map(rowView)),
          ...folds.map(foldView),
        )
    }
    return h.section
      .attr('data-questions-panel', '')
      .attr('aria-label', 'Questions')
      .class(styles.panel)
      .children(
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
        h.div.class(styles.lane).children(
          h.div.class(styles.filters).children(
            PanelParts.segmented(h, {
              label: 'Status',
              value: model.url.status,
              options: groups.map(group => ({ value: group.id, label: group.title })),
              onPick: status => QuestionsMessage.Filtered({ status: groupOfPick(status) }),
              marker: 'data-questions-status',
            }),
            h.select
              .attr('aria-label', 'Direction')
              .attr('data-questions-direction', model.url.direction)
              .class(styles.direction)
              .value(model.url.direction)
              .on('change', ({ value }) => QuestionsMessage.Directed({ direction: directionOf(value) }))
              .children(
                h.option
                  .attr('value', 'all')
                  .selected(model.url.direction === 'all')
                  .children('Everyone'),
                h.option
                  .attr('value', 'asked-me')
                  .selected(model.url.direction === 'asked-me')
                  .children('Asked you'),
                h.option
                  .attr('value', 'me-asked')
                  .selected(model.url.direction === 'me-asked')
                  .children('You asked'),
              ),
          ),
        ),
        model.error === '' ? [] : h.p.attr('role', 'alert').attr('data-questions-error', '').class(styles.error).children(model.error),
        body(),
      )
  },
})

/** The panel on Effect UI: the read and the answer go through the page's own connection. */
export const Questions = QuestionsNoDeps.pipe(
  Component.provide([ReadOpening.layer, LoadBoard.layer, AnswerQuestion.layer, UseReplyCommand.layer], { local: true }),
)

export default { component: Questions, events: IslandEvents } satisfies IslandModule
