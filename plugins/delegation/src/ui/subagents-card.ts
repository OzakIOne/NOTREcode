import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { wallSeconds } from '@notrecode/runtime-contracts/text'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { cardTabs } from '@notrecode/web-plugin/card-tabs'
import { classes, phoneTargets } from '@notrecode/web-plugin/design'
import { LiveRead } from '@notrecode/web-plugin/live-read'
import { pageSettings } from '@notrecode/web-plugin/page-settings'
import { PageVisibility } from '@notrecode/web-plugin/visibility'
import { Clock, Effect, Option, Schema, Stream } from 'effect'
import { ThreadSubagent } from '../contracts.ts'
import { SubagentList } from './subagent-list.ts'
import { threadChanges } from './thread-changes.ts'
import { waitsOnly } from './subagent-state.ts'
import { ThreadSubagentsSource } from './thread-subagents-source.ts'

/**
 * The Subagents card's body in the thread's context column (`context.card:delegation.subagents`, owner 2026-12-16):
 * the same rows the composer's expanded list draws (`subagent-list.ts`) — each subagent with its live step or outcome,
 * model and elapsed time, and its own ↗ to open it — from `delegation.threadSubagents`: the running ones first, then the
 * recent settled ones (owner 2026-12-17: "25 subagents finished" alone said nothing). The thread list's window caps it:
 * `web.subagentsShown` rows, then Show more for `web.subagentsMore` more. The card's header carries the counts. Re-read when the coordinator's thread gains a message, every 2 s while one runs (every 15 s
 * otherwise) and on a live wall-second tick while one runs. Each thread's last answer is kept for the page's life: the
 * card mounts again with every tab switch, and draws that answer at once while it reads again (owner 2026-12-17).
 *
 * Three quiet tabs (owner 2026-12-18, research/context-card-tabs-2026-12-18.md; the Waiting one, owner 2026-12-27, ask
 * c49gc8dn): Running for the subagents that really work now, Waiting for the live ones parked on their background work, a
 * person or an armed wake (`subagent-state.ts`, the rule the thread's header counts with), and All, with a red ✗n for the
 * failed ones. The first read picks the tab: Running when something works, else Waiting when something waits, else All;
 * after that the person's choice sticks for the thread, and nothing switches under them when a subagent starts or
 * settles. The Waiting rows keep the read's own order: a row carries the words of its wait, not the time it ends at, so
 * sorting them by when each wakes would be a guess.
 */

export const SubagentsCardMessage = UiSchema.TaggedEnum({
  Loaded: { threadId: Schema.String, rows: Schema.Array(ThreadSubagent), finished: Schema.Number, now: Schema.Number },
  /** The thread's answer this page kept from an earlier mount, drawn until the read answers. */
  Recalled: { threadId: Schema.String, rows: Schema.Array(ThreadSubagent), finished: Schema.Number, now: Schema.Number },
  /** Nothing kept for the thread yet. */
  Missed: { threadId: Schema.String },
  Ticked: { now: Schema.Number },
  /** The page's subagent window settings, now and after each change. */
  Windowed: { shown: Schema.Number, more: Schema.Number },
  ShowMore: {},
  SelectedView: { view: Schema.Literals(['running', 'waiting', 'all']) },
  OpenedThread: { threadId: Schema.String },
  RevealedCall: { callId: Schema.String },
})

/** The tab each thread's card shows, kept for the page's life like its answer. */
type CardView = 'running' | 'waiting' | 'all'

const viewByThread = new Map<string, CardView>()

/** What the card's first read shows: what works, else what waits, else everything. */
const firstView = (split: { readonly running: ReadonlyArray<ThreadSubagent>; readonly waiting: ReadonlyArray<ThreadSubagent> }): CardView =>
  split.running.length > 0 ? 'running' : split.waiting.length > 0 ? 'waiting' : 'all'

/** The live rows split by the one rule: what really works, and what is parked and only waits. */
const splitOf = (rows: ReadonlyArray<ThreadSubagent>) => {
  const live = rows.filter(row => row.mark === 'running')
  return { running: live.filter(row => !waitsOnly(row)), waiting: live.filter(row => waitsOnly(row)) }
}

export class RecallCard extends Command.Service<RecallCard>()('subagents-card/Recall', { args: {}, success: SubagentsCardMessage }) {
  /** The answer the page's one subagents source holds for the thread, drawn until the card's own read answers. */
  static readonly recall = (input: { readonly threadId: string; readonly now: number }) =>
    Option.match(ThreadSubagentsSource.kept(input.threadId), {
      onNone: () => SubagentsCardMessage.Missed({ threadId: input.threadId }),
      onSome: kept => SubagentsCardMessage.Recalled({ threadId: input.threadId, rows: [...kept.rows], finished: kept.finished, now: input.now }),
    })

  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams
      const threadId = params.threadId ?? ''

      return () => Effect.map(Clock.currentTimeMillis, now => RecallCard.recall({ threadId, now }))
    }),
  )
}

/** What the thread's other subagent views read: the card draws the same answer as soon as any of them has it. */
const shared = (threadId: string) =>
  ThreadSubagentsSource.changes(threadId).pipe(
    Stream.mapEffect(answer =>
      Effect.map(Clock.currentTimeMillis, now => SubagentsCardMessage.Loaded({ threadId, rows: [...answer.rows], finished: answer.finished, now })),
    ),
  )

/** A subagent no run journals and no message of the thread announces still settles within this. */
const polls = PageVisibility.rereads('15 seconds')

/** The card's own reads. One that fails for a while is told by the row above the composer, for every place at once. */
const cardReads = Stream.unwrap(
  Effect.gen(function* () {
    const { threadId = '' } = yield* IslandParams
    if (threadId === '') return Stream.succeed(SubagentsCardMessage.Loaded({ threadId, rows: [], finished: 0, now: 0 }))

    return LiveRead.follow({
      changes: Stream.merge(threadChanges(threadId), polls),
      read: Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const answer = yield* ThreadSubagentsSource.read(threadId)

        return SubagentsCardMessage.Loaded({ threadId, rows: answer.rows, finished: answer.finished, now })
      }),
      trouble: yield* ThreadSubagentsSource.trouble(threadId),
    })
  }),
)
const ticks = wallSeconds.pipe(Stream.map(now => SubagentsCardMessage.Ticked({ now })))

/** The thread list's subagent window (`web.subagentsShown`, `web.subagentsMore`), so both lists cap alike. */
const isWindowSize = Schema.is(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })))
const defaultShown = 8
const defaultMore = 20
const subagentWindow = Stream.suspend(() => pageSettings.of().follow(['web.subagentsShown', 'web.subagentsMore'])).pipe(
  Stream.map(([shown, more]) =>
    SubagentsCardMessage.Windowed({ shown: isWindowSize(shown) ? shown : defaultShown, more: isWindowSize(more) ? more : defaultMore }),
  ),
)

const styles = {
  card: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0 }),
  more: css.class({
    alignSelf: 'flex-start',
    marginLeft: 1,
    paddingBlock: 0.25,
    paddingInline: 1,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'xs',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
  }),
}

const Model = Schema.Struct({
  threadId: Schema.String,
  rows: Schema.Array(ThreadSubagent),
  finished: Schema.Number,
  now: Schema.Number,
  /** A read answered on this mount: a kept answer recalled after it is older and changes nothing. */
  read: Schema.Boolean,
  /** The window's first rows and each Show more's (`web.subagentsShown`, `web.subagentsMore`), and the presses so far. */
  shown: Schema.Number,
  more: Schema.Number,
  pressed: Schema.Number,
  /** The tab shown; `''` until the first answer picks it. */
  view: Schema.Literals(['', 'running', 'waiting', 'all']),
})

/**
 * The tab the card keeps: the one already shown, else the one picked earlier for the thread, else the first answer with
 * rows decides (an empty answer decides nothing).
 */
const viewOf = (shown: '' | CardView, threadId: string, rows: ReadonlyArray<ThreadSubagent>): '' | CardView => {
  if (shown !== '') return shown
  const earlier = viewByThread.get(threadId)
  if (earlier !== undefined) return earlier
  if (rows.length === 0) return ''
  const picked = firstView(splitOf(rows))
  viewByThread.set(threadId, picked)
  return picked
}

const Def = Html.component({ name: 'SubagentsCard', model: Model, message: SubagentsCardMessage, events: IslandEvents })

export const SubagentsCardNoDeps = Def.make({
  init: $ =>
    $.set({ threadId: '', rows: [], finished: 0, now: 0, read: false, shown: defaultShown, more: defaultMore, pressed: 0, view: '' }).run(RecallCard.make()),
  update: {
    Loaded: ($, { threadId, rows, finished, now }) =>
      $.evolve({ threadId, rows: [...rows], finished, now, read: true, view: viewOf($.model.view, threadId, rows) }),
    Recalled: ($, { threadId, rows, finished, now }) =>
      $.model.read ? $ : $.evolve({ threadId, rows: [...rows], finished, now, view: viewOf($.model.view, threadId, rows) }),
    Missed: ($, { threadId }) => ($.model.read ? $ : $.evolve({ threadId })),
    Ticked: ($, { now }) => $.evolve({ now }),
    Windowed: ($, { shown, more }) => $.evolve({ shown, more }),
    ShowMore: $ => $.evolve({ pressed: $.model.pressed + 1 }),
    SelectedView: ($, { view }) => {
      viewByThread.set($.model.threadId, view)
      return $.evolve({ view, pressed: 0 })
    },
    OpenedThread: ($, { threadId }) => $.emit(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId } })),
    RevealedCall: ($, { callId }) => $.emit(IslandEvents.RunCommand({ command: 'timeline.tool.reveal', input: { callId } })),
  },
  subscriptions: ({ model }) => {
    // A live row's elapsed time runs, a waiting one's too: the tick follows every live row, not only the working ones.
    const running = model.rows.some(row => row.mark === 'running')
    return [
      Subscription.make('rows', cardReads),
      model.threadId === '' ? false : Subscription.make('shared', model.threadId, shared),
      running ? Subscription.make('tick', 'clock', () => ticks) : false,
      Subscription.make('window', 'settings', () => subagentWindow),
    ]
  },
  view: (h, model) => {
    const split = splitOf(model.rows)
    const view = model.view === '' ? 'running' : model.view
    const listed = view === 'running' ? split.running : view === 'waiting' ? split.waiting : model.rows
    const drawn = model.shown + model.pressed * model.more
    const onOpen = (row: ThreadSubagent) =>
      row.threadId !== null
        ? SubagentsCardMessage.OpenedThread({ threadId: row.threadId })
        : row.callId !== null
          ? SubagentsCardMessage.RevealedCall({ callId: row.callId })
          : undefined
    return h.div
      .class(styles.card)
      .attr('data-part', 'subagents-card')
      .attr('data-subagents-active', String(split.running.length + split.waiting.length))
      .attr('data-subagents-waiting', String(split.waiting.length))
      .attr('data-subagents-finished', String(model.finished))
      .children(
        model.rows.length > 0 &&
          cardTabs(h, {
            key: 'subagents-tabs',
            label: 'Subagents',
            value: view,
            tabs: [
              { value: 'running', label: 'Running', count: split.running.length },
              { value: 'waiting', label: 'Waiting', count: split.waiting.length },
              {
                value: 'all',
                label: 'All',
                count: split.running.length + split.waiting.length + model.finished,
                failed: model.rows.filter(row => row.mark === 'failed').length,
              },
            ],
            onSelect: value => SubagentsCardMessage.SelectedView({ view: value === 'all' ? 'all' : value === 'waiting' ? 'waiting' : 'running' }),
            body: [
              listed.length > 0 && SubagentList(h, { rows: listed.slice(0, drawn), now: model.now, onOpen, label: 'Subagents', stacked: true }),
              listed.length > drawn &&
                h.button
                  .attr('type', 'button')
                  .class(classes(styles.more, phoneTargets))
                  .attr('data-part', 'subagents-more')
                  .on('click', SubagentsCardMessage.ShowMore())
                  .children('Show more'),
            ],
          }),
      )
  },
})

/** Subagents card on Effect UI: its read takes this instance's thread (`local`). */
export const SubagentsCard = SubagentsCardNoDeps.pipe(Component.provide([RecallCard.layer], { local: true }))

export default { component: SubagentsCard, events: IslandEvents } satisfies IslandModule
