import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { TextKit } from '@maocode/runtime-contracts/text'
import { runsRetry } from '@maocode/runs/contracts'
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
 * folds the list ("3 subagents · 1 failed · 1 running · 1 succeeded", failures first), then two lines per row on the
 * same tracks: a glyph by state, its task as the title with its short name (the label every other view of it uses) as a
 * quiet tag after it, and how long it ran; then its outcome. Rows keep the order they started in, so none moves under
 * the reader: a running row has an accent bar and a live whole-second timer on the page's wall-second tick, so it agrees
 * with the composer stack; a failed one a red bar and a verdict ("Failed · the model rejected the request"), kept when
 * the row opens, its raw error a muted detail below. A press opens a row in place (a chevron down, up once open): its
 * whole task, its closing message and Open thread, a delegation's own thread, or Show its call, the `Agent` call's row here. A slot item of `timeline.turn.footer`; a turn that started none draws nothing.
 *
 * Also under a running turn's Working line (`timeline.turn.live`), where a Claude Code turn waits on its `Agent` calls.
 * Every value is `delegation.turnChildren` for the slot's thread and run, read at mount, on each new message of the
 * thread, and every 3 s while one runs.
 */

export const TurnSubagentsMessage = UiSchema.TaggedEnum({
  /** `ended`: the turn that started them is over (its footer), so a child still running outlived it. */
  Loaded: { threadId: Schema.String, runId: Schema.String, rows: Schema.Array(TurnChild), now: Schema.Number, ended: Schema.Boolean },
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
  /** An opened failed row's Retry: `runs.retry` at once, the press is the person's explicit ask. */
  PressedRetry: { id: Schema.String },
  Retried: { id: Schema.String },
  RetryFailed: { id: Schema.String, message: Schema.String },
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
          ? Effect.succeed(TurnSubagentsMessage.Loaded({ threadId, runId, rows: [], now: 0, ended }))
          : Effect.all([client.invoke(delegationTurnChildren, { threadId, runId }), Clock.currentTimeMillis]).pipe(
              Effect.match({
                onSuccess: ([rows, now]) => TurnSubagentsMessage.Loaded({ threadId, runId, rows, now, ended }),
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

/** `runs.retry` on one failed child's run: its committed steps are kept, the failed one runs again. */
export class RetryTurnSubagent extends Command.Service<RetryTurnSubagent>()('turn-subagents/Retry', {
  args: { id: Schema.String },
  success: TurnSubagentsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id }: { readonly id: string }) =>
        client.invoke(runsRetry, { runId: id }).pipe(
          Effect.match({
            onSuccess: () => TurnSubagentsMessage.Retried({ id }),
            onFailure: error => TurnSubagentsMessage.RetryFailed({ id, message: `The subagent could not be retried: ${describeError(error)}` }),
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

const countWord = { failed: 'failed', running: 'running', finished: 'succeeded' } as const

/** What needs a look first: `1 failed`, then `1 running`, then `2 succeeded`; a state nobody is in says nothing. */
const countsOf = (rows: ReadonlyArray<TurnChild>): ReadonlyArray<{ readonly state: TurnChild['state']; readonly text: string }> =>
  (['failed', 'running', 'finished'] as const).flatMap(state => {
    const count = rows.filter(row => row.state === state).length
    return count === 0 ? [] : [{ state, text: `${count} ${countWord[state]}` }]
  })

/** What the list reads from its rows: the summary and each row's duration. */
export class TurnSubagentRows {
  /** DSH's run-fold summary: the total with its noun, then the failed, the running and the succeeded counts. */
  static readonly summary = (rows: ReadonlyArray<TurnChild>): string =>
    [TextKit.plural({ count: rows.length, one: 'subagent' }), ...countsOf(rows).map(count => count.text)].join(' · ')

  /** How long it ran, running or settled, in one format: `<1s`, `42s`, `1m 09s`. */
  static readonly duration = (row: TurnChild, now: number): string => TurnSubagentRows.span(row.startedAt, row.finishedAt ?? now)

  /** The whole list's time, first start to last end (now while one runs): the header's right edge. */
  static readonly total = (rows: ReadonlyArray<TurnChild>, now: number): string =>
    TurnSubagentRows.span(Math.min(...rows.map(row => row.startedAt)), Math.max(...rows.map(row => row.finishedAt ?? now)))

  private static readonly span = (from: number, to: number): string => (to - from < 1_000 ? '<1s' : TextKit.elapsed({ since: 0, now: to - from }))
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
    // Down to open in place, up to fold: a right arrow would promise a page.
    '& > [data-part="chevron"]': { width: '14px', height: '14px', color: 'fg-subtle', transitionProperty: 'transform', transitionDuration: 'fast' },
    '&[aria-expanded="true"] > [data-part="chevron"]': { transform: 'rotate(180deg)' },
    touch: { minHeight: '44px' },
    phone: { minHeight: '44px' },
  }),
  total: css.class({ color: 'fg', fontWeight: 'medium', whiteSpace: 'nowrap' }),
  counts: css.class({
    display: 'flex',
    gap: 1,
    minWidth: 0,
    color: 'fg-subtle',
    fontVariantNumeric: 'tabular-nums',
    '& > [data-state="failed"]': { color: 'danger-ink' },
    '& > *::before': { content: '"·"', marginRight: 1, color: 'fg-subtle' },
  }),
  // The list's whole time on the header's right edge, on the rows' duration column.
  // A phone has no room beside the counts, and a status word is never cut for it: each row keeps its own time there.
  elapsed: css.class({
    marginLeft: 'auto',
    color: 'fg-subtle',
    fontSize: 'xs',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
    phone: { display: 'none' },
  }),
  list: css.class({ display: 'flex', flexDirection: 'column', margin: 0, padding: 0, listStyle: 'none', minWidth: 0 }),
  // One grid per row, the same tracks in every row, on two lines at every width (GitHub Actions' job, Linear's sub-issue):
  // what it was asked, its slug after it as a quiet tag, and the duration, then what it came to. The duration column lines up.
  row: css.class({
    display: 'grid',
    gridTemplateColumns: '14px minmax(0, 1fr) auto 14px',
    gridTemplateAreas: '"glyph title time chevron" ". outcome outcome ."',
    alignItems: 'start',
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
    // Part of the row's one target: it draws the state, it takes no press of its own.
    '& > [data-part="chevron"]': {
      gridArea: 'chevron',
      justifySelf: 'end',
      pointerEvents: 'none',
      $raw: { marginTop: '3px' },
      width: '14px',
      height: '14px',
      color: 'fg-subtle',
      transitionProperty: 'transform',
      transitionDuration: 'fast',
    },
    '&[aria-expanded="true"] > [data-part="chevron"]': { transform: 'rotate(180deg)' },
    // A phone gives the task the whole first line (two before it cuts) and the outcome the whole second (three), so
    // the slug and duration take their own muted last line.
    phone: {
      gridTemplateColumns: '14px minmax(0, 1fr) auto 14px',
      gridTemplateAreas: '"glyph title title chevron" ". outcome outcome outcome" ". tag time ."',
    },
  }),
  glyph: css.class({ gridArea: 'glyph', width: '14px', height: '14px', $raw: { marginTop: '3px' } }),
  finished: css.class({ color: 'success-ink' }),
  failed: css.class({ color: 'danger-ink' }),
  // An accent ring that turns; still, and whole, for a reader who asked for less motion.
  running: css.class({
    gridArea: 'glyph',
    justifySelf: 'center',
    $raw: { marginTop: '3px' },
    borderWidth: '2px',
    borderColor: 'accent-subtle',
    borderTopColor: 'accent',
    '@media (prefers-reduced-motion: reduce)': { animation: 'none', borderColor: 'accent' },
  }),
  // The task is the row's title, the slug a quiet tag after it (council round 5: a slug alone named nothing).
  heading: css.class({ gridArea: 'title', display: 'flex', alignItems: 'baseline', gap: 1, minWidth: 0, phone: { display: 'contents' } }),
  // One line on a pointer, two on a phone before it cuts; whole once the row is open.
  task: css.class({
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    color: 'fg',
    fontWeight: 'medium',
    phone: {
      gridArea: 'title',
      display: '-webkit-box',
      whiteSpace: 'normal',
      overflowWrap: 'anywhere',
      $raw: { WebkitLineClamp: '2', WebkitBoxOrient: 'vertical' },
    },
  }),
  taskWhole: css.class({ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', phone: { display: 'block' } }),
  tag: css.class({
    flex: 'none',
    maxWidth: '10rem',
    color: 'fg-subtle',
    fontFamily: 'mono',
    fontSize: 'xs',
    phone: { gridArea: 'tag', justifySelf: 'start', maxWidth: '100%' },
  }),
  // What it came to, under the task; a failure's verdict is red, a running row says what it does now. One line; a phone's narrow column wraps it to two before it cuts.
  outcome: css.class({
    gridArea: 'outcome',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    color: 'fg-muted',
    '&:empty': { display: 'none' },
    phone: { display: '-webkit-box', whiteSpace: 'normal', overflowWrap: 'anywhere', $raw: { WebkitLineClamp: '3', WebkitBoxOrient: 'vertical' } },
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
    // Under the task: the row's inset, the glyph's track and the gap.
    $raw: { paddingLeft: '38px' },
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    // The header already says how it failed in words; the raw error is a muted detail for whoever debugs it.
    '&[data-state="failed"] > [data-part="detail"]': { color: 'fg-muted', fontFamily: 'mono', fontSize: 'xs' },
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
  actions: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }),
  // The opened failed row's one primary verb (DESIGN: the inverse fill, not the accent).
  primary: css.class({
    '&:not([disabled])': { borderColor: 'fg', backgroundColor: 'fg', color: 'bg' },
    '&:not([disabled]):hover': { backgroundColor: 'fg', opacity: 0.9 },
    '&[disabled]': { borderColor: 'border', backgroundColor: 'transparent', color: 'fg-subtle', cursor: 'not-allowed' },
  }),
  openIcon: css.class({ width: '12px', height: '12px', color: 'fg-subtle' }),
  time: css.class({
    gridArea: 'time',
    justifySelf: 'end',
    color: 'fg-subtle',
    fontSize: 'xs',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  }),
  // A Retry the run cannot take: why, in the muted words under it.
  reason: css.class({ flexBasis: '100%', margin: 0, color: 'fg-muted', fontSize: 'xs' }),
}

const Model = Schema.Struct({
  rows: Schema.Array(TurnChild),
  now: Schema.Number,
  error: Schema.String,
  threadId: Schema.String,
  /** The turn that started them: its card names it, so the composer's link can tell when the list is in view. */
  runId: Schema.String,
  /** The turn that started them is over. */
  ended: Schema.Boolean,
  /** The list folded to its header: this instance's own, so two turns fold apart. */
  folded: Schema.Boolean,
  /** The rows opened in place, by id. */
  open: Schema.Array(Schema.String),
  /** The rows whose Stop was asked or pressed and has not answered. */
  stopping: Schema.Array(Schema.String),
  /** The rows whose Retry was pressed and has not answered. */
  retrying: Schema.Array(Schema.String),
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

/** A running row says what it does now (`Running · shell.run sleep 30`), and that it outlived its turn once that ended. */
const outcomeOf = (row: TurnChild, ended: boolean): string => {
  if (row.state === 'running') return [ended ? 'Still running after the turn' : 'Running', row.current].filter(part => part !== null).join(' · ')
  return row.result ?? (row.state === 'failed' ? 'Failed' : 'done')
}

/** What an opened row reads: its whole closing message (a failure's error), else its one-line outcome. */
const closingOf = (row: TurnChild): string =>
  row.detail ?? row.result ?? (row.state === 'running' ? 'Still running: its answer shows here once it reports.' : 'It ended without a closing message.')

/** A failed row's Retry beside Open thread: pressed, it retries at once; disabled, it says why under it. */
const retryView = Def.fragment((h, model: Model, row: TurnChild) => {
  const reasonId = `turn-subagent-retry-${row.id}`
  return h.span.style({ display: 'contents' }).children(
    h.button
      .attr('type', 'button')
      .class(classes(styles.open, styles.primary))
      .attr('data-part', 'retry')
      .attr('aria-describedby', row.retryBlockedBy === null ? undefined : reasonId)
      .disabled(row.retryBlockedBy !== null || model.retrying.includes(row.id))
      .on('click', TurnSubagentsMessage.PressedRetry({ id: row.id }))
      .children(model.retrying.includes(row.id) ? 'Retrying…' : 'Retry'),
    row.retryBlockedBy === null ? null : h.span.attr('id', reasonId).class(styles.reason).attr('data-part', 'retry-reason').children(row.retryBlockedBy),
  )
})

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
      .attr('aria-label', `${row.task} (${row.name}), ${outcome}, ${duration}`)
      .on('click', TurnSubagentsMessage.RowToggled({ id: row.id }))
      .children(
        glyphOf(h, row),
        h.span
          .class(styles.heading)
          .attr('data-part', 'heading')
          .children(
            // Opened, the task reads whole here, so the body below does not repeat it.
            h.span
              .class(classes(styles.task, open && styles.taskWhole))
              .attr('data-part', 'task')
              .children(row.task),
            h.span.class(classes(styles.tag, truncate)).attr('data-part', 'name').children(row.name),
          ),
        h.span.class(styles.time).attr('data-part', 'duration').children(duration),
        h.span.class(iconMasks.chevronDown).attr('data-part', 'chevron').attr('aria-hidden', 'true'),
        // Kept when the row opens: a failed one's header still says how it ended.
        h.span.class(styles.outcome).attr('data-part', 'outcome').attr('data-state', row.state).children(outcome),
      ),
    open
      ? h.div
          .attr('id', bodyId)
          .class(styles.body)
          .attr('data-part', 'body')
          .attr('data-state', row.state)
          .children(
            // The whole closing message, nothing cut: the row above only had room for its first line.
            h.p.class(styles.text).attr('data-part', 'detail').children(closingOf(row)),
            h.div.class(styles.actions).children(
              row.state === 'failed' ? retryView(h, model, row) : null,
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
  init: $ =>
    $.set({ rows: [], now: 0, ended: false, error: '', threadId: '', runId: '', folded: false, open: [], stopping: [], retrying: [] }).run(
      LoadTurnSubagents.make(),
    ),
  update: {
    Loaded: ($, { threadId, runId, rows, now, ended }) => $.evolve({ threadId, runId, rows, ended, now: Math.max($.model.now, now), error: '' }),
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
    PressedRetry: ($, { id }) => {
      const row = $.model.rows.find(each => each.id === id)
      if (row === undefined || row.state !== 'failed' || row.retryBlockedBy !== null || $.model.retrying.includes(id)) return $
      return $.evolve({ retrying: [...$.model.retrying, id], error: '' }).run(RetryTurnSubagent.make({ id }))
    },
    Retried: ($, { id }) => $.evolve({ retrying: $.model.retrying.filter(each => each !== id) }).run(LoadTurnSubagents.make()),
    RetryFailed: ($, { id, message }) => $.evolve({ error: message, retrying: $.model.retrying.filter(each => each !== id) }),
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
      .attr('data-turn-subagents-run', model.runId === '' ? undefined : model.runId)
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
                h.span.class(iconMasks.chevronDown).attr('data-part', 'chevron').attr('aria-hidden', 'true'),
                h.span
                  .class(styles.total)
                  .attr('data-part', 'count')
                  .children(TextKit.plural({ count: model.rows.length, one: 'subagent' })),
                h.span
                  .class(classes(styles.counts, truncate))
                  .children(...countsOf(model.rows).map(count => h.span.key(count.state).attr('data-state', count.state).children(count.text))),
                h.span.class(styles.elapsed).attr('data-part', 'elapsed').children(TurnSubagentRows.total(model.rows, model.now)),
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
  Component.provide(
    [LoadTurnSubagents.layer, StopTurnSubagent.layer, RetryTurnSubagent.layer, AskStopTurnSubagent.layer.pipe(Layer.provide(PageDialog.layer))],
    { local: true },
  ),
)

export default { component: TurnSubagents, events: IslandEvents } satisfies IslandModule
