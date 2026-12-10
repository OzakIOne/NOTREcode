import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { TextKit } from '@maocode/runtime-contracts/text'
import { messagesWatch } from '@maocode/threads/contracts'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { askPerson } from '@maocode/web-plugin/ask-person'
import { KernelClient } from '@maocode/web-plugin/client'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { classes, inlineError, truncate } from '@maocode/web-plugin/design'
import { describeError } from '@maocode/web-plugin/errors'
import { iconMasks } from '@maocode/web-plugin/icons'
import { wallSeconds } from '@maocode/web-plugin/live-clock'
import { stackIcons, stackRow } from '@maocode/web-plugin/stack-card'
import { Clock, Effect, Layer, Schema, Stream } from 'effect'
import { delegationTurnChildren, TurnChild } from '../contracts.ts'

/**
 * DSH's per-turn subagent rows (`@dshfiles/chat` run fold, MIT), laid out as GitHub Actions' job list: under a turn,
 * every subagent that turn started, a maocode delegation or the external CLI's own `Agent` call alike. A header that
 * folds the list ("Subagents 3 · 1 running · 1 failed · 1 finished", in the rows' order), then two lines per row on the
 * same tracks: a glyph by state, its short name (the label every other view of it uses), its outcome and how long it
 * ran, then its task, muted. Rows keep the order they started in, so none moves under the reader: a running row has an
 * accent bar and a live whole-second timer on the page's wall-second tick, so it agrees with the composer stack; a failed
 * one a red bar and a verdict ("Failed · the model rejected the request"), its raw error only once opened. A press
 * opens a row in place: its whole task and closing message (a failed one's error) and Open thread, a delegation's own
 * thread, or Show its call, the `Agent` call's row here. A slot item of `timeline.turn.footer`; a turn that started none draws nothing.
 *
 * Also under a running turn's Working line (`timeline.turn.live`), where a Claude Code turn waits on its `Agent` calls.
 * Every value is `delegation.turnChildren` for the slot's thread and run, read at mount, on each new message of the
 * thread, and every 3 s while one runs.
 */

export const TurnSubagentsMessage = UiSchema.TaggedEnum({
  /** `ended`: the turn that started them is over (its footer), so a child still running outlived it. */
  Loaded: { threadId: Schema.String, rows: Schema.Array(TurnChild), now: Schema.Number, ended: Schema.Boolean },
  Failed: { message: Schema.String },
  Refresh: {},
  Ticked: { now: Schema.Number },
  /** A row's Open thread or Show its call. */
  Pressed: { id: Schema.String },
  /** A row pressed: its closing message opens in place, or closes. */
  RowToggled: { id: Schema.String },
  /** The header pressed: the list folds to it, or opens. */
  Toggled: {},
  /** An opened running row's Stop subagent: asked first in the page dialog, stopping a child is a person's decision. */
  PressedStop: { id: Schema.String },
  ConfirmedStop: { id: Schema.String },
  Kept: { id: Schema.String },
  Stopped: {},
  StopFailed: { id: Schema.String, message: Schema.String },
})

export class LoadTurnSubagents extends Command.Service<LoadTurnSubagents>()('turn-subagents/Load', {
  args: {},
  success: TurnSubagentsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams
      const threadId = params.threadId ?? ''
      const runId = params['runId'] ?? ''
      // The running turn's line (`timeline.turn.live`) says `turn: running`; its footer says nothing, the turn is over.
      const ended = params['turn'] !== 'running'
      return () =>
        threadId === '' || runId === ''
          ? Effect.succeed(TurnSubagentsMessage.Loaded({ threadId, rows: [], now: 0, ended }))
          : Effect.all([client.invoke(delegationTurnChildren, { threadId, runId }), Clock.currentTimeMillis]).pipe(
              Effect.match({
                onSuccess: ([rows, now]) => TurnSubagentsMessage.Loaded({ threadId, rows, now, ended }),
                onFailure: error => TurnSubagentsMessage.Failed({ message: `This turn's subagents could not be read: ${describeError(error)}` }),
              }),
            )
    }),
  )
}

/** The interrupt's answer, decoded here so this island holds no contract of the agent loop (an optional plugin). */
const Interrupted = Schema.Struct({ runId: Schema.String, state: Schema.String })
const decodeInterrupted = Schema.decodeUnknownEffect(Interrupted)

export class AskStopTurnSubagent extends Command.Service<AskStopTurnSubagent>()('turn-subagents/AskStop', {
  args: { id: Schema.String, name: Schema.String },
  success: TurnSubagentsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog
      return ({ id, name }: { readonly id: string; readonly name: string }) =>
        askPerson<typeof TurnSubagentsMessage.Type>(dialogs, {
          plugin: 'delegation',
          title: `Stop “${name}”?`,
          body: 'It ends cancelled at its next step, and its thread keeps what it wrote.',
          confirmLabel: 'Stop subagent',
          tone: 'danger',
          yes: TurnSubagentsMessage.ConfirmedStop({ id }),
          no: TurnSubagentsMessage.Kept({ id }),
          busy: message => TurnSubagentsMessage.StopFailed({ id, message }),
        })
    }),
  )
}

/**
 * `agent.interrupt` on one child's run, by operation id: the agent loop is an optional plugin of a kernel that runs
 * delegation, and a kernel without it answers the call as unexposed, which the row's error names.
 */
export class StopTurnSubagent extends Command.Service<StopTurnSubagent>()('turn-subagents/Stop', {
  args: { id: Schema.String },
  success: TurnSubagentsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id }: { readonly id: string }) =>
        client.invokeById('agent.interrupt', { runId: id, reason: "Stopped from its turn's subagent list." }).pipe(
          Effect.flatMap(value => decodeInterrupted(value)),
          Effect.match({
            onSuccess: () => TurnSubagentsMessage.Stopped(),
            onFailure: error => TurnSubagentsMessage.StopFailed({ id, message: `The subagent could not be stopped: ${describeError(error)}` }),
          }),
        )
    }),
  )
}

/** The thread's new messages: a CLI turn posts its `Agent` calls and their answers, a report ends a delegation. */
const watchThread = (threadId: string) =>
  Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(messagesWatch, { thread: threadId, tail: 1 })))).pipe(
    Stream.map(() => TurnSubagentsMessage.Refresh()),
    Stream.catchCause(() => Stream.empty),
  )

const ticks = wallSeconds.pipe(Stream.map(now => TurnSubagentsMessage.Ticked({ now })))
const polls = Stream.tick('3 seconds').pipe(Stream.map(() => TurnSubagentsMessage.Refresh()))

/** In the rows' order: `1 running`, `1 failed`, `2 finished`; a state nobody is in says nothing. */
const countsOf = (rows: ReadonlyArray<TurnChild>): ReadonlyArray<{ readonly state: TurnChild['state']; readonly text: string }> =>
  (['running', 'failed', 'finished'] as const).flatMap(state => {
    const count = rows.filter(row => row.state === state).length
    return count === 0 ? [] : [{ state, text: `${count} ${state}` }]
  })

/** What the list reads from its rows: the summary and each row's duration. */
export class TurnSubagentRows {
  /** DSH's run-fold summary: the total, then each state in the rows' order (running, failed, finished). */
  static readonly summary = (rows: ReadonlyArray<TurnChild>): string =>
    [TextKit.plural({ count: rows.length, one: 'subagent' }), ...countsOf(rows).map(count => count.text)].join(' · ')

  /** How long it ran, running or settled, in one format: `<1s`, `42s`, `1m 09s`. */
  static readonly duration = (row: TurnChild, now: number): string => {
    const millis = (row.finishedAt ?? now) - row.startedAt
    return millis < 1_000 ? '<1s' : TextKit.elapsed({ since: 0, now: millis })
  }
}

const styles = {
  // A quiet card (GitHub Actions' job list, Linear's sub-issues): its border keeps the turn's stats line below apart.
  card: css.class({
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
    marginBlock: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    overflow: 'hidden',
  }),
  head: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    width: '100%',
    minHeight: '32px',
    paddingInline: 1.5,
    border: 0,
    // No band of its own: the header is the list's quiet first line, lighter than its rows.
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _active: { backgroundColor: 'bg-active' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-2px' },
    '& > [data-part="chevron"]': { width: '14px', height: '14px', color: 'fg-subtle', transitionProperty: 'transform', transitionDuration: 'fast' },
    '&[aria-expanded="true"] > [data-part="chevron"]': { transform: 'rotate(90deg)' },
    phone: { minHeight: '44px' },
  }),
  title: css.class({ color: 'fg', fontWeight: 'medium' }),
  count: css.class({ color: 'fg-subtle', fontVariantNumeric: 'tabular-nums' }),
  counts: css.class({ display: 'flex', gap: 1, minWidth: 0, color: 'fg-subtle', fontSize: 'xs', '& > [data-state="failed"]': { color: 'danger-ink' } }),
  list: css.class({ display: 'flex', flexDirection: 'column', margin: 0, padding: 0, listStyle: 'none', minWidth: 0 }),
  // One grid per row, the same tracks in every row, on two lines at every width (GitHub Actions' job, Linear's sub-issue):
  // the name, the outcome and the duration, then the task under them, muted. The duration column lines up.
  row: css.class({
    display: 'grid',
    gridTemplateColumns: '14px fit-content(12rem) minmax(0, 1fr) auto 14px',
    gridTemplateAreas: '"glyph name outcome time chevron" ". task task task ."',
    alignItems: 'center',
    columnGap: 1.5,
    rowGap: 0.25,
    width: '100%',
    minWidth: 0,
    minHeight: '44px',
    paddingInline: 1.5,
    paddingBlock: 1,
    border: 0,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _active: { backgroundColor: 'bg-active' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-2px' },
    // No fills: the glyph and the outcome's colour say the state. The row you watch and the one that failed keep a bar on
    // their left edge, so they stand out where they started instead of moving.
    '&[data-state="running"]': { $raw: { boxShadow: 'inset 2px 0 0 var(--mao-color-accent)' } },
    '&[data-state="failed"]': { $raw: { boxShadow: 'inset 2px 0 0 var(--mao-color-danger)' } },
    '& > [data-part="chevron"]': {
      gridArea: 'chevron',
      justifySelf: 'end',
      width: '14px',
      height: '14px',
      color: 'fg-subtle',
      transitionProperty: 'transform',
      transitionDuration: 'fast',
    },
    '&[aria-expanded="true"] > [data-part="chevron"]': { transform: 'rotate(90deg)' },
    // Opened, its task reads whole below: the row keeps its first line only.
    '&[aria-expanded="true"]': { gridTemplateAreas: '"glyph name outcome time chevron"' },
    '&[aria-expanded="true"] > [data-part="task"]': { display: 'none' },
    phone: { gridTemplateColumns: '14px fit-content(8rem) minmax(0, 1fr) auto 14px', alignItems: 'start' },
  }),
  glyph: css.class({ gridArea: 'glyph', width: '14px', height: '14px' }),
  finished: css.class({ color: 'success-ink' }),
  failed: css.class({ color: 'danger-ink' }),
  // An accent ring that turns; still, and whole, for a reader who asked for less motion.
  running: css.class({
    gridArea: 'glyph',
    justifySelf: 'center',
    borderWidth: '2px',
    borderColor: 'accent-subtle',
    borderTopColor: 'accent',
    '@media (prefers-reduced-motion: reduce)': { animation: 'none', borderColor: 'accent' },
  }),
  name: css.class({ gridArea: 'name', minWidth: 0, fontWeight: 'medium' }),
  // The row's own size, muted: what it was asked reads as well as what it came to (council round 4: 12 px grey was lost).
  task: css.class({ gridArea: 'task', minWidth: 0, color: 'fg-muted', fontSize: 'sm' }),
  // What it came to is the row's strongest text; a failure's is red. A running row has none: its spinner and clock say it.
  // One line; a phone's narrow column wraps it to two before it cuts.
  outcome: css.class({
    gridArea: 'outcome',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    color: 'fg',
    phone: { display: '-webkit-box', whiteSpace: 'normal', overflowWrap: 'anywhere', $raw: { WebkitLineClamp: '2', WebkitBoxOrient: 'vertical' } },
    '&[data-state="failed"]': { color: 'danger-ink' },
    '&[data-state="running"]': { color: 'fg-muted' },
  }),
  body: css.class({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 1,
    paddingBlock: 1,
    paddingRight: 1.5,
    // Under the name: the row's inset, the glyph's track and the gap.
    $raw: { paddingLeft: '38px' },
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    '&[data-state="failed"] > [data-part="detail"]': { color: 'danger-ink' },
  }),
  // The task and the closing message as written, whole: their own line breaks, wrapped, never cut or scrolled.
  text: css.class({
    alignSelf: 'stretch',
    margin: 0,
    color: 'fg',
    fontSize: 'sm',
    lineHeight: 'normal',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  }),
  fullTask: css.class({ color: 'fg-muted', fontSize: 'xs' }),
  open: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    minHeight: '28px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'xs',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _active: { backgroundColor: 'bg-active' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
    touch: { minHeight: '44px' },
    phone: { minHeight: '44px' },
  }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
  openIcon: css.class({ width: '12px', height: '12px', color: 'fg-subtle' }),
  time: css.class({ gridArea: 'time', justifySelf: 'end', color: 'fg-subtle', fontSize: 'xs', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }),
}

const Model = Schema.Struct({
  rows: Schema.Array(TurnChild),
  now: Schema.Number,
  error: Schema.String,
  threadId: Schema.String,
  /** The turn that started them is over. */
  ended: Schema.Boolean,
  /** The list folded to its header: this instance's own, so two turns fold apart. */
  folded: Schema.Boolean,
  /** The rows opened in place, by id. */
  open: Schema.Array(Schema.String),
  /** The rows whose Stop was asked or pressed and has not answered. */
  stopping: Schema.Array(Schema.String),
})
type Model = typeof Model.Type

const Def = Html.component({ name: 'TurnSubagents', model: Model, message: TurnSubagentsMessage, events: IslandEvents })

const glyphOf = Def.fragment((h, row: TurnChild) => {
  if (row.state === 'running') return h.span.class(classes(stackRow.spinner, styles.running)).attr('data-part', 'glyph').attr('aria-hidden', 'true')
  return h.span
    .class(classes(row.state === 'failed' ? iconMasks.alert : iconMasks.circleCheck, styles.glyph, row.state === 'failed' ? styles.failed : styles.finished))
    .attr('data-part', 'glyph')
    .attr('aria-hidden', 'true')
})

/** A running row's outcome is empty (its spinner and clock say it runs), unless its turn ended without it. */
const outcomeOf = (row: TurnChild, ended: boolean): string => {
  if (row.state === 'running') return ended ? 'still running after the turn' : ''
  return row.result ?? (row.state === 'failed' ? 'Failed' : 'done')
}

/** What an opened row reads: its whole closing message (a failure's error), else its one-line outcome. */
const closingOf = (row: TurnChild): string =>
  row.detail ?? row.result ?? (row.state === 'running' ? 'Still running: its answer shows here once it reports.' : 'It ended without a closing message.')

const rowView = Def.fragment((h, model: Model, row: TurnChild) => {
  const outcome = outcomeOf(row, model.ended)
  const duration = TurnSubagentRows.duration(row, model.now)
  const open = model.open.includes(row.id)
  const bodyId = `turn-subagent-body-${row.id}`
  return h.li.key(row.id).children(
    h.button
      .attr('type', 'button')
      .class(styles.row)
      .attr('data-turn-subagent', row.id)
      .attr('data-state', row.state)
      .attr('data-source', row.source)
      .attr('aria-expanded', open ? 'true' : 'false')
      .attr('aria-controls', bodyId)
      .attr('aria-label', `${row.name}, ${outcome === '' ? 'running' : outcome}, ${duration}: ${row.task}`)
      .on('click', TurnSubagentsMessage.RowToggled({ id: row.id }))
      .children(
        glyphOf(h, row),
        h.span.class(classes(styles.name, truncate)).attr('data-part', 'name').children(row.name),
        // An opened row's task and closing message read in full below it, so their cut lines leave the row.
        h.span
          .class(classes(styles.task, truncate))
          .attr('data-part', 'task')
          .children(open ? '' : row.task),
        h.span
          .class(styles.outcome)
          .attr('data-part', 'outcome')
          .attr('data-state', row.state)
          .children(open ? '' : outcome),
        h.span.class(styles.time).attr('data-part', 'duration').children(duration),
        h.span.class(iconMasks.chevron).attr('data-part', 'chevron').attr('aria-hidden', 'true'),
      ),
    open
      ? h.div
          .attr('id', bodyId)
          .class(styles.body)
          .attr('data-part', 'body')
          .attr('data-state', row.state)
          .children(
            // The whole task and the whole closing message, nothing cut: the row above only had room for their first line.
            h.p.class(classes(styles.text, styles.fullTask)).attr('data-part', 'full-task').children(row.task),
            h.p.class(styles.text).attr('data-part', 'detail').children(closingOf(row)),
            h.div.class(styles.actions).children(
              h.button
                .attr('type', 'button')
                .class(styles.open)
                .attr('data-part', 'open')
                .on('click', TurnSubagentsMessage.Pressed({ id: row.id }))
                .children(
                  row.threadId === null ? 'Show its call' : 'Open thread',
                  h.span.class(classes(stackIcons.external, styles.openIcon)).attr('aria-hidden', 'true'),
                ),
              // A maocode child that still works can be stopped here; a CLI's own subagent belongs to its CLI.
              row.state === 'running' && row.source === 'maocode'
                ? h.button
                    .attr('type', 'button')
                    .class(styles.open)
                    .attr('data-part', 'stop')
                    .disabled(model.stopping.includes(row.id))
                    .on('click', TurnSubagentsMessage.PressedStop({ id: row.id }))
                    .children('Stop subagent')
                : null,
            ),
          )
      : h.div.attr('id', bodyId).attr('hidden', ''),
  )
})

export const TurnSubagentsNoDeps = Def.make({
  init: $ => $.set({ rows: [], now: 0, ended: false, error: '', threadId: '', folded: false, open: [], stopping: [] }).run(LoadTurnSubagents.make()),
  update: {
    Loaded: ($, { threadId, rows, now, ended }) => $.evolve({ threadId, rows, ended, now: Math.max($.model.now, now), error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    Refresh: $ => $.run(LoadTurnSubagents.make()),
    Ticked: ($, { now }) => $.evolve({ now }),
    Toggled: $ => $.evolve({ folded: !$.model.folded }),
    RowToggled: ($, { id }) => $.evolve({ open: $.model.open.includes(id) ? $.model.open.filter(each => each !== id) : [...$.model.open, id] }),
    PressedStop: ($, { id }) => {
      const row = $.model.rows.find(each => each.id === id)
      if (row === undefined || $.model.stopping.includes(id)) return $
      return $.evolve({ stopping: [...$.model.stopping, id], error: '' }).run(AskStopTurnSubagent.make({ id, name: row.name }))
    },
    ConfirmedStop: ($, { id }) => $.run(StopTurnSubagent.make({ id })),
    Kept: ($, { id }) => $.evolve({ stopping: $.model.stopping.filter(each => each !== id) }),
    Stopped: $ => $.run(LoadTurnSubagents.make()),
    StopFailed: ($, { id, message }) => $.evolve({ error: message, stopping: $.model.stopping.filter(each => each !== id) }),
    Pressed: ($, { id }) => {
      const row = $.model.rows.find(each => each.id === id)
      if (row === undefined) return $
      if (row.threadId !== null) return $.emit(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId: row.threadId } }))
      // The thread opens the call, and the closed fold that holds it, then scrolls to it.
      if (row.callId === null) return $
      return $.emit(IslandEvents.RunCommand({ command: 'timeline.tool.reveal', input: { callId: row.callId } }))
    },
  },
  subscriptions: ({ model }) => {
    const running = model.rows.some(row => row.state === 'running')
    return [
      model.threadId === '' ? false : Subscription.make('thread', model.threadId, watchThread),
      running ? Subscription.make('tick', ticks) : false,
      running ? Subscription.make('poll', polls) : false,
    ]
  },
  view: (h, model) => {
    if (model.rows.length === 0 && model.error === '') return h.div.attr('data-turn-subagents', '0').attr('hidden', '')
    const listId = `turn-subagents-${model.rows[0]?.id ?? 'none'}`
    return h.div
      .class(styles.card)
      .attr('data-turn-subagents', String(model.rows.length))
      .children(
        model.rows.length === 0
          ? null
          : h.button
              .attr('type', 'button')
              .class(styles.head)
              .attr('data-part', 'summary')
              .attr('aria-expanded', model.folded ? 'false' : 'true')
              .attr('aria-controls', listId)
              .attr('aria-label', TurnSubagentRows.summary(model.rows))
              .on('click', TurnSubagentsMessage.Toggled())
              .children(
                h.span.class(iconMasks.chevron).attr('data-part', 'chevron').attr('aria-hidden', 'true'),
                h.span.class(styles.title).children('Subagents'),
                h.span.class(styles.count).attr('data-part', 'count').children(String(model.rows.length)),
                h.span
                  .class(classes(styles.counts, truncate))
                  .children(...countsOf(model.rows).map(count => h.span.key(count.state).attr('data-state', count.state).children(count.text))),
              ),
        model.folded
          ? h.ul.attr('id', listId).attr('hidden', '')
          : h.ul
              .attr('id', listId)
              .class(styles.list)
              .children(...model.rows.map(row => rowView(h, model, row))),
        model.error === '' ? null : h.p.class(inlineError).attr('role', 'alert').children(model.error),
      )
  },
})

/** Each footer reads its own turn from its slot's params (`local`): a shared layer would read the first footer's. */
export const TurnSubagents = TurnSubagentsNoDeps.pipe(
  Component.provide([LoadTurnSubagents.layer, StopTurnSubagent.layer, AskStopTurnSubagent.layer.pipe(Layer.provide(PageDialog.layer))], { local: true }),
)

export default { component: TurnSubagents, events: IslandEvents } satisfies IslandModule
