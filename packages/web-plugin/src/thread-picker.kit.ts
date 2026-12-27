import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Schema } from 'effect'
import { buttonClasses } from './button-classes.ts'
import { KitAction, type KitEntry } from './kit.ts'
import { ThreadPicker } from './thread-picker.ts'

/** The picker behind a button, as a view opens it: over three invented threads, and a pick changes nothing. */
const offered = [
  { id: 'kit-1', title: 'Wrap long lines', project: '/dev/files' },
  { id: 'kit-2', title: 'A minimap beside the scrollbar', project: '/dev/files' },
  { id: 'kit-3', title: 'Keep pictures with the draft', project: '/dev/composer' },
]

const DemoMessage = UiSchema.TaggedEnum({ Opened: {}, Closed: {}, Chosen: { title: Schema.String } })

const PickerDemo = Html.component({
  name: 'KitThreadPickerDemo',
  props: Schema.Struct({}),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: DemoMessage,
  events: KitAction,
}).make({
  init: () => ({ open: false }),
  update: {
    Opened: $ => $.evolve({ open: true }).emit(KitAction.Acted({ label: 'Opened' })),
    Closed: $ => $.evolve({ open: false }).emit(KitAction.Acted({ label: 'Closed' })),
    Chosen: ($, { title }) => $.evolve({ open: false }).emit(KitAction.Acted({ label: `Chose ${title}` })),
  },
  view: (h, model) =>
    h.span.children(
      h.button.attr('type', 'button').class(buttonClasses.secondary).on('click', DemoMessage.Opened()).children('Pick a thread…'),
      model.open &&
        ThreadPicker(h, {
          key: 'kit-thread-picker',
          props: { id: 'kit-thread-picker', title: 'Pick a thread', empty: 'No thread to pick.', threads: offered, without: [] },
          onEmit: { Chosen: ({ title }) => DemoMessage.Chosen({ title }), Closed: () => DemoMessage.Closed() },
        }),
    ),
})

export const threadPickerKit: KitEntry = {
  id: 'thread-picker',
  title: 'Thread picker',
  group: 'Overlays',
  source: "import { ThreadPicker } from '@notrecode/web-plugin/thread-picker'",
  covers: ['@notrecode/web-plugin/thread-picker'],
  description:
    'A dialog that asks for one thread: a search over the threads the given operation lists, each with its project. A pick emits Chosen, Escape emits Closed.',
  keywords: ['thread', 'picker', 'dialog', 'search', 'move', 'link'],
  props: [
    { name: 'id', type: 'string', description: 'Names its DOM ids.' },
    { name: 'title', type: 'string', description: 'What the pick does, as its heading.' },
    { name: 'empty', type: 'string', description: 'What it says with no thread to offer.' },
    { name: 'note', type: 'string', description: 'A line under the heading, optional.' },
    { name: 'from', type: 'string', description: 'The operation that lists the threads; left out when `threads` is given.' },
    { name: 'threads', type: 'ReadonlyArray<{ id, title, project }>', description: 'The threads themselves, without `from`.' },
    { name: 'without', type: 'ReadonlyArray<string>', description: 'The ids of the threads it leaves out.' },
  ],
  usage:
    "ThreadPicker(h, { key: 'pick', props: { id: 'pick', title: 'Move to thread', empty: 'No other thread', from: listOperation, without: [threadId] }, onEmit: { Chosen: ({ threadId }) => Message.Picked({ threadId }), Closed: () => Message.Closed() } })",
  examples: [
    {
      id: 'button',
      label: 'Press to open, Escape to close',
      states: ['default', 'open'],
      code: "ThreadPicker(h, { key: 'pick', props: { id: 'pick', title: 'Pick a thread', empty: 'No thread to pick.', threads, without: [] }, onEmit: { Chosen: ({ threadId, title }) => Message.Chosen({ threadId, title }), Closed: () => Message.Closed() } })",
      render: (h, act) => PickerDemo(h, { key: 'kit-thread-picker-demo', props: {}, onEmit: event => act(event.label) }),
    },
  ],
}
