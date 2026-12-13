import { Command, Component, Mount, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { composerDrafted, composerRemoteEdit, composerSharedRevision } from '@notrecode/web-plugin/composer'
import { Effect, Schema, Stream } from 'effect'
import { bindWhenShared } from './composer-presence.ts'
import { composerFieldIn } from './draft-field.ts'

/**
 * The thread composer, shared (`thread.composer.binder`, plan invite-collab C7): drawn inside the composer's form, this
 * item finds the form's field, waits in `composer-presence.ts` until a second person watches the thread, then binds the
 * field to the thread's composer draft and draws the others' carets on its own element. It tells the composer what
 * changed through the field's events (`@notrecode/web-plugin/composer`), so the composer imports nothing of drafts, and a
 * page without this plugin keeps a local composer.
 */

export const BinderMessage = UiSchema.TaggedEnum({ Configured: { threadId: Schema.String } })

/** The thread the slot hands over, read once: another thread is another item, keyed by its params. */
export class Configure extends Command.Service<Configure>()('drafts-binder/Configure', { args: {}, success: BinderMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams

      return () => Effect.succeed(BinderMessage.Configured({ threadId: params.threadId ?? '' }))
    }),
  )
}

const send = (field: HTMLElement, type: string, detail: Readonly<Record<string, string | number>>) => field.dispatchEvent(new CustomEvent(type, { detail }))

/** Binds the field of the form this element is drawn in, for as long as the element is on the page. */
export const SharedDraft = Mount.makeStream('DraftsSharedComposer', { args: { threadId: Schema.String } }, (element: Element, { threadId }) =>
  Stream.callback<never, never, KernelClient>(() =>
    Effect.gen(function* () {
      const container = element instanceof HTMLElement ? element : null
      const form = container?.closest('form') ?? null
      const field = form === null ? null : composerFieldIn(form)
      // Drawn outside a composer form there is no field to share.
      if (container === null || field === null) return yield* Effect.never
      const client = yield* KernelClient
      return yield* bindWhenShared({
        client,
        threadId,
        field,
        container,
        report: {
          text: value => send(field, composerDrafted, { value }),
          revision: revision => send(field, composerSharedRevision, revision),
          edited: edit => send(field, composerRemoteEdit, edit),
        },
      })
    }),
  ),
)

/** The binder without its services: what a scene test drives. */
export const ComposerBinderNoDeps = Html.component({
  name: 'DraftsComposerBinder',
  model: Schema.String,
  message: BinderMessage,
  events: IslandEvents,
}).make({
  init: $ => $.set('').run(Configure.make()),
  update: { Configured: ($, { threadId }) => $.set(threadId) },
  view: (h, threadId) => {
    const host = h.div.attr('data-part', 'composer-cursors').attr('aria-hidden', 'true')
    if (threadId === '') return host
    return host.attr('data-thread', threadId).onMount(SharedDraft({ threadId }).pipe(Mount.map(() => Component.noop)))
  },
})

export default {
  component: ComposerBinderNoDeps.pipe(Component.provide([Configure.layer], { local: true })),
  events: IslandEvents,
} satisfies IslandModule
