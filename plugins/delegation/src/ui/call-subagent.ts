import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { wallSeconds } from '@notrecode/runtime-contracts/text'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes, phoneTargets, truncate } from '@notrecode/web-plugin/design'
import { providerIcon } from '@notrecode/web-plugin/provider-icon'
import { PageVisibility } from '@notrecode/web-plugin/visibility'
import { Clock, Effect, Schema, Stream } from 'effect'
import { CallSubagent, delegationCallSubagents } from '../contracts.ts'
import { SubagentLabels } from './subagent-labels.ts'

/**
 * The rest of a subagent call's timeline row (`timeline.tool.meta:<tool>`), as dshfiles draws it (owner 2026-12-14): a
 * launch reads its model (the provider's mark and the model) and where it stands, a live time while it runs, "Done · 1h
 * 19m" once it finished, "Turn failed" in the error color; a message reads the subagent it went to and whether it
 * arrived ("Message queued", "Message delivered"). A press opens the subagent's own thread in a tab, as its row in the
 * turn's subagent list does. Inside a group's line (`place: line`, itself a button) it only reads.
 *
 * Every row of a thread shares one `delegation.callSubagents` read for a few seconds; a row reads again every 3 s while
 * its subagent runs or its message is on its way, and a few times while the read does not know its call yet.
 */

const freshMillis = 3_000

interface SharedRead {
  readonly at: number
  readonly calls: Effect.Effect<ReadonlyArray<CallSubagent>, unknown>
}

/** One read per thread, shared by its rows while fresh: a timeline of 20 subagent calls asks once, not 20 times. */
const reads = new Map<string, SharedRead>()

const sharedRead = Effect.fn('subagent call read')(function* (input: {
  readonly client: (typeof KernelClient)['Service']
  readonly threadId: string
  readonly newerThan: number
}) {
  const now = yield* Clock.currentTimeMillis
  const known = reads.get(input.threadId)
  if (known !== undefined && known.at > input.newerThan && now - known.at < freshMillis) return known
  const calls = yield* Effect.cached(input.client.invoke(delegationCallSubagents, { threadId: input.threadId }).pipe(Effect.map(output => output.calls)))
  const shared = { at: Math.max(now, input.newerThan + 1), calls }
  reads.set(input.threadId, shared)

  return shared
})

export const CallSubagentMessage = UiSchema.TaggedEnum({
  Loaded: { call: Schema.NullOr(CallSubagent), inLine: Schema.Boolean, readAt: Schema.Number, now: Schema.Number },
  Refresh: {},
  Ticked: { now: Schema.Number },
  Pressed: {},
})

/** This row's call in the thread's shared read, after `delayMs`; null when the read does not know it (yet). */
export class ReadCallSubagent extends Command.Service<ReadCallSubagent>()('call-subagent/Read', {
  args: { delayMs: Schema.Number, newerThan: Schema.Number },
  success: CallSubagentMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams
      const client = yield* KernelClient
      const threadId = params['threadId'] ?? ''
      const callId = params['callId'] ?? ''
      const inLine = params['place'] === 'line'

      return ({ delayMs, newerThan }) =>
        Effect.sleep(delayMs).pipe(
          Effect.andThen(sharedRead({ client, threadId, newerThan })),
          Effect.flatMap(shared =>
            Effect.flatMap(Clock.currentTimeMillis, now =>
              Effect.match(shared.calls, {
                onSuccess: calls => CallSubagentMessage.Loaded({ call: calls.find(call => call.callId === callId) ?? null, inLine, readAt: shared.at, now }),
                onFailure: () => CallSubagentMessage.Loaded({ call: null, inLine, readAt: shared.at, now }),
              }),
            ),
          ),
        )
    }),
  )
}

/** A message's arrival in words: queued for the subagent's next tool round, or delivered as it resumed with it. */
const deliveryWords = { sending: 'Sending', queued: 'Message queued', delivered: 'Message delivered', failed: 'Not delivered' } as const

/** Its state as the row reads it after the model: a live time, `Done · 1h 19m`, `Turn failed`. */
const stateWords = (call: Extract<CallSubagent, { readonly _tag: 'Launch' }>, now: number): string => {
  if (call.state === 'failed') return 'Turn failed'
  const elapsed = SubagentLabels.elapsed(call, now)
  return call.state === 'running' ? elapsed : `Done · ${elapsed}`
}

/** Still moving: a subagent at work, or a message on its way. */
const moving = (call: CallSubagent | null): boolean => (call?._tag === 'Launch' ? call.state === 'running' : call?.delivery === 'sending')

const styles = {
  meta: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 1,
    minWidth: 0,
    maxWidth: '100%',
    padding: 0,
    paddingInline: 0.5,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    lineHeight: 'none',
    textAlign: 'left',
    '&:is(button)': { cursor: 'pointer', _hover: { backgroundColor: 'bg-hover', color: 'fg' } },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
  }),
  model: css.class({ display: 'inline-flex', alignItems: 'center', gap: 0.5, minWidth: 0, color: 'fg-muted' }),
  state: css.class({ flex: 'none', fontVariantNumeric: 'tabular-nums', '&[data-state="failed"]': { color: 'danger-ink' } }),
  /** DSH's 2 × 2 dot between a row's parts, as the row's head draws it. */
  sep: css.class({ flex: 'none', width: '2px', height: '2px', borderRadius: 'xs', backgroundColor: 'fg-subtle' }),
}

const Model = Schema.Struct({
  call: Schema.NullOr(CallSubagent),
  tries: Schema.Number,
  /** In a group's line, itself a button: the meta reads, the line's own press reveals the call. */
  inLine: Schema.Boolean,
  now: Schema.Number,
})

const Def = Html.component({ name: 'CallSubagent', model: Model, message: CallSubagentMessage, events: IslandEvents })

const polls = PageVisibility.poll('3 seconds').pipe(Stream.map(() => CallSubagentMessage.Refresh()))
const ticks = wallSeconds.pipe(Stream.map(now => CallSubagentMessage.Ticked({ now })))

export const CallSubagentNoDeps = Def.make({
  init: $ => $.set({ call: null, tries: 0, inLine: false, now: 0 }).run(ReadCallSubagent.make({ delayMs: 0, newerThan: 0 })),
  update: {
    Loaded: ($, { call, inLine, readAt, now }) => {
      const tries = $.model.tries + 1
      const next = $.evolve({ call, inLine, tries, now })
      // The read may predate the call's first step: a few more tries, then the row keeps its title alone.
      if (call === null) return tries < 4 ? next.run(ReadCallSubagent.make({ delayMs: 1_000, newerThan: readAt })) : next
      return next
    },
    Refresh: $ => $.run(ReadCallSubagent.make({ delayMs: 0, newerThan: 0 })),
    Ticked: ($, { now }) => $.evolve({ now }),
    Pressed: $ => {
      const threadId = $.model.call?.threadId ?? null
      if (threadId === null) return $
      // Its own thread in a tab, or the one already open on it, as its row in the turn's subagent list opens it.
      const panel = SubagentLabels.panelOf({ threadId })
      return panel === null ? $ : $.emit(IslandEvents.OpenPanel(panel))
    },
  },
  subscriptions: ({ model }) => [
    moving(model.call) ? Subscription.make('poll', polls) : false,
    model.call?._tag === 'Launch' && model.call.state === 'running' ? Subscription.make('tick', ticks) : false,
  ],
  view: (h, model) => {
    const call = model.call
    if (call === null) return h.span.attr('data-call-subagent', 'empty')
    const parts =
      call._tag === 'Launch'
        ? [
            call.model !== null &&
              h.span
                .class(styles.model)
                .attr('data-part', 'model')
                .children(
                  providerIcon(h, { agent: '', provider: '', model: call.model }),
                  h.span.class(truncate).children(SubagentLabels.shortModel(call.model)),
                ),
            h.span.class(styles.state).attr('data-part', 'state').attr('data-state', call.state).children(stateWords(call, model.now)),
          ]
        : [
            h.span.class(styles.sep).attr('aria-hidden', 'true'),
            h.span
              .class(truncate)
              .attr('data-part', 'recipient')
              .children(call.recipient ?? 'a subagent'),
            h.span.class(styles.sep).attr('aria-hidden', 'true'),
            h.span
              .class(styles.state)
              .attr('data-part', 'state')
              .attr('data-state', call.delivery === 'failed' ? 'failed' : call.delivery)
              .children(deliveryWords[call.delivery]),
          ]
    const name = call._tag === 'Launch' ? call.name : (call.recipient ?? 'the subagent')
    if (model.inLine || call.threadId === null)
      return h.span
        .class(styles.meta)
        .attr('data-call-subagent', call.callId)
        .attr('data-kind', call._tag)
        .children(...parts)
    return h.button
      .attr('type', 'button')
      .class(classes(styles.meta, phoneTargets))
      .attr('data-call-subagent', call.callId)
      .attr('data-kind', call._tag)
      .attr('aria-label', `Open ${name}'s thread`)
      .attr('data-tip', 'Open its thread')
      .on('click', CallSubagentMessage.Pressed())
      .children(...parts)
  },
})

/** Each row reads its own slot's call (`local`); the read itself is shared per thread above. */
export const CallSubagentView = CallSubagentNoDeps.pipe(Component.provide([ReadCallSubagent.layer], { local: true }))

export default { component: CallSubagentView, events: IslandEvents } satisfies IslandModule
