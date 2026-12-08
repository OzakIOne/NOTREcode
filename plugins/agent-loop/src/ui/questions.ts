import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { KernelClient } from '@maocode/web-plugin/client'
import { describeError } from '@maocode/web-plugin/errors'
import { PanelUrl } from '@maocode/web-plugin/url-state'
import { Effect, Schema, Stream } from 'effect'
import { QuestionBoard as QuestionBoardSchema, type QuestionRow, questionsAnswer, questionsBoard } from '../question-contracts.ts'

/**
 * The Questions panel (`docs/research/thread-questions-2026-12-08.md` §8.3): the owner's "everything asked and
 * answered", one list. Questions read "Asked you" and the work items the workstream contributes "You asked"; the groups
 * are Open, Answered and History (what was skipped, withdrawn or expired folds away), and an open row answers in place
 * through `questions.answer` — the same command the timeline card and the CLI call, never a second composer. A proposed
 * chat reply gets one press: "Use this reply".
 *
 * Borrowed from GitHub's review threads (unresolved first, a resolved thread folds away) and Linear's issue list and
 * comments (a grouped list, a row that expands in place, filters in the URL). Every filter and the open row are the
 * panel's own URL state, so two Questions panels keep their own view, and the thread card opens one on a row.
 */

const Group = Schema.Literals(['all', 'open', 'answered', 'history'])
type Group = typeof Group.Type

const questionsUrlFields = {
  thread: Schema.String,
  item: Schema.String,
  status: Group,
  direction: Schema.Literals(['all', 'asked-me', 'me-asked']),
  q: Schema.String,
}
const QuestionsUrlValues = Schema.Struct(questionsUrlFields)

export const questionsUrl = PanelUrl.make({
  plugin: 'questions',
  fields: questionsUrlFields,
  defaults: { thread: '', item: '', status: 'all', direction: 'all', q: '' },
})

type QuestionsUrl = typeof questionsUrl.defaults

/** One open row's draft: the choices pressed and the words typed, kept per row so two rows never share a draft. */
const Draft = Schema.Struct({ selected: Schema.Array(Schema.String), custom: Schema.String })
type Draft = typeof Draft.Type

export const QuestionsMessage = UiSchema.TaggedEnum({
  /** The panel's URL state, as it opened or as Back and Forward left it. */
  ReadUrl: { thread: Schema.String, item: Schema.String, status: Group, direction: Schema.Literals(['all', 'asked-me', 'me-asked']), q: Schema.String },
  /** The params the panel was opened with: what the thread card pressed. */
  Opened: { thread: Schema.String, item: Schema.String },
  Loaded: { board: QuestionBoardSchema },
  Failed: { message: Schema.String },
  Searched: { value: Schema.String },
  Filtered: { status: Group },
  Directed: { direction: Schema.Literals(['all', 'asked-me', 'me-asked']) },
  ToggledRow: { id: Schema.String },
  Choice: { id: Schema.String, label: Schema.String },
  Typed: { id: Schema.String, text: Schema.String },
  Answer: { id: Schema.String },
  Skip: { id: Schema.String },
  UseReply: { id: Schema.String, messageId: Schema.String },
  OpenedThread: { threadId: Schema.String },
  Answered: { id: Schema.String },
})

const historyOf: ReadonlySet<string> = new Set(['skipped', 'withdrawn', 'expired', 'closed', 'declined'])

/** Which group a row reads in: what waits, what was answered, and everything settled (GitHub's unresolved first). */
const groupOf = (row: QuestionRow): Exclude<Group, 'all'> =>
  row.needsPerson || row.status === 'open' ? 'open' : historyOf.has(row.status) ? 'history' : 'answered'

/** The rows a search, a status group and a direction leave, in the projection's own order. */
const visible = (rows: ReadonlyArray<QuestionRow>, url: QuestionsUrl): ReadonlyArray<QuestionRow> => {
  const words = url.q
    .toLowerCase()
    .split(/\s+/u)
    .filter(word => word !== '')
  return rows.filter(row => {
    if (url.status !== 'all' && groupOf(row) !== url.status) return false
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

/** One `questions.board` read: the thread the panel is pinned to, or the person's own list. */
export class LoadBoard extends Command.Service<LoadBoard>()('questions-island/LoadBoard', {
  args: { thread: Schema.String, status: Group, direction: Schema.Literals(['all', 'asked-me', 'me-asked']) },
  success: QuestionsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ thread, status, direction }) => {
        // `history` is a view of the list, not a status: the board reads every row and the panel groups them.
        const wanted = status === 'history' ? 'all' : status
        const input = thread === '' ? { status: wanted, direction } : { threadId: thread, status: wanted, direction }
        return client.invoke(questionsBoard, input).pipe(
          Effect.match({
            onSuccess: board => QuestionsMessage.Loaded({ board }),
            onFailure: error => QuestionsMessage.Failed({ message: describeError(error) }),
          }),
        )
      }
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

const styles = {
  panel: css.class({ display: 'flex', flexDirection: 'column', gap: 2, minHeight: 0, height: '100%', padding: 2 }),
  header: css.class({ display: 'flex', alignItems: 'baseline', gap: 2 }),
  title: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'medium' }),
  counts: css.class({ fontSize: '2xs', color: 'fg-muted', fontVariantNumeric: 'tabular-nums' }),
  filters: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }),
  // A quiet segmented control, not pills: pressed reads with the accent's ink and a hairline border.
  segment: css.class({
    minHeight: '32px',
    paddingInline: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    fontSize: 'xs',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    '&[aria-pressed="true"]': { color: 'fg', borderColor: 'accent', backgroundColor: 'bg-raised' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent' },
  }),
  search: css.class({
    boxSizing: 'border-box',
    flex: '1 1 160px',
    minWidth: 0,
    minHeight: '32px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'bg',
    color: 'fg',
    fontSize: 'sm',
    _placeholder: { color: 'fg-subtle' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent', outlineOffset: '-1px' },
  }),
  list: css.class({ display: 'flex', flexDirection: 'column', margin: 0, padding: 0, listStyle: 'none', overflowY: 'auto' }),
  group: css.class({
    display: 'flex',
    alignItems: 'baseline',
    gap: 1,
    marginTop: 2,
    marginBottom: 0.5,
    fontSize: '2xs',
    fontWeight: 'medium',
    color: 'fg-muted',
    textTransform: 'uppercase',
  }),
  row: css.class({ borderBottomWidth: '1px', borderBottomStyle: 'solid', borderBottomColor: 'border' }),
  rowHead: css.class({
    display: 'flex',
    alignItems: 'flex-start',
    gap: 1.5,
    width: '100%',
    minHeight: '44px',
    paddingBlock: 1,
    border: 'none',
    backgroundColor: 'transparent',
    color: 'inherit',
    textAlign: 'left',
    font: 'inherit',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent' },
  }),
  mark: css.class({
    flex: 'none',
    width: '6px',
    height: '6px',
    marginTop: 1.5,
    borderRadius: 'full',
    backgroundColor: 'fg-subtle',
    '&[data-mark="waiting"]': { backgroundColor: 'warning' },
    '&[data-mark="running"]': { backgroundColor: 'accent' },
    '&[data-mark="done"]': { backgroundColor: 'success' },
  }),
  rowText: css.class({ flex: '1 1 0px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 0.5 }),
  direction: css.class({ fontSize: '2xs', color: 'fg-muted' }),
  question: css.class({ fontSize: 'sm', overflowWrap: 'anywhere' }),
  detail: css.class({ fontSize: '2xs', color: 'fg-muted', overflowWrap: 'anywhere' }),
  body: css.class({ display: 'flex', flexDirection: 'column', gap: 1, paddingLeft: 3, paddingBottom: 2 }),
  choice: css.class({
    display: 'block',
    width: '100%',
    minHeight: '44px',
    marginBlock: 0.5,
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
  }),
  choiceText: css.class({ display: 'block', fontSize: '2xs', color: 'fg-muted' }),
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
  }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }),
  bodyActions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }),
  action: css.class({
    alignSelf: 'flex-start',
    minHeight: '44px',
    minWidth: '44px',
    paddingInline: 2,
    borderRadius: 'sm',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    backgroundColor: 'transparent',
    color: 'inherit',
    fontSize: 'sm',
    font: 'inherit',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    '&[aria-disabled="true"]': { opacity: 0.5, cursor: 'default' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent' },
  }),
  primary: css.class({ borderColor: 'accent', color: 'accent-ink' }),
  links: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1, margin: 0, padding: 0, listStyle: 'none' }),
  link: css.class({ fontFamily: 'mono', fontSize: '2xs', color: 'fg-muted', overflowWrap: 'anywhere' }),
  notice: css.class({ fontSize: '2xs', color: 'fg-muted' }),
  error: css.class({ fontSize: 'xs', color: 'danger' }),
  empty: css.class({ display: 'flex', flexDirection: 'column', gap: 1, padding: 2, fontSize: 'sm', color: 'fg-muted' }),
}

const QuestionsModel = Schema.Struct({
  url: QuestionsUrlValues,
  board: Schema.NullOr(QuestionBoardSchema),
  drafts: Schema.Record(Schema.String, Draft),
  open: Schema.Array(Schema.String),
  loaded: Schema.Boolean,
  error: Schema.String,
})
type QuestionsModel = typeof QuestionsModel.Type

const QuestionsDef = Html.component({ name: 'Questions', model: QuestionsModel, message: QuestionsMessage, events: IslandEvents })

const draftOf = (model: QuestionsModel, id: string): Draft => model.drafts[id] ?? { selected: [], custom: '' }

const toggled = (row: QuestionRow, draft: Draft, label: string): Draft => {
  const on = draft.selected.includes(label)
  const selected = on ? draft.selected.filter(each => each !== label) : row.multiSelect ? [...draft.selected, label] : [label]
  return { ...draft, selected }
}

export const QuestionsNoDeps = QuestionsDef.make({
  init: $ =>
    $.set({
      url: { ...questionsUrl.defaults },
      board: null,
      drafts: {},
      open: [],
      loaded: false,
      error: '',
    }).run(
      ReadOpening.make(),
      LoadBoard.make({ thread: '', status: 'all', direction: 'all' }),
      questionsUrl.load(values => QuestionsMessage.ReadUrl(values)),
    ),
  update: {
    ReadUrl: ($, values) =>
      $.evolve({ url: { ...values, item: values.item === '' ? $.model.url.item : values.item } }).run(
        LoadBoard.make({ thread: values.thread, status: values.status, direction: values.direction }),
      ),
    Opened: ($, { thread, item }) =>
      $.evolve({
        url: { ...$.model.url, thread: $.model.url.thread === '' ? thread : $.model.url.thread, item: $.model.url.item === '' ? item : $.model.url.item },
        open: item === '' ? $.model.open : [...$.model.open.filter(each => each !== item), item],
      }).run(
        LoadBoard.make({
          thread: $.model.url.thread === '' ? thread : $.model.url.thread,
          status: $.model.url.status,
          direction: $.model.url.direction,
        }),
      ),
    Loaded: ($, { board }) => $.evolve({ board, loaded: true, error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message, loaded: true }),
    Searched: ($, { value }) => $.evolve({ url: { ...$.model.url, q: value } }).run(questionsUrl.save({ ...$.model.url, q: value })),
    Filtered: ($, { status }) =>
      $.evolve({ url: { ...$.model.url, status } }).run(
        questionsUrl.save({ ...$.model.url, status }),
        LoadBoard.make({ thread: $.model.url.thread, status, direction: $.model.url.direction }),
      ),
    Directed: ($, { direction }) =>
      $.evolve({ url: { ...$.model.url, direction } }).run(
        questionsUrl.save({ ...$.model.url, direction }),
        LoadBoard.make({ thread: $.model.url.thread, status: $.model.url.status, direction }),
      ),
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
      return $.run(AnswerQuestion.make({ id, selected: draft.selected, custom: draft.custom }))
    },
    Skip: ($, { id }) => $.run(AnswerQuestion.make({ id, selected: [], custom: '' })),
    UseReply: ($, { id, messageId }) => $.run(UseReplyCommand.make({ id, messageId })),
    OpenedThread: ($, { threadId }) => $.emit(IslandEvents.RunCommand({ command: 'thread.open', input: { threadId, newTab: false } })),
    Answered: ($, { id }) =>
      $.evolve({ drafts: { ...$.model.drafts, [id]: { selected: [], custom: '' } } }).run(
        LoadBoard.make({ thread: $.model.url.thread, status: $.model.url.status, direction: $.model.url.direction }),
      ),
  },
  subscriptions: () => [Subscription.make('questionsUrl', questionsUrl.changes.pipe(Stream.map(values => QuestionsMessage.ReadUrl(values))))],
  view: (h, model) => {
    const rows = model.board?.rows ?? []
    const shown = visible(rows, model.url)
    const groups: ReadonlyArray<{ id: Exclude<Group, 'all'>; title: string }> = [
      { id: 'open', title: 'Open' },
      { id: 'answered', title: 'Answered' },
      { id: 'history', title: 'History' },
    ]
    const rowView = (row: QuestionRow) => {
      const expanded = model.open.includes(row.id)
      const draft = draftOf(model, row.id)
      const canSubmit = draft.selected.length > 0 || draft.custom.trim() !== ''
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
              h.span.class(styles.mark).attr('data-mark', row.mark),
              h.span
                .class(styles.rowText)
                .children(
                  h.span.class(styles.direction).children(`${row.directionText}${row.needsPerson ? ' · needs you' : ''}`),
                  h.span.class(styles.question).children(row.text),
                  h.span.class(styles.detail).children(row.detail),
                ),
            ),
          expanded
            ? h.div.class(styles.body).children(
                row.links.length === 0
                  ? []
                  : h.ul
                      .class(styles.links)
                      .attr('aria-label', 'Linked work')
                      .children(
                        ...row.links.map((link, index) =>
                          h.li
                            .key(`${link.kind}:${link.value}:${index}`)
                            .class(styles.link)
                            .children(`${link.kind} ${link.value}${link.label === undefined ? '' : ` · ${link.label}`}`),
                        ),
                      ),
                // An open question answers here, through the same `questions.answer` the card and the CLI call.
                row.status === 'open'
                  ? h.div
                      .class(styles.actions)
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
                        row.proposal === null
                          ? []
                          : h.button
                              .attr('type', 'button')
                              .class(`${styles.action} ${styles.primary}`)
                              .attr('data-question-use-reply', row.proposal.messageId)
                              .on('click', () => QuestionsMessage.UseReply({ id: row.id, messageId: row.proposal?.messageId ?? '' }))
                              .children(
                                `Use this reply: ${[...row.proposal.selected, ...(row.proposal.custom === null ? [] : [`“${row.proposal.custom}”`])].join(', ')}`,
                              ),
                        h.button
                          .attr('type', 'button')
                          .class(`${styles.action} ${styles.primary}`)
                          .attr('aria-disabled', canSubmit ? 'false' : 'true')
                          .attr('data-question-submit', row.id)
                          .on('click', () => QuestionsMessage.Answer({ id: row.id }))
                          .children('Answer'),
                        h.button
                          .attr('type', 'button')
                          .attr('data-question-skip', row.id)
                          .class(styles.action)
                          .on('click', () => QuestionsMessage.Skip({ id: row.id }))
                          .children('Skip'),
                      )
                  : [],
                row.threadId === null
                  ? []
                  : h.button
                      .attr('type', 'button')
                      .class(styles.action)
                      .on('click', () => QuestionsMessage.OpenedThread({ threadId: row.threadId ?? '' }))
                      .children('Open in thread'),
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
          .children(
            model.url.thread === ''
              ? 'Nothing asked yet. An agent asks with `questions.ask`, and its question waits for your answer here.'
              : 'Nothing asked in this thread yet.',
            h.button
              .attr('type', 'button')
              .class(styles.action)
              .on('click', () => QuestionsMessage.Directed({ direction: 'all' }))
              .children('Show both directions'),
          )
      if (shown.length === 0) return h.div.class(styles.empty).attr('data-questions-empty', '').children('No question matches these filters.')
      return h.div
        .class(styles.list)
        .attr('data-questions-list', '')
        .children(
          ...groups.flatMap(group => {
            const inGroup = shown.filter(row => groupOf(row) === group.id)
            return inGroup.length === 0
              ? []
              : [
                  h.h3.key(`group:${group.id}`).class(styles.group).attr('data-questions-group', group.id).children(`${group.title} · ${inGroup.length}`),
                  h.ul
                    .key(`list:${group.id}`)
                    .class(styles.list)
                    .children(...inGroup.map(rowView)),
                ]
          }),
        )
    }
    return h.section
      .attr('data-questions-panel', '')
      .attr('aria-label', 'Questions')
      .class(styles.panel)
      .children(
        h.div.class(styles.header).children(
          h.h2.class(styles.title).children(model.url.thread === '' ? 'Questions' : 'Questions in this thread'),
          h.span
            .class(styles.counts)
            .attr('data-questions-counts', '')
            .children(
              `${model.board?.counts.needsYou ?? 0} need you · ${model.board?.counts.answered ?? 0} answered · ${model.board?.counts.total ?? 0} in all`,
            ),
        ),
        h.div.class(styles.filters).children(
          h.input
            .attr('type', 'search')
            .attr('aria-label', 'Search questions')
            .attr('placeholder', 'Search')
            .class(styles.search)
            .value(model.url.q)
            .on('input', ({ value }) => QuestionsMessage.Searched({ value })),
          ...[
            { id: 'all' as const, title: 'All' },
            { id: 'open' as const, title: 'Open' },
            { id: 'answered' as const, title: 'Answered' },
            { id: 'history' as const, title: 'History' },
          ].map(group =>
            h.button
              .key(`status:${group.id}`)
              .attr('type', 'button')
              .attr('data-questions-status', group.id)
              .attr('aria-pressed', model.url.status === group.id ? 'true' : 'false')
              .class(styles.segment)
              .on('click', () => QuestionsMessage.Filtered({ status: group.id }))
              .children(group.title),
          ),
          ...[
            { id: 'all' as const, title: 'Both' },
            { id: 'asked-me' as const, title: 'Asked you' },
            { id: 'me-asked' as const, title: 'You asked' },
          ].map(direction =>
            h.button
              .key(`direction:${direction.id}`)
              .attr('type', 'button')
              .attr('data-questions-direction', direction.id)
              .attr('aria-pressed', model.url.direction === direction.id ? 'true' : 'false')
              .class(styles.segment)
              .on('click', () => QuestionsMessage.Directed({ direction: direction.id }))
              .children(direction.title),
          ),
        ),
        model.error === '' ? [] : h.p.attr('role', 'alert').attr('data-questions-error', '').class(styles.error).children(model.error),
        body(),
      )
  },
})

/** The panel on Effect UI: the read and the answer go through the page's own connection. */
export const Questions = QuestionsNoDeps.pipe(Component.provide([ReadOpening.layer, LoadBoard.layer, AnswerQuestion.layer, UseReplyCommand.layer]))

export default { component: Questions, events: IslandEvents } satisfies IslandModule
