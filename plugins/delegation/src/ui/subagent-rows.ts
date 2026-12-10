import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { messagesWatch } from '@maocode/threads/contracts'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { askPerson } from '@maocode/web-plugin/ask-person'
import { KernelClient } from '@maocode/web-plugin/client'
import { classes, inlineError, phoneTargets, truncate } from '@maocode/web-plugin/design'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { describeError } from '@maocode/web-plugin/errors'
import { providerIcon } from '@maocode/web-plugin/provider-icon'
import { stackCard, stackIcons, stackReadable, stackRow, stackText } from '@maocode/web-plugin/stack-card'
import { wallSeconds } from '@maocode/web-plugin/live-clock'
import { Clock, Effect, Layer, Schema, Stream } from 'effect'
import { ChildActivity, delegationActivity } from '../contracts.ts'
import { TextKit } from '@maocode/runtime-contracts/text'

/**
 * DSH's subagent rows in the stack above the composer (owner round 6, r6-img4/5): one card per child the thread delegated
 * to that still works. Folded, one line: the fold, a spinner, its task's title, the model it runs on (its maker's mark and
 * id), how long it has worked, and ↗ (its thread in a tab). Unfolded, its tool calls so far and its latest message, with
 * Open beside (its thread in a split) and Stop subagent, which asks the page dialog first: stopping a child is a
 * person's decision. A slot item of `thread.composer.dock`, under the thread's processes.
 *
 * Every value is `delegation.activity` for the slot's thread, read when the row mounts, whenever the coordinator's
 * thread gains a message (a delegation ends in one) and every 2 s while a child works.
 */

/** The interrupt's answer, decoded here so this island holds no contract of the agent loop (an optional plugin). */
const Interrupted = Schema.Struct({ runId: Schema.String, state: Schema.String })
const decodeInterrupted = Schema.decodeUnknownEffect(Interrupted)

export const SubagentRowsMessage = UiSchema.TaggedEnum({
  Loaded: { threadId: Schema.String, rows: Schema.Array(ChildActivity), now: Schema.Number },
  Failed: { message: Schema.String },
  Refresh: {},
  /** Once a second while a child works: the durations move. */
  Ticked: { now: Schema.Number },
  Toggled: { runId: Schema.String },
  PressedOpen: { threadId: Schema.String },
  PressedBeside: { threadId: Schema.String },
  PressedStop: { runId: Schema.String },
  ConfirmedStop: { runId: Schema.String },
  Kept: { runId: Schema.String },
  Stopped: { runId: Schema.String },
})

/** The children of this slot item's thread (its `threadId` param) that still work. */
export class LoadSubagentRows extends Command.Service<LoadSubagentRows>()('subagent-rows/Load', { args: {}, success: SubagentRowsMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const threadId = (yield* IslandParams).threadId ?? ''
      return () =>
        threadId === ''
          ? Effect.succeed(SubagentRowsMessage.Loaded({ threadId, rows: [], now: 0 }))
          : Effect.all([client.invoke(delegationActivity, { threadId }), Clock.currentTimeMillis]).pipe(
              Effect.match({
                onSuccess: ([rows, now]) => SubagentRowsMessage.Loaded({ threadId, rows, now }),
                onFailure: error => SubagentRowsMessage.Failed({ message: `The thread's subagents could not be read: ${describeError(error)}` }),
              }),
            )
    }),
  )
}

/** Stopping a child is a person's decision, asked in the page dialog: a yes is `ConfirmedStop`, a no keeps it working. */
export class AskStopSubagentRow extends Command.Service<AskStopSubagentRow>()('subagent-rows/AskStop', {
  args: { runId: Schema.String, title: Schema.String },
  success: SubagentRowsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog
      return ({ runId, title }: { readonly runId: string; readonly title: string }) =>
        askPerson<typeof SubagentRowsMessage.Type>(dialogs, {
          plugin: 'delegation',
          title: `Stop “${title}”?`,
          body: 'It ends cancelled at its next step, and its thread keeps what it wrote.',
          confirmLabel: 'Stop subagent',
          tone: 'danger',
          yes: SubagentRowsMessage.ConfirmedStop({ runId }),
          no: SubagentRowsMessage.Kept({ runId }),
          busy: message => SubagentRowsMessage.Failed({ message }),
        })
    }),
  )
}

/**
 * `agent.interrupt` on one child's run, by operation id: the agent loop is an optional plugin of a kernel that runs
 * delegation, and a kernel without it answers the call as unexposed, which the row's error names.
 */
export class StopSubagentRow extends Command.Service<StopSubagentRow>()('subagent-rows/Stop', {
  args: { runId: Schema.String },
  success: SubagentRowsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ runId }: { readonly runId: string }) =>
        client.invokeById('agent.interrupt', { runId, reason: 'Stopped from the composer stack.' }).pipe(
          Effect.flatMap(value => decodeInterrupted(value)),
          Effect.match({
            onSuccess: run => SubagentRowsMessage.Stopped({ runId: run.runId }),
            onFailure: error => SubagentRowsMessage.Failed({ message: `The subagent could not be stopped: ${describeError(error)}` }),
          }),
        )
    }),
  )
}

/** The coordinator's own messages: a delegation and a child's report each end in one, so the rows read again. */
const watchThread = (threadId: string) =>
  Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(messagesWatch, { thread: threadId, tail: 1 })))).pipe(
    Stream.map(() => SubagentRowsMessage.Refresh()),
    Stream.catchCause(() => Stream.empty),
  )

const ticks = wallSeconds.pipe(Stream.map(now => SubagentRowsMessage.Ticked({ now })))
const polls = Stream.tick('2 seconds').pipe(Stream.map(() => SubagentRowsMessage.Refresh()))

/** A message on one line: DSH shows the latest one as a single line under the count. */
const oneLine = (text: string) => text.replaceAll(/\s+/gu, ' ').trim()

/** `claude-opus-5-5` for `anthropic/claude-opus-5-5`: DSH names the model, its maker is the mark before it. */
const modelName = (model: string) => model.slice(model.lastIndexOf('/') + 1)

const styles = {
  rows: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, '&[data-empty="true"]': { display: 'none' } }),
}

const Model = Schema.Struct({
  threadId: Schema.String,
  rows: Schema.Array(ChildActivity),
  /** The page's last tick: each row's duration is measured from it, so the view reads no clock. */
  now: Schema.Number,
  /** The rows unfolded, by run id. */
  open: Schema.Array(Schema.String),
  /** The rows whose Stop was asked or pressed and has not answered. */
  stopping: Schema.Array(Schema.String),
  error: Schema.String,
})
type Model = typeof Model.Type

const Def = Html.component({ name: 'SubagentRows', model: Model, message: SubagentRowsMessage, events: IslandEvents })

const rowView = Def.fragment((h, model: Model, row: ChildActivity) => {
  const open = model.open.includes(row.runId)
  // A child waiting on a person may take more of the stack's height (`thread.composer.dock`'s cap).
  const waitsOnPerson = row.state === 'waitingApproval'
  return h.div
    .key(row.runId)
    .class(classes(stackCard, stackRow.card))
    .attr('data-subagent-row', row.runId)
    .attr('data-subagent-state', row.state)
    .attr('data-dock-approval', waitsOnPerson ? '' : undefined)
    .children(
      h.div.class(classes(stackRow.line, phoneTargets)).children(
        h.button
          .attr('type', 'button')
          .class(stackRow.toggle)
          .attr('data-subagent-row-action', 'toggle')
          .attr('aria-expanded', open ? 'true' : 'false')
          .attr('aria-label', open ? `Fold ${row.title}` : `Show what ${row.title} is doing`)
          .on('click', SubagentRowsMessage.Toggled({ runId: row.runId }))
          .children(h.span.class(stackIcons.chevron).attr('aria-hidden', 'true')),
        h.span.class(stackRow.spinner).attr('aria-hidden', 'true'),
        h.span
          .class(classes(stackRow.title, stackText))
          .attr('role', 'status')
          .attr('data-subagent-row-part', 'title')
          // The tip is the whole task, not the title: it shows even when the title fits.
          .attr('tabindex', '0')
          .attr('data-tip', row.task)
          .children(row.title),
        row.model === null
          ? null
          : h.span
              .class(stackRow.badge)
              .attr('data-subagent-row-part', 'model')
              .attr('data-tip', row.model)
              .children(providerIcon(h, { agent: row.agent ?? '', provider: '', model: row.model }), h.span.class(truncate).children(modelName(row.model))),
        h.span
          .class(stackRow.duration)
          .attr('data-subagent-row-part', 'duration')
          .children(TextKit.elapsed({ since: row.startedAt, now: model.now })),
        h.button
          .attr('type', 'button')
          .class(stackRow.open)
          .attr('data-subagent-row-action', 'open')
          .attr('aria-label', `Open the thread of ${row.title}`)
          .attr('data-tip', 'Open its thread')
          .on('click', SubagentRowsMessage.PressedOpen({ threadId: row.threadId }))
          .children(h.span.class(stackIcons.external).attr('aria-hidden', 'true')),
      ),
      open
        ? h.div.class(classes(stackRow.body, phoneTargets)).children(
            h.p.class(stackRow.note).attr('data-subagent-row-part', 'tool-calls').children(`Tool calls so far: ${row.toolCalls}`),
            row.lastMessage === null
              ? null
              : h.p
                  .class(classes(stackRow.note, stackText))
                  .attr('data-subagent-row-part', 'message')
                  .attrs(stackReadable(row.lastMessage))
                  .children(oneLine(row.lastMessage)),
            h.div.class(stackRow.foot).children(
              h.span.class(stackRow.footStart).children(
                h.button
                  .attr('type', 'button')
                  .class(stackRow.open)
                  .attr('data-subagent-row-action', 'beside')
                  .attr('aria-label', `Open the thread of ${row.title} beside this one`)
                  .on('click', SubagentRowsMessage.PressedBeside({ threadId: row.threadId }))
                  .children('Open beside'),
              ),
              h.button
                .attr('type', 'button')
                .class(stackRow.action)
                .attr('data-subagent-row-action', 'stop')
                .attr('aria-label', `Stop ${row.title}`)
                .disabled(model.stopping.includes(row.runId))
                .on('click', SubagentRowsMessage.PressedStop({ runId: row.runId }))
                .children('Stop subagent'),
            ),
          )
        : null,
    )
})

export const SubagentRowsNoDeps = Def.make({
  init: $ => $.set({ threadId: '', rows: [], now: 0, open: [], stopping: [], error: '' }).run(LoadSubagentRows.make()),
  update: {
    Loaded: ($, { threadId, rows, now }) => {
      const runs = new Set(rows.map(row => row.runId))
      return $.evolve({
        threadId,
        rows,
        now: Math.max($.model.now, now),
        error: '',
        // A child that settled leaves the stack, and its fold with it.
        open: $.model.open.filter(runId => runs.has(runId)),
        stopping: $.model.stopping.filter(runId => runs.has(runId)),
      })
    },
    Failed: ($, { message }) => $.evolve({ error: message, stopping: [] }),
    Refresh: $ => $.run(LoadSubagentRows.make()),
    Ticked: ($, { now }) => $.evolve({ now }),
    Toggled: ($, { runId }) => $.evolve({ open: $.model.open.includes(runId) ? $.model.open.filter(each => each !== runId) : [...$.model.open, runId] }),
    // The shell's thread kind: the child's thread in a tab, or focused where it is already open.
    PressedOpen: ($, { threadId }) => $.emit(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId } })),
    PressedBeside: ($, { threadId }) => $.emit(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId }, beside: true })),
    PressedStop: ($, { runId }) => {
      const row = $.model.rows.find(each => each.runId === runId)
      if (row === undefined || $.model.stopping.includes(runId)) return $
      return $.evolve({ stopping: [...$.model.stopping, runId], error: '' }).run(AskStopSubagentRow.make({ runId, title: row.title }))
    },
    ConfirmedStop: ($, { runId }) => $.run(StopSubagentRow.make({ runId })),
    Kept: ($, { runId }) => $.evolve({ stopping: $.model.stopping.filter(each => each !== runId) }),
    Stopped: $ => $.run(LoadSubagentRows.make()),
  },
  subscriptions: ({ model }) => {
    const working = model.rows.length > 0
    return [
      model.threadId === '' ? false : Subscription.make('thread', model.threadId, watchThread),
      working ? Subscription.make('tick', ticks) : false,
      working ? Subscription.make('poll', polls) : false,
    ]
  },
  view: (h, model) =>
    h.div
      .attr('data-subagent-rows', String(model.rows.length))
      // Nothing working draws no box, so the stack keeps no gap for it.
      .attr('data-empty', model.rows.length === 0 && model.error === '' ? 'true' : 'false')
      .class(styles.rows)
      .children(
        ...model.rows.map(row => rowView(h, model, row)),
        model.error === '' ? null : h.p.class(inlineError).attr('role', 'alert').attr('data-subagent-rows-error', '').children(model.error),
      ),
})

/** The rows on Effect UI: their reads take this instance's thread (`local`), and Stop asks through the page dialog. */
export const SubagentRows = SubagentRowsNoDeps.pipe(
  Component.provide([LoadSubagentRows.layer, StopSubagentRow.layer, AskStopSubagentRow.layer.pipe(Layer.provide(PageDialog.layer))], { local: true }),
)

export default { component: SubagentRows, events: IslandEvents } satisfies IslandModule
