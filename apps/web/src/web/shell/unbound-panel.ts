import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { uiContributions } from '@notrecode/runtime-contracts/ui-contribution'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { ThreadPicker } from '@notrecode/web-plugin/thread-picker'
import { Effect, Schema } from 'effect'
import { KernelClient } from '../kernel-client.ts'

/**
 * What a view of one thread (Files, Changes, Approval mode) offers while no thread is focused: Choose a thread, which
 * pins the view to the picked one where it stands. The thread itself is not opened: a phone has no room beside it.
 */
const UnboundMessage = UiSchema.TaggedEnum({
  Pressed: {},
  Found: { from: Schema.String },
  Chosen: { threadId: Schema.String },
  Closed: {},
})

const UnboundEvents = UiSchema.TaggedEnum({ Chosen: { threadId: Schema.String } })

/** The operation that lists the threads, as the plugin that mentions them declares it; `''` when none does. */
class FindThreadList extends Command.Service<FindThreadList>()('unbound-panel/FindThreadList', { args: {}, success: UnboundMessage }) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client => () =>
        client.invoke(uiContributions, { evaluated: false, themes: 'without' }).pipe(
          Effect.map(entries => entries.find(entry => entry._tag === 'MentionSource' && entry.kind === 'thread')),
          Effect.map(source => UnboundMessage.Found({ from: source?._tag === 'MentionSource' ? source.operation : '' })),
          Effect.orElseSucceed(() => UnboundMessage.Found({ from: '' })),
        ),
    ),
  )
}

const UnboundPanelNoDeps = Html.component({
  name: 'UnboundPanel',
  props: Schema.Struct({ panel: Schema.String }),
  model: Schema.Struct({ from: Schema.NullOr(Schema.String) }),
  message: UnboundMessage,
  events: UnboundEvents,
}).make({
  init: $ => $.set({ from: null }),
  update: {
    Pressed: $ => $.run(FindThreadList.make({})),
    Found: ($, { from }) => $.set({ from }),
    Chosen: ($, { threadId }) => $.set({ from: null }).emit(UnboundEvents.Chosen({ threadId })),
    Closed: $ => $.set({ from: null }),
  },
  view: (h, model) =>
    h.div.children(
      Button(h, { props: { type: 'button' }, onPress: UnboundMessage.Pressed() })
        .attr('data-choose-thread', '')
        .class(buttonClasses.secondarySm)
        .children('Choose a thread'),
      model.from !== null &&
        ThreadPicker(h, {
          key: 'picker',
          props: {
            id: `unbound-${h.props.panel}`,
            title: 'Choose a thread',
            empty: 'No thread yet',
            ...(model.from === '' ? { threads: [] } : { from: model.from }),
            without: [],
          },
          onEmit: {
            Chosen: ({ threadId }) => UnboundMessage.Chosen({ threadId }),
            Closed: () => UnboundMessage.Closed(),
          },
        }),
    ),
})

export const UnboundPanel = UnboundPanelNoDeps.pipe(Component.provide(FindThreadList.layer))
