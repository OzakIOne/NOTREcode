import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { Clock, Effect, Schema, Stream } from 'effect'

/**
 * One row's time (`timeline.message.meta`, `timeline.tool.meta`, `timeline.rail.meta`): the slot hands it `{ at }`, and
 * it draws that time in the configured style, the full date as its tooltip. A row with no time yet (a call still
 * streaming: `at` is `0`) never mounts one: its `when` (`ui-metadata.ts`) leaves it to the shell. The relative style reads the clock again every 30 seconds; the absolute one
 * only when it mounts. The slot also passes the page's `clockStyle`: a change to it is a changed param, so the host mounts
 * the stamp again in the new form (the text itself reads the page's clock style, `TextKit`).
 */

export const StampMessage = UiSchema.TaggedEnum({
  /** The row's time from the slot, and the clock when it was read. */
  Configured: { at: Schema.Number, now: Schema.Number },
  Ticked: { now: Schema.Number },
})

/** The row's own time, read once with the clock: a host that redraws the row with another time mounts another stamp. */
export class Configure extends Command.Service<Configure>()('timestamps/Configure', { args: {}, success: StampMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams

      const at = Number(params.at ?? '0')
      return () => Effect.map(Clock.currentTimeMillis, now => StampMessage.Configured({ at: Number.isFinite(at) ? at : 0, now }))
    }),
  )
}

const styles = {
  stamp: css.class({ color: 'fg-subtle', fontSize: 'xs', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', cursor: 'default' }),
}

const Model = Schema.Struct({ at: Schema.Number, now: Schema.Number })

const ticks = Stream.tick('30 seconds').pipe(Stream.mapEffect(() => Effect.map(Clock.currentTimeMillis, now => StampMessage.Ticked({ now }))))

/** The stamp in one style, without its services: what a scene test drives. */
export const stampComponent = (style: 'absolute' | 'relative') =>
  Html.component({ name: 'TimelineStamp', model: Model, message: StampMessage, events: IslandEvents }).make({
    init: $ => $.set({ at: 0, now: 0 }).run(Configure.make()),
    subscriptions: $ => (style === 'relative' && $.model.at > 0 ? [Subscription.make('clock', ticks)] : []),
    update: {
      Configured: ($, { at, now }) => $.evolve({ at, now }),
      Ticked: ($, { now }) => $.evolve({ now }),
    },
    view: (h, model) =>
      model.at <= 0
        ? h.span.attr('hidden', '')
        : h.time
            .class(styles.stamp)
            .attr('data-part', 'timestamp')
            .attr('data-style', style)
            .attr('datetime', new Date(model.at).toISOString())
            .attr('data-tip', TextKit.fullDate({ at: model.at }))
            .attr('aria-label', TextKit.fullDate({ at: model.at }))
            .children(style === 'relative' ? TextKit.age({ now: model.now, at: model.at, style: 'detail' }) : TextKit.clock({ at: model.at, now: model.now })),
  })

/** The island the page loads for one style: each stamp reads its own row's params (`local`). */
export const stampIsland = (style: 'absolute' | 'relative') =>
  ({ component: stampComponent(style).pipe(Component.provide([Configure.layer], { local: true })), events: IslandEvents }) satisfies IslandModule
