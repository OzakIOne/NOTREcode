import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { Effect, Schema } from 'effect'

/**
 * "Open in preview" on a review card (`review.card.actions`): opens the preview panel on the review's own thread, so a
 * person deciding on the review can try the app the change built. It names the card's `threadId` (`IslandParams`)
 * rather than running `page.processes.preview.open`, which fills in the focused thread.
 */

export const Message = UiSchema.TaggedEnum({
  Params: { threadId: Schema.String },
  Clicked: {},
})

export class ReadParams extends Command.Service<ReadParams>()('preview-action/ReadParams', { args: {}, success: Message }) {
  static readonly layer = this.toLayer(Effect.map(IslandParams, params => () => Effect.succeed(Message.Params({ threadId: params.threadId ?? '' }))))
}

const Model = Schema.Struct({ threadId: Schema.String })

const Def = Html.component({ name: 'OpenPreview', model: Model, message: Message, events: IslandEvents })

export const OpenPreviewNoDeps = Def.make({
  init: $ => $.set({ threadId: '' }).run(ReadParams.make()),
  update: {
    Params: ($, { threadId }) => $.evolve({ threadId }),
    Clicked: $ => {
      const threadId = $.model.threadId
      if (threadId === '') return $
      return $.emit(IslandEvents.OpenPanel({ kind: 'preview', params: { threadId } }))
    },
  },
  view: h =>
    h.button
      .attr('type', 'button')
      .attr('data-action', 'open-in-preview')
      .class(buttonClasses.secondarySm)
      .on('click', Message.Clicked())
      .children('Open in preview'),
})

/** The button on Effect UI: its params come from the review card it is drawn in (`local`), never a sibling card's. */
export const OpenPreview = OpenPreviewNoDeps.pipe(Component.provide([ReadParams.layer], { local: true }))

export default { component: OpenPreview, events: IslandEvents } satisfies IslandModule
