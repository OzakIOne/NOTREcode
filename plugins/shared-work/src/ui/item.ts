import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, IslandParams, type IslandModule } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes, inlineError, phoneTargets } from '@notrecode/web-plugin/design'
import { describeError } from '@notrecode/web-plugin/errors'
import { Effect, Option, Schema } from 'effect'
import { Preview, sharedList, sharedPreview, sharedShare } from '../contracts.ts'

/**
 * One task of Workstreams, shared or about to be (`workstream.item`, the sheet under its threads): the exact public text
 * the maintainer's list would carry, and Share when the person approves it. It draws only for a maintainer of a joined
 * list — a contributor shares nothing — so an installation with shared work off, or one that only joined, leaves the
 * sheet exactly as it was, with no empty row and no button that would refuse.
 *
 * Borrowed from Linear's issue pane: what other people will read is a block above the verb, never a dialog on top of the
 * sheet. The one arrow of the page entry never appears here: the sheet keeps the row it opened.
 */

/** What the task's share state is: reading it, shareable, already on the list, or nothing this sheet may say. */
const Phase = Schema.Literals(['reading', 'open', 'shared', 'nothing'])

export const SharedItemMessage = UiSchema.TaggedEnum({
  /**
   * The sheet this item sits in, read with its exact public text: `maintainer` is whether this installation may share at
   * all, since a contributor's list publishes nothing and a Share there would refuse.
   */
  Read: { phase: Phase, preview: Schema.NullOr(Preview), id: Schema.String, maintainer: Schema.Boolean },
  PressedShare: {},
  Shared: { notice: Schema.String },
  ShareFailed: { message: Schema.String },
})

type SharedItemMessage = typeof SharedItemMessage.Type

/**
 * What the sheet's plugin may say about the task it shows: nothing without a joined list, and nothing for a task the
 * review refuses (an ask, a finished task, an item with no Public title and Public text, or one holding an excluded
 * word).
 */
export class ReadSharedItem extends Command.Service<ReadSharedItem>()('shared-work-item/Read', { args: {}, success: SharedItemMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      // The sheet hands the item's id over; a host that hands nothing over has no task to speak of.
      const params = yield* Effect.serviceOption(IslandParams)
      const id = (Option.isSome(params) ? params.value['id'] : undefined) ?? ''

      return () =>
        // `sharedWork.list` answers with every shared task; a refusal means no connection, which is nothing to say here.
        id === ''
          ? Effect.succeed(SharedItemMessage.Read({ phase: 'nothing', preview: null, id, maintainer: false }))
          : client.invoke(sharedList, {}).pipe(
              Effect.matchEffect({
                onFailure: () => Effect.succeed(SharedItemMessage.Read({ phase: 'nothing', preview: null, id, maintainer: false })),
                onSuccess: list =>
                  client.invoke(sharedPreview, { ids: [id] }).pipe(
                    Effect.match({
                      onSuccess: preview =>
                        SharedItemMessage.Read({
                          phase: list.items.some(item => item.id === id) ? 'shared' : 'open',
                          preview,
                          id,
                          maintainer: list.me.role === 'maintainer',
                        }),
                      onFailure: () => SharedItemMessage.Read({ phase: 'nothing', preview: null, id, maintainer: false }),
                    }),
                  ),
              }),
            )
    }),
  )
}

/** The press that publishes the reviewed text of this one task, bound to the exact preview the person read. */
export class ShareSharedItem extends Command.Service<ShareSharedItem>()('shared-work-item/Share', {
  args: { preview: Preview },
  success: SharedItemMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ preview }) =>
        client.invoke(sharedShare, preview).pipe(
          Effect.match({
            onSuccess: answer => SharedItemMessage.Shared({ notice: `Shared with your list · version ${String(answer.version)}` }),
            onFailure: error => SharedItemMessage.ShareFailed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const SharedItemModel = Schema.Struct({
  phase: Phase,
  preview: Schema.NullOr(Preview),
  id: Schema.String,
  /** Whether this installation may share at all: a contributor's sheet draws nothing of this plugin. */
  maintainer: Schema.Boolean,
  busy: Schema.Boolean,
  error: Schema.String,
  notice: Schema.String,
})
type SharedItemModel = typeof SharedItemModel.Type

const styles = {
  box: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    paddingBlock: 1.5,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
  }),
  label: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  title: css.class({ margin: 0, color: 'fg', fontSize: 'md' }),
  text: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', lineHeight: 'base', overflowWrap: 'anywhere' }),
  actions: css.class({ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }),
  notice: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
}

const Def = Html.component({ name: 'SharedWorkItem', model: SharedItemModel, message: SharedItemMessage, events: IslandEvents })

const previewed = (preview: typeof Preview.Type, id: string) => preview.publicItems.find(item => item.id === id)

export const SharedItemNoDeps = Def.make({
  init: $ => $.set({ phase: 'reading', preview: null, id: '', maintainer: false, busy: false, error: '', notice: '' }).run(ReadSharedItem.make({})),
  update: {
    Read: ($, { phase, preview, id, maintainer }) => $.evolve({ phase, preview, id, maintainer, busy: false, error: '' }),
    PressedShare: $ => {
      const preview = $.model.preview
      if (preview === null) return $
      return $.evolve({ busy: true, error: '', notice: '' }).run(ShareSharedItem.make({ preview }))
    },
    Shared: ($, { notice }) => $.evolve({ phase: 'shared', busy: false, notice }),
    ShareFailed: ($, { message }) => $.evolve({ busy: false, error: message }),
  },
  view: (h, model) => {
    // Nothing to say: an installation without a joined list, a contributor (who shares nothing), or a task the review
    // refuses. The sheet draws its own sections exactly as it did before this plugin contributed an item.
    if (!model.maintainer || model.phase === 'reading' || model.phase === 'nothing') return h.span

    const error = model.error === '' ? null : h.p.attr('role', 'alert').attr('data-shared-item-error', '').class(inlineError).children(model.error)
    const notice = model.notice === '' ? null : h.p.attr('role', 'status').attr('data-shared-item-notice', '').class(styles.notice).children(model.notice)

    if (model.phase === 'shared')
      return h.div.class(styles.box).attr('data-shared-item', 'shared').children(h.p.class(styles.label).children('On the shared list.'), notice)

    const shown = model.preview === null ? undefined : previewed(model.preview, model.id)
    if (shown === undefined) return h.span

    return h.div
      .class(styles.box)
      .attr('data-shared-item', 'open')
      .children(
        h.p.class(styles.label).children('Others will see'),
        h.p.class(styles.title).attr('data-shared-item-title', '').children(shown.title),
        h.p.class(styles.text).attr('data-shared-item-text', '').children(shown.text),
        h.p.class(styles.label).children('Only what these two lines say leaves this installation.'),
        error,
        h.div.class(styles.actions).children(
          h.button
            .attr('type', 'button')
            .attr('data-shared-item-share', model.id)
            .attr('disabled', model.busy ? '' : undefined)
            .class(classes(buttonClasses.secondarySm, phoneTargets))
            .on('click', SharedItemMessage.PressedShare())
            .children(model.busy ? 'Sharing…' : 'Share this task'),
        ),
      )
  },
})

export const SharedItem = SharedItemNoDeps.pipe(Component.provide([ReadSharedItem.layer, ShareSharedItem.layer], { local: true }))

export default { component: SharedItem, events: IslandEvents } satisfies IslandModule
