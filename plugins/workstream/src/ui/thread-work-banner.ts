import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { agentEvents, isAgentProgress } from '@notrecode/agent-loop/contracts'
import { InlineMarkdown } from '@notrecode/web-plugin/markdown'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { changeEvents } from '@notrecode/web-plugin/change-signals'
import { isNotExposed, KernelClient } from '@notrecode/web-plugin/client'
import { classes, inlineError, phoneTargets } from '@notrecode/web-plugin/design'
import { describeError } from '@notrecode/web-plugin/errors'
import { stackBanner, stackCard, stackReadable, stackText } from '@notrecode/web-plugin/stack-card'
import { threadStarts } from '@notrecode/web-plugin/thread-starts'
import { PageVisibility } from '@notrecode/web-plugin/visibility'
import { Effect, Schema, Stream } from 'effect'
import { type BoardRow, workstreamAsksClose, workstreamBoard } from '../contracts.ts'

/**
 * The thread's work in the dock above the composer, always in view (owner 2026-12-30, after two council rounds on the
 * Workstream banner that unfolded three times): no fold and no stage headings. What waits on the person stands first,
 * at most two rows, each with its reason and its one-press action (an ask captured from a relayed owner message carries
 * Decline, an ask that needs a decision carries Answer); then one line counts the rest in words
 * (`+1 need you · 4 in progress · 3 queued · 138 done`) and opens the Workstreams panel on the thread, where every stage
 * stands. A row's title opens the panel on that row. A thread with no linked work draws nothing.
 *
 * It reads again within 5 s of a tool call or the end of a turn of the thread, and every 30 s while a row is
 * still open: a landing happens outside the thread and announces nothing here.
 */

const Row = Schema.Struct({
  key: Schema.String,
  project: Schema.String,
  id: Schema.String,
  title: Schema.String,
  stage: Schema.String,
  stageText: Schema.String,
  /** An ask captured from a relayed owner message that nobody confirmed yet: the owner declines a wrong one here. */
  proposed: Schema.Boolean,
  /** The board says the person owes it a decision (`BoardRow.attention`). */
  decide: Schema.Boolean,
})

export const ThreadWorkBannerMessage = UiSchema.TaggedEnum({
  Started: { threadId: Schema.String },
  Loaded: { rows: Schema.Array(Row) },
  Failed: { message: Schema.String },
  Refresh: {},
  OpenedAll: {},
  Opened: { key: Schema.String },
  Declined: { project: Schema.String, id: Schema.String },
})
const Model = Schema.Struct({
  threadId: Schema.String,
  rows: Schema.Array(Row),
  error: Schema.String,
})

const finished = new Set(['landed', 'closed'])
/** What the line counts as done: built waits only on its landing, which the person does not drive from here. */
const done = new Set(['built', 'landed', 'closed'])
/** The rows that wait on the person the dock draws; the rest are counted in the line under them. */
const needsCap = 2

const needsYou = (row: typeof Row.Type) => row.decide || row.proposed

/** Why a row waits on the person, in the words its stage text adds after the stage (`In progress · needs your decision`). */
const reasonOf = (row: typeof Row.Type) => {
  const cut = row.stageText.indexOf(' · ')
  if (cut !== -1) return row.stageText.slice(cut + 3)
  return row.proposed ? 'Captured from your message' : ''
}

/** The line under the rows, in words, without a part that counts nothing; a row that waits on the person counts there only. */
const summaryOf = (all: ReadonlyArray<typeof Row.Type>, hidden: number) => {
  const rows = all.filter(row => !needsYou(row))
  return [
    hidden > 0 ? `+${String(hidden)} need you` : '',
    `${String(rows.filter(row => row.stage === 'in-progress').length)} in progress`,
    `${String(rows.filter(row => row.stage === 'queued').length)} queued`,
    `${String(rows.filter(row => done.has(row.stage)).length)} done`,
  ].filter(part => part !== '' && !part.startsWith('0 '))
}

export class StartThreadWork extends Command.Service<StartThreadWork>()('thread-work-banner/Start', {
  args: {},
  success: ThreadWorkBannerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const threadId = (yield* IslandParams).threadId ?? ''

      return () => Effect.succeed(ThreadWorkBannerMessage.Started({ threadId }))
    }),
  )
}

const rowOf = (row: BoardRow): typeof Row.Type => ({
  key: row.key,
  project: row.project,
  id: row.id,
  title: row.title,
  stage: row.stage,
  stageText: row.stageText,
  proposed: row.kind === 'ask' && row.state === 'open',
  decide: row.attention !== null,
})

/** The thread's rows, without the changelog: it is most of the board's answer and the banner draws none of it. */
export const loadThreadWork = (client: KernelClient['Service'], threadId: string) =>
  client.invoke(workstreamBoard, { threadId, changelog: false }).pipe(
    Effect.map(board => ThreadWorkBannerMessage.Loaded({ rows: board.rows.map(rowOf) })),
    Effect.catch(error =>
      Effect.succeed(
        isNotExposed(error)
          ? ThreadWorkBannerMessage.Loaded({ rows: [] })
          : ThreadWorkBannerMessage.Failed({ message: `Could not read the thread's work: ${describeError(error)}` }),
      ),
    ),
  )

export class LoadThreadWork extends Command.Service<LoadThreadWork>()('thread-work-banner/Load', {
  args: { threadId: Schema.String },
  success: ThreadWorkBannerMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ threadId }) => loadThreadWork(client, threadId)
    }),
  )
}

/**
 * A tool call that ended (a link, a capture, a commit) or a turn that finished: one read for every five seconds of them.
 * A read runs jj on the server, so a busy thread must not ask for one per call; the first event of a group starts its
 * five seconds, so a thread that never pauses is still read. It follows the thread's events as its page does, on one
 * request: asked in its own way, the server sent each event of a turn twice.
 */
export const threadWorkChanges = (threadId: string) =>
  changeEvents({
    watch: [
      client =>
        Stream.unwrap(Effect.map(threadStarts.reading(threadId), options => client.stream(agentEvents, { threadId }, options))).pipe(
          Stream.filter(isAgentProgress),
          Stream.filter(delivery => delivery.event._tag === 'ToolFinished' || delivery.event._tag === 'TurnFinished'),
        ),
    ],
  }).pipe(
    Stream.groupedWithin(Number.MAX_SAFE_INTEGER, '5 seconds'),
    Stream.map(() => ThreadWorkBannerMessage.Refresh()),
  )

const every30s = PageVisibility.rereads('30 seconds').pipe(Stream.map(() => ThreadWorkBannerMessage.Refresh()))

/** The owner's one-click decline of an ask captured by mistake, then the thread's rows again. */
export class DeclineAsk extends Command.Service<DeclineAsk>()('thread-work-banner/Decline', {
  args: { threadId: Schema.String, project: Schema.String, id: Schema.String },
  success: ThreadWorkBannerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ threadId, project, id }) =>
        client.invoke(workstreamAsksClose, { root: project, id, state: 'declined', words: 'Not an ask', by: 'owner', apply: true }).pipe(
          Effect.andThen(loadThreadWork(client, threadId)),
          Effect.catch(error => Effect.succeed(ThreadWorkBannerMessage.Failed({ message: `The ask was not declined: ${describeError(error)}` }))),
        )
    }),
  )
}

const styles = {
  need: css.class({
    display: 'grid',
    gridTemplateColumns: 'auto minmax(0, 1fr) auto',
    alignItems: 'center',
    columnGap: 1,
    minHeight: '44px',
    paddingBlock: 0.5,
    paddingInline: 1.5,
    phone: { minHeight: '48px' },
  }),
  mark: css.class({ width: '7px', height: '7px', borderRadius: 'full', backgroundColor: 'warning' }),
  open: css.class({
    display: 'flex',
    alignItems: 'baseline',
    gap: 1,
    minWidth: 0,
    padding: 0,
    border: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'start',
    cursor: 'pointer',
    _hover: { textDecoration: 'underline' },
  }),
  /** Beside the title on a wide page; its own line under the title on a phone, where the title takes the row. */
  reason: css.class({
    color: 'fg-muted',
    fontSize: 'xs',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    phone: { gridColumn: '2 / 4', whiteSpace: 'normal' },
  }),
  wideReason: css.class({ phone: { display: 'none' } }),
  phoneReason: css.class({ display: 'none', phone: { display: 'block' } }),
  actions: css.class({ display: 'flex', gap: 1 }),
  answer: css.class({ backgroundColor: 'fg', color: 'bg', borderColor: 'fg', _hover: { backgroundColor: 'fg', color: 'bg' } }),
  summary: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    width: '100%',
    minHeight: '40px',
    paddingInline: 1.5,
    border: 0,
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'start',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    '* + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  needsCount: css.class({ color: 'warning', fontWeight: 'semibold' }),
  chevron: css.class({ marginInlineStart: 'auto', color: 'fg-subtle' }),
}

const Def = Html.component({ name: 'ThreadWorkBanner', model: Model, message: ThreadWorkBannerMessage, events: IslandEvents })

export const ThreadWorkBannerNoDeps = Def.make({
  init: $ => $.set({ threadId: '', rows: [], error: '' }).run(StartThreadWork.make()),
  subscriptions: ({ model }) => [
    model.threadId === '' ? false : Subscription.make('changes', model.threadId, threadWorkChanges),
    model.rows.some(row => !finished.has(row.stage)) ? Subscription.make('tick', every30s) : false,
  ],
  update: {
    Started: ($, { threadId }) => (threadId === '' ? $.evolve({ threadId }) : $.evolve({ threadId }).run(LoadThreadWork.make({ threadId }))),
    Loaded: ($, { rows }) => $.evolve({ rows, error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    Refresh: $ => $.run(LoadThreadWork.make({ threadId: $.model.threadId })),
    OpenedAll: $ => $.emit(IslandEvents.OpenPanel({ kind: 'workstream.work', params: { thread: $.model.threadId } })),
    Opened: ($, { key }) => $.emit(IslandEvents.OpenPanel({ kind: 'workstream.work', params: { thread: $.model.threadId, item: key } })),
    Declined: ($, { project, id }) => $.run(DeclineAsk.make({ threadId: $.model.threadId, project, id })),
  },
  view: (h, model) => {
    if (model.rows.length === 0 && model.error === '') return h.div.attr('data-part', 'thread-work').attr('hidden', '')
    // A decision first, then a capture to confirm: what blocks the work before what only tidies it.
    const needs = [...model.rows.filter(row => row.decide), ...model.rows.filter(row => !row.decide && row.proposed)]
    const shown = needs.slice(0, needsCap)
    const summary = summaryOf(model.rows, needs.length - shown.length)
    const needRow = (row: typeof Row.Type) => {
      const reason = reasonOf(row)
      return h.div
        .key(row.key)
        .class(styles.need)
        .attr('data-thread-work-need', row.key)
        .children(
          h.span.class(styles.mark).attr('aria-hidden', 'true'),
          h.button
            .attr('type', 'button')
            .class(classes(styles.open, phoneTargets))
            .attr('data-thread-work-row', row.key)
            .on('click', ThreadWorkBannerMessage.Opened({ key: row.key }))
            .children(
              h.span
                .class(classes(stackBanner.title, stackText))
                .attrs(stackReadable(row.title))
                .children(...InlineMarkdown(h, row.title)),
              reason !== '' && h.span.class(classes(styles.reason, styles.wideReason)).children(reason),
            ),
          h.span.class(styles.actions).children(
            row.proposed &&
              h.button
                .attr('type', 'button')
                .class(classes(stackBanner.action, phoneTargets))
                .attr('data-thread-work-decline', row.key)
                .attr('aria-label', `Decline: ${row.title}`)
                .on('click', ThreadWorkBannerMessage.Declined({ project: row.project, id: row.id }))
                .children('Decline'),
            row.decide &&
              h.button
                .attr('type', 'button')
                .class(classes(stackBanner.action, styles.answer, phoneTargets))
                .attr('data-thread-work-answer', row.key)
                .attr('aria-label', `Answer: ${row.title}`)
                .on('click', ThreadWorkBannerMessage.Opened({ key: row.key }))
                .children('Answer'),
          ),
          reason !== '' && h.span.class(classes(styles.reason, styles.phoneReason)).attr('data-part', 'thread-work-reason').children(reason),
        )
    }
    return h.div
      .class(classes(stackCard, stackBanner.card))
      .attr('data-part', 'thread-work')
      .attr('aria-label', 'Workstream')
      .attr('data-dock-room', shown.length > 0 ? '' : undefined)
      .children(
        ...shown.map(needRow),
        h.button
          .attr('type', 'button')
          .class(classes(styles.summary, phoneTargets))
          .attr('data-thread-work-action', 'open')
          .attr('aria-label', `Open Workstreams: ${summary.join(', ')}`)
          .on('click', ThreadWorkBannerMessage.OpenedAll())
          .children(
            h.span.attr('data-part', 'thread-work-count').children(
              ...summary.map((part, index) =>
                h.span
                  .key(part.slice(part.indexOf(' ') + 1))
                  .class(part.startsWith('+') ? styles.needsCount : '')
                  .children(`${index === 0 ? '' : ' · '}${part}`),
              ),
            ),
            h.span.class(styles.chevron).attr('aria-hidden', 'true').children('›'),
          ),
        model.error !== '' && h.p.class(inlineError).attr('role', 'alert').children(model.error),
      )
  },
})

export const ThreadWorkBanner = ThreadWorkBannerNoDeps.pipe(Component.provide([StartThreadWork.layer, LoadThreadWork.layer, DeclineAsk.layer], { local: true }))

export default { component: ThreadWorkBanner, events: IslandEvents } satisfies IslandModule
