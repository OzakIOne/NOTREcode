import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes } from '@notrecode/web-plugin/design'
import { describeError } from '@notrecode/web-plugin/errors'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { Effect, Option, Schema } from 'effect'
import { zenStyles } from './zen-styles.ts'

const DiffAnswer = Schema.Struct({ patch: Schema.String })
const decodeDiff = Schema.decodeUnknownOption(DiffAnswer)

const HeaderDiffModel = Schema.Struct({
  threadId: Schema.String,
  project: Schema.String,
  open: Schema.Boolean,
})

const HeaderDiffMessage = UiSchema.TaggedEnum({
  Configured: { threadId: Schema.String, project: Schema.String },
  Pressed: {},
  Loaded: { patch: Schema.NullOr(Schema.String), error: Schema.NullOr(Schema.String) },
})

class Configure extends Command.Service<Configure>()('zen-header-diff/Configure', {
  args: {},
  success: HeaderDiffMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* Effect.serviceOption(IslandParams)
      const threadId = Option.getOrElse(
        Option.map(params, value => value.threadId ?? ''),
        () => '',
      )
      const project = Option.getOrElse(
        Option.map(params, value => value.project ?? ''),
        () => '',
      )

      return () => Effect.succeed(HeaderDiffMessage.Configured({ threadId, project }))
    }),
  )
}

class LoadDiff extends Command.Service<LoadDiff>()('zen-header-diff/Load', {
  args: { project: Schema.String, threadId: Schema.String },
  success: HeaderDiffMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ project, threadId }: { readonly project: string; readonly threadId: string }) =>
        client.invokeById('vcs.diff', { root: project, thread: threadId, revision: '@' }, { readOnly: true }).pipe(
          Effect.map(raw =>
            Option.match(decodeDiff(raw), {
              onNone: () => HeaderDiffMessage.Loaded({ patch: null, error: 'Could not load changes.' }),
              onSome: answer => HeaderDiffMessage.Loaded({ patch: answer.patch, error: null }),
            }),
          ),
          Effect.match({
            onFailure: error => HeaderDiffMessage.Loaded({ patch: null, error: describeError(error) }),
            onSuccess: loaded => loaded,
          }),
        )
    }),
  )
}

const HeaderDiffDef = Html.component({
  name: 'HeaderDiff',
  model: HeaderDiffModel,
  message: HeaderDiffMessage,
  events: IslandEvents,
})

const HeaderDiffNoDeps = HeaderDiffDef.make({
  init: $ => $.set({ threadId: '', project: '', open: false }).run(Configure.make()),
  update: {
    Configured: ($, { threadId, project }) => $.evolve({ threadId, project }),
    Pressed: $ => {
      if ($.model.open) {
        return $.evolve({ open: false }).emit(IslandEvents.Answered({ value: { _zen: 'diffState', open: false, loading: false, patch: null, error: null } }))
      }
      if ($.model.threadId === '' || $.model.project === '') return $
      return $.evolve({ open: true })
        .emit(IslandEvents.Answered({ value: { _zen: 'diffState', open: true, loading: true, patch: null, error: null } }))
        .run(LoadDiff.make({ project: $.model.project, threadId: $.model.threadId }))
    },
    Loaded: ($, { patch, error }) => {
      if (!$.model.open) return $
      return $.emit(IslandEvents.Answered({ value: { _zen: 'diffState', open: true, loading: false, patch, error } }))
    },
  },
  view: (h, model) => {
    if (model.threadId === '' || model.project === '') return h.span.attr('hidden', '')
    return h.button
      .attr('type', 'button')
      .attr('id', 'zen-diff-btn')
      .attr('aria-label', 'Changes')
      .attr('aria-pressed', model.open ? 'true' : 'false')
      .class(classes(zenStyles.iconButton, zenStyles.diffToggle))
      .on('click', HeaderDiffMessage.Pressed())
      .children(h.span.attr('aria-hidden', 'true').class(iconMasks.diff))
  },
})

const component = HeaderDiffNoDeps.pipe(Component.provide([Configure.layer, LoadDiff.layer], { local: true }))

export default { component, events: IslandEvents } satisfies IslandModule
