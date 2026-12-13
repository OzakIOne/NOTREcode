import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { describeError } from '@notrecode/web-plugin/errors'
import { ThreadId, islandParams } from '@notrecode/web-plugin/island-params'
import { panelClasses, PanelParts } from '@notrecode/web-plugin/panel'
import { Effect, Schema } from 'effect'
import { ArchiveHold, threadsArchiveHolds } from '../contracts.ts'

/**
 * The Archive holds panel: what keeps one thread from archiving (`threads.archiveHolds`), one row per plugin that holds
 * it, what it holds for and how to release it. The TUI twin is `../tui/holds.ts`. Its thread is the panel's `threadId`
 * param, so two panels on two threads read their own holds.
 */

export const HoldsMessage = UiSchema.TaggedEnum({
  Loaded: { threadId: Schema.String, holds: Schema.Array(ArchiveHold) },
  /** The panel was opened without its `threadId` param: its one line is the hint that names it. */
  Refused: { hint: Schema.String },
  Failed: { message: Schema.String },
})

const HoldsModel = Schema.Struct({
  threadId: Schema.String,
  holds: Schema.NullOr(Schema.Array(ArchiveHold)),
  refusal: Schema.String,
  error: Schema.String,
})

const ThreadParams = Schema.Struct({ threadId: ThreadId })

/** The panel's thread's holds, read once per open. */
export class LoadHolds extends Command.Service<LoadHolds>()('threads-holds-island/LoadHolds', {
  args: {},
  success: HoldsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams

      return () =>
        islandParams(ThreadParams).pipe(
          Effect.provideService(IslandParams, params),
          Effect.flatMap(({ threadId }) =>
            client.invoke(threadsArchiveHolds, { thread: threadId }).pipe(
              Effect.match({
                onSuccess: answer => HoldsMessage.Loaded({ threadId, holds: answer.holds }),
                onFailure: error => HoldsMessage.Failed({ message: describeError(error) }),
              }),
            ),
          ),
          Effect.catchTag('notrecode/web/IslandParamsInvalid', error => Effect.succeed(HoldsMessage.Refused({ hint: error.hint }))),
        )
    }),
  )
}

const styles = {
  row: css.class({ display: 'grid', gap: 0.5, paddingBlock: 1.5, paddingInline: 2 }),
  by: css.class({ margin: 0, fontWeight: 'medium' }),
}

const HoldsDef = Html.component({ name: 'ThreadHolds', model: HoldsModel, message: HoldsMessage, events: IslandEvents })

export const HoldsNoDeps = HoldsDef.make({
  init: $ => $.set({ threadId: '', holds: null, refusal: '', error: '' }).run(LoadHolds.make()),
  update: {
    Loaded: ($, { threadId, holds }) => $.evolve({ threadId, holds, refusal: '', error: '' }),
    Refused: ($, { hint }) => $.evolve({ threadId: '', holds: [], refusal: hint, error: '' }),
    Failed: ($, { message }) => $.evolve({ holds: [], error: message }),
  },
  view: (h, model) => {
    const body = () => {
      if (model.refusal !== '') return h.p.attr('data-thread-holds-empty', '').class(panelClasses.note).children(model.refusal)
      if (model.error !== '')
        return PanelParts.error(h, {
          id: 'thread-holds-error',
          message: model.error,
          recovery: 'Try again, or read the holds from a terminal with notre threads holds.',
        })
      if (model.holds === null) return PanelParts.loading(h, { label: 'Reading holds…', marker: 'data-thread-holds-loading' })
      if (model.holds.length === 0)
        return h.p
          .attr('data-thread-holds-empty', '')
          .class(panelClasses.note)
          .children('No plugin reports an archive hold. Queued messages and live runs are weighed on their own.')
      return h.ul
        .attr('data-thread-holds-list', '')
        .class(panelClasses.list)
        .children(
          ...model.holds.map((hold, index) =>
            h.li
              .key(`${hold.by}-${index}`)
              .attr('data-thread-hold', hold.by)
              .class(styles.row)
              .children(
                h.p.class(styles.by).children(hold.by),
                h.p.class(panelClasses.note).children(hold.reason),
                h.p.class(panelClasses.note).children(`→ ${hold.hint}`),
              ),
          ),
        )
    }
    return h.section
      .attr('data-thread-holds', '')
      .attr('data-holds', model.holds === null ? 'loading' : String(model.holds.length))
      .attr('data-panel-page', '')
      .class(panelClasses.pageLane)
      .children(
        PanelParts.header(h, { title: 'Archive holds', count: model.holds === null || model.holds.length === 0 ? undefined : model.holds.length }),
        body(),
      )
  },
})

export const HoldsEvents = IslandEvents

export const Holds = HoldsNoDeps.pipe(Component.provide([LoadHolds.layer], { local: true }))

export default { component: Holds, events: HoldsEvents } satisfies IslandModule
