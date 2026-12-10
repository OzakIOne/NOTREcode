import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { TextKit } from '@maocode/runtime-contracts/text'
import { messagesWatch } from '@maocode/threads/contracts'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { KernelClient } from '@maocode/web-plugin/client'
import { classes, inlineError, phoneTargets } from '@maocode/web-plugin/design'
import { describeError } from '@maocode/web-plugin/errors'
import { stackCard, stackIcons, stackRow } from '@maocode/web-plugin/stack-card'
import { Effect, Schema, Stream } from 'effect'
import { delegationActivity, delegationTurnChildren } from '../contracts.ts'

/**
 * The composer stack's one line for the thread's working subagents (owner round 6, r6-img4/5, folded to a link in the
 * subagents round 3): "3 subagents · 1 running ↗". Each child's task, state, outcome, time and Stop live in the list of
 * the turn that delegated it (`turn-subagents.ts`); this line only says some still work and jumps to that list
 * (`page.timeline.turn.reveal`), so the stack never repeats the list. A child waiting on a person marks the line
 * (`data-dock-approval`), which lifts the stack's height cap. A slot item of `thread.composer.dock`, under the processes.
 *
 * Its counts are `delegation.activity` (who still works, and their turn) and `delegation.turnChildren` for the newest
 * one's turn, read when the line mounts, whenever the coordinator's thread gains a message and every 2 s while one works.
 */

/** What the line says: the newest working child's turn, how many subagents that turn started and how many still work. */
const Link = Schema.Struct({
  runId: Schema.NullOr(Schema.String),
  total: Schema.Number,
  running: Schema.Number,
  waiting: Schema.Boolean,
})
type Link = typeof Link.Type

const none: Link = { runId: null, total: 0, running: 0, waiting: false }

export const SubagentRowsMessage = UiSchema.TaggedEnum({
  Loaded: { threadId: Schema.String, link: Link },
  Failed: { message: Schema.String },
  Refresh: {},
  /** The line pressed: the turn's list scrolled into view, or the Subagents panel when no turn holds them. */
  Pressed: {},
})

export class LoadSubagentRows extends Command.Service<LoadSubagentRows>()('subagent-rows/Load', { args: {}, success: SubagentRowsMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const threadId = (yield* IslandParams).threadId ?? ''
      const read = Effect.gen(function* () {
        const working = yield* client.invoke(delegationActivity, { threadId })
        if (working.length === 0) return none
        const newest = working.toSorted((a, b) => b.startedAt - a.startedAt)[0]
        const runId = newest?.parentRunId ?? null
        const waiting = working.some(child => child.state === 'waitingApproval')
        if (runId === null) return { runId, total: working.length, running: working.length, waiting }
        const children = yield* client.invoke(delegationTurnChildren, { threadId, runId })
        return { runId, total: children.length, running: children.filter(child => child.state === 'running').length, waiting }
      })
      return () =>
        threadId === ''
          ? Effect.succeed(SubagentRowsMessage.Loaded({ threadId, link: none }))
          : read.pipe(
              Effect.match({
                onSuccess: link => SubagentRowsMessage.Loaded({ threadId, link }),
                onFailure: error => SubagentRowsMessage.Failed({ message: `The thread's subagents could not be read: ${describeError(error)}` }),
              }),
            )
    }),
  )
}

/** The coordinator's own messages: a delegation and a child's report each end in one, so the line reads again. */
const watchThread = (threadId: string) =>
  Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(messagesWatch, { thread: threadId, tail: 1 })))).pipe(
    Stream.map(() => SubagentRowsMessage.Refresh()),
    Stream.catchCause(() => Stream.empty),
  )

const polls = Stream.tick('2 seconds').pipe(Stream.map(() => SubagentRowsMessage.Refresh()))

/** "3 subagents · 1 running": the turn's total, then how many still work. */
export const linkLabel = (link: Link): string => `${TextKit.plural({ count: link.total, one: 'subagent' })} · ${link.running} running`

const styles = {
  link: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    width: '100%',
    minHeight: '36px',
    paddingInline: 1,
    border: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-2px' },
    phone: { minHeight: '44px' },
  }),
  words: css.class({ flex: 1, minWidth: 0, color: 'fg-muted' }),
  icon: css.class({ width: '12px', height: '12px', color: 'fg-subtle' }),
}

const Model = Schema.Struct({ threadId: Schema.String, link: Link, error: Schema.String })

const Def = Html.component({ name: 'SubagentRows', model: Model, message: SubagentRowsMessage, events: IslandEvents })

export const SubagentRowsNoDeps = Def.make({
  init: $ => $.set({ threadId: '', link: none, error: '' }).run(LoadSubagentRows.make()),
  update: {
    Loaded: ($, { threadId, link }) => $.evolve({ threadId, link, error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    Refresh: $ => $.run(LoadSubagentRows.make()),
    Pressed: $ =>
      $.model.link.runId === null
        ? $.emit(IslandEvents.OpenPanel({ kind: 'subagents', params: { threadId: $.model.threadId } }))
        : $.emit(IslandEvents.RunCommand({ command: 'timeline.turn.reveal', input: { runId: $.model.link.runId } })),
  },
  subscriptions: ({ model }) => {
    const working = model.link.running > 0
    return [model.threadId === '' ? false : Subscription.make('thread', model.threadId, watchThread), working ? Subscription.make('poll', polls) : false]
  },
  view: (h, model) => {
    const working = model.link.running > 0
    if (!working && model.error === '') return h.div.attr('data-subagent-rows', '0').attr('hidden', '')
    return h.div.attr('data-subagent-rows', String(model.link.running)).children(
      working
        ? h.div
            .class(classes(stackCard, stackRow.card))
            .attr('data-dock-approval', model.link.waiting ? '' : undefined)
            .children(
              h.button
                .attr('type', 'button')
                .class(classes(styles.link, phoneTargets))
                .attr('data-subagent-link', model.link.runId ?? '')
                .attr('aria-label', `${linkLabel(model.link)}: show them in the thread`)
                .on('click', SubagentRowsMessage.Pressed())
                .children(
                  h.span.class(stackRow.spinner).attr('aria-hidden', 'true'),
                  h.span.class(styles.words).attr('role', 'status').children(linkLabel(model.link)),
                  h.span.class(classes(stackIcons.external, styles.icon)).attr('aria-hidden', 'true'),
                ),
            )
        : null,
      model.error === '' ? null : h.p.class(inlineError).attr('role', 'alert').attr('data-subagent-rows-error', '').children(model.error),
    )
  },
})

/** The line on Effect UI: its reads take this instance's thread (`local`). */
export const SubagentRows = SubagentRowsNoDeps.pipe(Component.provide([LoadSubagentRows.layer], { local: true }))

export default { component: SubagentRows, events: IslandEvents } satisfies IslandModule
