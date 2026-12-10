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
import { stackIcons, stackRow } from '@maocode/web-plugin/stack-card'
import { Clock, Effect, Schema, Stream } from 'effect'
import { delegationTurnChildren, TurnChild } from '../contracts.ts'

/**
 * DSH's per-turn subagent rows (`@dshfiles/chat` run fold, MIT): under a finished turn, every subagent that turn started,
 * a maocode delegation or the external CLI's own `Agent` call alike. A summary line in DSH's words ("3 subagents ·
 * 1 failed · 2 finished", problems first), then one row each: a glyph by state, what it was asked, and its one-line
 * outcome or, while it runs, a live elapsed time. A press opens its rows: a delegation's own thread, or the `Agent`
 * call's row in this thread. A slot item of `timeline.turn.footer`; a turn that started none draws nothing.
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
  Pressed: { id: Schema.String },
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

const ticks = Stream.tick('1 second').pipe(Stream.mapEffect(() => Effect.map(Clock.currentTimeMillis, now => TurnSubagentsMessage.Ticked({ now }))))
const polls = Stream.tick('3 seconds').pipe(Stream.map(() => TurnSubagentsMessage.Refresh()))

/** DSH's run-fold summary: the total, then the problems, then the routine counts, so a narrow row cuts the routine. */
export const summaryOf = (rows: ReadonlyArray<TurnChild>): string => {
  const count = (state: TurnChild['state']) => rows.filter(row => row.state === state).length
  const failed = count('failed')
  const running = count('running')
  const finished = count('finished')
  return [
    TextKit.plural({ count: rows.length, one: 'subagent' }),
    ...(failed === 0 ? [] : [`${failed} failed`]),
    ...(running === 0 ? [] : [`${running} running`]),
    ...(finished === 0 ? [] : [`${finished} finished`]),
  ].join(' · ')
}

const styles = {
  list: css.class({ display: 'flex', flexDirection: 'column', gap: 0, margin: 0, padding: 0, listStyle: 'none', minWidth: 0 }),
  head: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '24px',
    color: 'fg-subtle',
    fontSize: 'xs',
  }),
  row: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    width: '100%',
    minWidth: 0,
    minHeight: '28px',
    marginLeft: '-1',
    paddingInline: 1,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
    phone: { minHeight: '44px' },
  }),
  glyph: css.class({ width: '14px', height: '14px', flex: 'none' }),
  finished: css.class({ color: 'fg-subtle' }),
  failed: css.class({ color: 'danger-ink' }),
  // The task keeps room for the outcome beside it, also on a phone.
  task: css.class({ flex: '0 1 auto', minWidth: 0, maxWidth: '60%', color: 'fg' }),
  outcome: css.class({ flex: '1 1 0', minWidth: 0, color: 'fg-subtle' }),
  open: css.class({ width: '12px', height: '12px', flex: 'none', color: 'fg-subtle' }),
}

const Model = Schema.Struct({
  rows: Schema.Array(TurnChild),
  now: Schema.Number,
  error: Schema.String,
  threadId: Schema.String,
})
type Model = typeof Model.Type

const Def = Html.component({ name: 'TurnSubagents', model: Model, message: TurnSubagentsMessage, events: IslandEvents })

const glyphOf = Def.fragment((h, row: TurnChild) => {
  if (row.state === 'running') return h.span.class(stackRow.spinner).attr('data-part', 'glyph').attr('aria-hidden', 'true')
  return h.span
    .class(classes(row.state === 'failed' ? iconMasks.alert : iconMasks.circleCheck, styles.glyph, row.state === 'failed' ? styles.failed : styles.finished))
    .attr('data-part', 'glyph')
    .attr('aria-hidden', 'true')
})

const stateWord = (state: TurnChild['state']) => (state === 'running' ? 'Running' : state === 'failed' ? 'Failed' : 'Finished')

const rowView = Def.fragment((h, model: Model, row: TurnChild) => {
  const tail = row.state === 'running' ? TextKit.duration({ millis: Math.max(0, model.now - row.startedAt) }) : (row.result ?? '')
  return h.li.key(row.id).children(
    h.button
      .attr('type', 'button')
      .class(styles.row)
      .attr('data-turn-subagent', row.id)
      .attr('data-state', row.state)
      .attr('data-source', row.source)
      .attr(
        'aria-label',
        `${stateWord(row.state)}: ${row.task}${tail === '' ? '' : `, ${tail}`}. ${row.threadId === null ? 'Show its call' : 'Open its thread'}`,
      )
      .attr('data-tip', row.result ?? row.task)
      .on('click', TurnSubagentsMessage.Pressed({ id: row.id }))
      .children(
        glyphOf(h, row),
        h.span.class(classes(styles.task, truncate)).attr('data-part', 'task').children(row.task),
        tail === ''
          ? null
          : h.span
              .class(classes(styles.outcome, truncate, row.state === 'failed' && styles.failed))
              .attr('data-part', 'outcome')
              .children(tail),
        row.threadId === null ? null : h.span.class(classes(stackIcons.external, styles.open)).attr('aria-hidden', 'true'),
      ),
  )
})

export const TurnSubagentsNoDeps = Def.make({
  init: $ => $.set({ rows: [], now: 0, error: '', threadId: '' }).run(LoadTurnSubagents.make()),
  update: {
    Loaded: ($, { threadId, rows, now }) => $.evolve({ threadId, rows, now: Math.max($.model.now, now), error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    Refresh: $ => $.run(LoadTurnSubagents.make()),
    Ticked: ($, { now }) => $.evolve({ now }),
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
  view: (h, model) =>
    model.rows.length === 0 && model.error === ''
      ? h.div.attr('data-turn-subagents', '0').attr('hidden', '')
      : h.div.attr('data-turn-subagents', String(model.rows.length)).children(
          model.rows.length === 0
            ? null
            : h.p
                .class(styles.head)
                .attr('data-part', 'summary')
                .children(h.span.class(classes(iconMasks.bot, styles.glyph)).attr('aria-hidden', 'true'), summaryOf(model.rows)),
          h.ul.class(styles.list).children(...model.rows.map(row => rowView(h, model, row))),
          model.error === '' ? null : h.p.class(inlineError).attr('role', 'alert').children(model.error),
        ),
})

/** Each footer reads its own turn from its slot's params (`local`): a shared layer would read the first footer's. */
export const TurnSubagents = TurnSubagentsNoDeps.pipe(Component.provide([LoadTurnSubagents.layer], { local: true }))

export default { component: TurnSubagents, events: IslandEvents } satisfies IslandModule
