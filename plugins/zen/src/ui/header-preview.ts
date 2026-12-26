import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes } from '@notrecode/web-plugin/design'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { Effect, Option, Schema } from 'effect'
import { zenStyles } from './zen-styles.ts'

const PortalRead = Schema.Struct({
  id: Schema.String,
  status: Schema.String,
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
})
type PortalItem = typeof PortalRead.Type

const PortalListAnswer = Schema.Array(PortalRead)
const decodePortals = Schema.decodeUnknownOption(PortalListAnswer)

const TicketAnswer = Schema.Struct({ url: Schema.String })
const decodeTicket = Schema.decodeUnknownOption(TicketAnswer)

const HeaderPreviewModel = Schema.Struct({
  threadId: Schema.String,
  open: Schema.Boolean,
})

const HeaderPreviewMessage = UiSchema.TaggedEnum({
  Configured: { threadId: Schema.String },
  Pressed: {},
  Loaded: {
    url: Schema.NullOr(Schema.String),
    title: Schema.String,
    error: Schema.NullOr(Schema.String),
  },
})

const previewClosed = () =>
  HeaderPreviewMessage.Loaded({
    url: null,
    title: '',
    error: null,
  })

class Configure extends Command.Service<Configure>()('zen-header-preview/Configure', {
  args: {},
  success: HeaderPreviewMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* Effect.serviceOption(IslandParams)
      const threadId = Option.getOrElse(
        Option.map(params, value => value.threadId ?? ''),
        () => '',
      )

      return () => Effect.succeed(HeaderPreviewMessage.Configured({ threadId }))
    }),
  )
}

class LoadPreview extends Command.Service<LoadPreview>()('zen-header-preview/Load', {
  args: { threadId: Schema.String },
  success: HeaderPreviewMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ threadId }: { readonly threadId: string }) =>
        client.invokeById('portals.list', { thread: threadId }, { readOnly: true }).pipe(
          Effect.flatMap(raw => {
            const portals: ReadonlyArray<PortalItem> = Option.getOrElse(decodePortals(raw), (): ReadonlyArray<PortalItem> => [])
            const open = portals.find(portal => portal.status === 'open')
            if (open === undefined) return Effect.succeed(previewClosed())
            return client.invokeById('portals.ticket', { id: open.id }).pipe(
              Effect.map(ticketRaw =>
                Option.match(decodeTicket(ticketRaw), {
                  onNone: previewClosed,
                  onSome: ticket =>
                    HeaderPreviewMessage.Loaded({
                      url: ticket.url,
                      title: open.title ?? 'Preview',
                      error: null,
                    }),
                }),
              ),
              Effect.orElseSucceed(previewClosed),
            )
          }),
          Effect.orElseSucceed(previewClosed),
        )
    }),
  )
}

const HeaderPreviewDef = Html.component({
  name: 'HeaderPreview',
  model: HeaderPreviewModel,
  message: HeaderPreviewMessage,
  events: IslandEvents,
})

const HeaderPreviewNoDeps = HeaderPreviewDef.make({
  init: $ => $.set({ threadId: '', open: false }).run(Configure.make()),
  update: {
    Configured: ($, { threadId }) => $.evolve({ threadId }),
    Pressed: $ => {
      if ($.model.open) {
        return $.evolve({ open: false }).emit(
          IslandEvents.Answered({ value: { _zen: 'previewState', open: false, loading: false, url: null, title: '', error: null } }),
        )
      }
      if ($.model.threadId === '') return $
      return $.evolve({ open: true })
        .emit(IslandEvents.Answered({ value: { _zen: 'previewState', open: true, loading: true, url: null, title: '', error: null } }))
        .run(LoadPreview.make({ threadId: $.model.threadId }))
    },
    Loaded: ($, { url, title, error }) => {
      if ($.model.open === false) return $
      return $.emit(IslandEvents.Answered({ value: { _zen: 'previewState', open: true, loading: false, url, title, error } }))
    },
  },
  view: (h, model) => {
    if (model.threadId === '') return h.span.attr('hidden', '')
    return h.button
      .attr('type', 'button')
      .attr('id', 'zen-preview-btn')
      .attr('aria-label', 'Preview')
      .attr('aria-pressed', model.open ? 'true' : 'false')
      .class(classes(zenStyles.iconButton, zenStyles.diffToggle))
      .on('click', HeaderPreviewMessage.Pressed())
      .children(h.span.attr('aria-hidden', 'true').class(iconMasks.play))
  },
})

const component = HeaderPreviewNoDeps.pipe(Component.provide([Configure.layer, LoadPreview.layer], { local: true }))

export default { component, events: IslandEvents } satisfies IslandModule
