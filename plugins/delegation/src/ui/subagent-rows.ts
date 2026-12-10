import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { TextKit } from '@maocode/runtime-contracts/text'
import { RunStates, runsGet } from '@maocode/runs/contracts'
import { messagesWatch } from '@maocode/threads/contracts'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { KernelClient } from '@maocode/web-plugin/client'
import { classes, inlineError, phoneTargets } from '@maocode/web-plugin/design'
import { describeError } from '@maocode/web-plugin/errors'
import { stackCard, stackIcons, stackRow } from '@maocode/web-plugin/stack-card'
import { Effect, Schema, Stream } from 'effect'
import { delegationActivity, delegationTurnChildren } from '../contracts.ts'

/**
 * The composer stack's word on the thread's working subagents (owner round 6, r6-img4/5, folded to a link in the
 * subagents round 3, onto the Working line in round 4): "3 subagents, 1 running ↗". Each child's task, state, outcome,
 * time and Stop live in the list of the turn that delegated it (`turn-subagents.ts`); this only says some still work and
 * jumps to that list (`page.timeline.turn.reveal`), so the stack never repeats the list.
 *
 * Two places, one module. While the delegating turn runs, on the Working row's line (`thread.composer.working`, whose
 * `runId` is that turn): "Working 7s · 3 subagents, 1 running ↗", one running line. Once the turn is over and a child
 * still works, its own line in `thread.composer.dock`, under the processes; a child waiting on a person marks it
 * (`data-dock-approval`), which lifts the stack's height cap. The dock's line says nothing while the delegating turn
 * still runs (`runs.get`): the Working line says it.
 *
 * Its counts are `delegation.turnChildren` for the turn (on the dock, the newest working child's turn from
 * `delegation.activity`), read when it mounts, whenever the coordinator's thread gains a message and every 2 s while one
 * works.
 */

/**
 * What the line says: the turn, how many subagents it started and how many still work. `covered`: the dock's line while
 * that turn still runs, which the Working line already says.
 */
const Link = Schema.Struct({
  runId: Schema.NullOr(Schema.String),
  total: Schema.Number,
  running: Schema.Number,
  waiting: Schema.Boolean,
  covered: Schema.Boolean,
})
type Link = typeof Link.Type

const none: Link = { runId: null, total: 0, running: 0, waiting: false, covered: false }

export const SubagentRowsMessage = UiSchema.TaggedEnum({
  /** `inline`: drawn on the Working line of the turn it counts, not as the dock's own line. */
  Loaded: { threadId: Schema.String, link: Link, inline: Schema.Boolean },
  Failed: { message: Schema.String },
  Refresh: {},
  /** The line pressed: the turn's list scrolled into view, or the Subagents panel when no turn holds them. */
  Pressed: {},
})

export class LoadSubagentRows extends Command.Service<LoadSubagentRows>()('subagent-rows/Load', { args: {}, success: SubagentRowsMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams
      const threadId = params.threadId ?? ''
      // On the Working line: the running turn the slot names.
      const turn = params['runId'] ?? ''
      const counted = (runId: string, waiting: boolean, covered: boolean) =>
        client
          .invoke(delegationTurnChildren, { threadId, runId })
          .pipe(
            Effect.map(children => ({ runId, total: children.length, running: children.filter(child => child.state === 'running').length, waiting, covered })),
          )
      const stillRuns = (runId: string) =>
        client.invoke(runsGet, { runId }).pipe(
          Effect.map(run => !RunStates.isResting(run.state)),
          Effect.orElseSucceed(() => false),
        )
      const docked = Effect.gen(function* () {
        const working = yield* client.invoke(delegationActivity, { threadId })
        if (working.length === 0) return none
        const newest = working.toSorted((a, b) => b.startedAt - a.startedAt)[0]
        const runId = newest?.parentRunId ?? null
        const waiting = working.some(child => child.state === 'waitingApproval')
        if (runId === null) return { runId, total: working.length, running: working.length, waiting, covered: false }
        return yield* counted(runId, waiting, yield* stillRuns(runId))
      })
      const read = turn === '' ? docked : counted(turn, false, false)
      return () =>
        threadId === ''
          ? Effect.succeed(SubagentRowsMessage.Loaded({ threadId, link: none, inline: turn !== '' }))
          : read.pipe(
              Effect.match({
                onSuccess: link => SubagentRowsMessage.Loaded({ threadId, link, inline: turn !== '' }),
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

/** "3 subagents, 1 running": the turn's total, then how many still work. */
export const linkLabel = (link: Link): string => `${TextKit.plural({ count: link.total, one: 'subagent' })}, ${link.running} running`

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
  // On the Working line: after its clock, quiet, the words kept on a phone (they are the line's subject).
  inline: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    minHeight: '28px',
    paddingInline: 0.75,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'xs',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
    touch: { minHeight: '44px' },
    phone: { minHeight: '44px' },
    // The line's one separator, drawn, not said: its text and its name stay "3 subagents, 1 running".
    '&::before': { content: '"·"', marginRight: 0.5, color: 'fg-subtle' },
  }),
  icon: css.class({ width: '12px', height: '12px', color: 'fg-subtle' }),
}

const Model = Schema.Struct({ threadId: Schema.String, link: Link, error: Schema.String, inline: Schema.Boolean })

const Def = Html.component({ name: 'SubagentRows', model: Model, message: SubagentRowsMessage, events: IslandEvents })

export const SubagentRowsNoDeps = Def.make({
  init: $ => $.set({ threadId: '', link: none, error: '', inline: false }).run(LoadSubagentRows.make()),
  update: {
    Loaded: ($, { threadId, link, inline }) => $.evolve({ threadId, link, inline, error: '' }),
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
    const working = model.link.running > 0 && !model.link.covered
    if (!working && model.error === '') return h.div.attr('data-subagent-rows', '0').attr('hidden', '')
    if (model.inline)
      return h.span
        .attr('data-subagent-rows', String(model.link.running))
        .style({ display: 'contents' })
        .children(
          working
            ? h.button
                .attr('type', 'button')
                .class(styles.inline)
                .attr('data-subagent-link', model.link.runId ?? '')
                .attr('aria-label', `${linkLabel(model.link)}: show them in the thread`)
                .on('click', SubagentRowsMessage.Pressed())
                .children(
                  h.span.attr('role', 'status').children(linkLabel(model.link)),
                  h.span.class(classes(stackIcons.external, styles.icon)).attr('aria-hidden', 'true'),
                )
            : null,
          model.error === '' ? null : h.span.class(inlineError).attr('role', 'alert').attr('data-subagent-rows-error', '').children(model.error),
        )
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
