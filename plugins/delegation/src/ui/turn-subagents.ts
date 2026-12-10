import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { TextKit } from '@maocode/runtime-contracts/text'
import { messagesWatch } from '@maocode/threads/contracts'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { KernelClient } from '@maocode/web-plugin/client'
import { classes, inlineError, truncate } from '@maocode/web-plugin/design'
import { describeError } from '@maocode/web-plugin/errors'
import { iconMasks } from '@maocode/web-plugin/icons'
import { wallSeconds } from '@maocode/web-plugin/live-clock'
import { stackIcons, stackRow } from '@maocode/web-plugin/stack-card'
import { Clock, Effect, Schema, Stream } from 'effect'
import { delegationTurnChildren, TurnChild } from '../contracts.ts'

/**
 * DSH's per-turn subagent rows (`@dshfiles/chat` run fold, MIT), laid out as GitHub Actions' job list: under a turn,
 * every subagent that turn started, a maocode delegation or the external CLI's own `Agent` call alike. A header that
 * folds the list ("Subagents 3 · 1 failed · 2 finished", problems first), then one row each in fixed tracks: a glyph by
 * state, its short name (the label every other view of it uses), its task, its outcome and how long it ran. Failed rows
 * come first, tinted; a running row has an accent spinner and a live whole-second timer on the page's wall-second tick,
 * so it agrees with the composer stack and the context column. A press opens a row in place: its full closing message
 * (a failed one's error) and Open thread, a delegation's own thread, or Show its call, the `Agent` call's row here. A slot item of `timeline.turn.footer`; a turn that started none draws nothing.
 *
 * Also under a running turn's Working line (`timeline.turn.live`), where a Claude Code turn waits on its `Agent` calls.
 * Every value is `delegation.turnChildren` for the slot's thread and run, read at mount, on each new message of the
 * thread, and every 3 s while one runs.
 */

export const TurnSubagentsMessage = UiSchema.TaggedEnum({
  Loaded: { threadId: Schema.String, rows: Schema.Array(TurnChild), now: Schema.Number },
  Failed: { message: Schema.String },
  Refresh: {},
  Ticked: { now: Schema.Number },
  /** A row's Open thread or Show its call. */
  Pressed: { id: Schema.String },
  /** A row pressed: its closing message opens in place, or closes. */
  RowToggled: { id: Schema.String },
  /** The header pressed: the list folds to it, or opens. */
  Toggled: {},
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
      return () =>
        threadId === '' || runId === ''
          ? Effect.succeed(TurnSubagentsMessage.Loaded({ threadId, rows: [], now: 0 }))
          : Effect.all([client.invoke(delegationTurnChildren, { threadId, runId }), Clock.currentTimeMillis]).pipe(
              Effect.match({
                onSuccess: ([rows, now]) => TurnSubagentsMessage.Loaded({ threadId, rows, now }),
                onFailure: error => TurnSubagentsMessage.Failed({ message: `This turn's subagents could not be read: ${describeError(error)}` }),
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

/** The problems first, then the routine counts: `1 failed`, `1 running`, `2 finished`; a state nobody is in says nothing. */
const countsOf = (rows: ReadonlyArray<TurnChild>): ReadonlyArray<{ readonly state: TurnChild['state']; readonly text: string }> =>
  (['failed', 'running', 'finished'] as const).flatMap(state => {
    const count = rows.filter(row => row.state === state).length
    return count === 0 ? [] : [{ state, text: `${count} ${state}` }]
  })

const stateRank = { failed: 0, running: 1, finished: 2 } as const

/** What the list reads from its rows: the summary, the order and each row's duration. */
export class TurnSubagentRows {
  /** DSH's run-fold summary: the total, then the problems, then the routine counts, so a narrow row cuts the routine. */
  static readonly summary = (rows: ReadonlyArray<TurnChild>): string =>
    [TextKit.plural({ count: rows.length, one: 'subagent' }), ...countsOf(rows).map(count => count.text)].join(' · ')

  /** Failed first, then running, then finished (GitHub Actions' job list): each group in the order they started. */
  static readonly order = (rows: ReadonlyArray<TurnChild>): ReadonlyArray<TurnChild> =>
    rows.toSorted((a, b) => stateRank[a.state] - stateRank[b.state] || a.startedAt - b.startedAt)

  /** How long it ran: a live whole-second timer while it runs, its measured run once it settled. */
  static readonly duration = (row: TurnChild, now: number): string =>
    row.finishedAt === null ? TextKit.elapsed({ since: row.startedAt, now }) : TextKit.duration({ millis: row.finishedAt - row.startedAt })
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
    backgroundColor: 'bg-muted',
    color: 'fg',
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
  title: css.class({ fontWeight: 'semibold' }),
  count: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: '18px',
    height: '18px',
    paddingInline: 0.5,
    borderRadius: 'sm',
    backgroundColor: 'bg-active',
    color: 'fg-muted',
    fontSize: 'xs',
    fontWeight: 'medium',
    fontVariantNumeric: 'tabular-nums',
  }),
  counts: css.class({ display: 'flex', gap: 1, minWidth: 0, color: 'fg-subtle', fontSize: 'xs', '& > [data-state="failed"]': { color: 'danger-ink' } }),
  list: css.class({ display: 'flex', flexDirection: 'column', margin: 0, padding: 0, listStyle: 'none', minWidth: 0 }),
  // One grid per row, the same tracks in every row: the duration column lines up, finished rows included.
  row: css.class({
    display: 'grid',
    gridTemplateColumns: '14px fit-content(12rem) minmax(0, 1fr) minmax(0, 38%) 4rem',
    gridTemplateAreas: '"glyph name task outcome time"',
    alignItems: 'center',
    columnGap: 1.5,
    width: '100%',
    minWidth: 0,
    minHeight: '32px',
    paddingInline: 1.5,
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
    '&[data-state="failed"]': { backgroundColor: 'danger-subtle' },
    // The whole row is the target on a phone; the outcome reads on its own line under the name and the task.
    phone: {
      gridTemplateColumns: '14px fit-content(8rem) minmax(0, 1fr) auto',
      gridTemplateAreas: '"glyph name task time" ". outcome outcome outcome"',
      rowGap: 0.25,
      minHeight: '44px',
      paddingBlock: 1,
    },
  }),
  glyph: css.class({ gridArea: 'glyph', width: '14px', height: '14px' }),
  finished: css.class({ color: 'success-ink' }),
  failed: css.class({ color: 'danger-ink' }),
  running: css.class({ gridArea: 'glyph', justifySelf: 'center', borderColor: 'accent', borderTopColor: 'transparent' }),
  name: css.class({ gridArea: 'name', minWidth: 0, fontWeight: 'medium' }),
  // The task gives way first: it truncates before the name or the outcome do.
  task: css.class({ gridArea: 'task', minWidth: 0, color: 'fg-subtle' }),
  outcome: css.class({
    gridArea: 'outcome',
    minWidth: 0,
    color: 'fg-muted',
    '&[data-state="failed"]': { color: 'danger-ink' },
    '&[data-state="running"]': { color: 'accent-ink' },
    phone: { fontSize: 'xs' },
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
  // The closing message as the child wrote it: its own line breaks, scrollable past 320 px.
  text: css.class({
    alignSelf: 'stretch',
    maxHeight: '320px',
    margin: 0,
    overflow: 'auto',
    color: 'fg-muted',
    fontSize: 'sm',
    lineHeight: 'normal',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
  }),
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
    phone: { minHeight: '44px' },
  }),
  openIcon: css.class({ width: '12px', height: '12px', color: 'fg-subtle' }),
  time: css.class({ gridArea: 'time', justifySelf: 'end', color: 'fg-subtle', fontSize: 'xs', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }),
}

const Model = Schema.Struct({
  rows: Schema.Array(TurnChild),
  now: Schema.Number,
  error: Schema.String,
  threadId: Schema.String,
  /** The list folded to its header: this instance's own, so two turns fold apart. */
  folded: Schema.Boolean,
  /** The rows opened in place, by id. */
  open: Schema.Array(Schema.String),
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

const outcomeOf = (row: TurnChild): string => (row.state === 'running' ? 'running' : (row.result ?? (row.state === 'failed' ? 'failed' : 'done')))

const rowView = Def.fragment((h, model: Model, row: TurnChild) => {
  const outcome = outcomeOf(row)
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
      .attr('aria-label', `${row.name}, ${outcome}, ${duration}: ${row.task}`)
      // The whole outcome on hover: a failure's error reads in full however narrow the column.
      .attr('data-tip', row.state === 'running' ? row.task : `${outcome}\n\n${row.task}`)
      .on('click', TurnSubagentsMessage.RowToggled({ id: row.id }))
      .children(
        glyphOf(h, row),
        h.span.class(classes(styles.name, truncate)).attr('data-part', 'name').children(row.name),
        h.span.class(classes(styles.task, truncate)).attr('data-part', 'task').children(row.task),
        h.span.class(classes(styles.outcome, truncate)).attr('data-part', 'outcome').attr('data-state', row.state).children(outcome),
        h.span.class(styles.time).attr('data-part', 'duration').children(duration),
      ),
    open
      ? h.div
          .attr('id', bodyId)
          .class(styles.body)
          .attr('data-part', 'body')
          .attr('data-state', row.state)
          .children(
            h.p
              .class(styles.text)
              .attr('tabindex', '0')
              .attr('data-part', 'detail')
              .children(
                row.detail ?? (row.state === 'running' ? 'Still running: its answer shows here once it reports.' : 'It ended without a closing message.'),
              ),
            h.button
              .attr('type', 'button')
              .class(styles.open)
              .attr('data-part', 'open')
              .on('click', TurnSubagentsMessage.Pressed({ id: row.id }))
              .children(
                row.threadId === null ? 'Show its call' : 'Open thread',
                h.span.class(classes(stackIcons.external, styles.openIcon)).attr('aria-hidden', 'true'),
              ),
          )
      : h.div.attr('id', bodyId).attr('hidden', ''),
  )
})

export const TurnSubagentsNoDeps = Def.make({
  init: $ => $.set({ rows: [], now: 0, error: '', threadId: '', folded: false, open: [] }).run(LoadTurnSubagents.make()),
  update: {
    Loaded: ($, { threadId, rows, now }) => $.evolve({ threadId, rows, now: Math.max($.model.now, now), error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    Refresh: $ => $.run(LoadTurnSubagents.make()),
    Ticked: ($, { now }) => $.evolve({ now }),
    Toggled: $ => $.evolve({ folded: !$.model.folded }),
    RowToggled: ($, { id }) => $.evolve({ open: $.model.open.includes(id) ? $.model.open.filter(each => each !== id) : [...$.model.open, id] }),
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
              .children(...TurnSubagentRows.order(model.rows).map(row => rowView(h, model, row))),
        model.error === '' ? null : h.p.class(inlineError).attr('role', 'alert').children(model.error),
      )
  },
})

/** Each footer reads its own turn from its slot's params (`local`): a shared layer would read the first footer's. */
export const TurnSubagents = TurnSubagentsNoDeps.pipe(Component.provide([LoadTurnSubagents.layer], { local: true }))

export default { component: TurnSubagents, events: IslandEvents } satisfies IslandModule
