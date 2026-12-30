import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Schema } from 'effect'
import { bodyTools } from './tool-body-data.ts'

/**
 * "Pick a folder" beside a file or shell tool row that a plain chat refused (`timeline.tool.meta`): a thread started
 * with no folder asks for one before its tools run, and one click here opens the thread's folder picker
 * (`page.thread.folder.pick`). The slot passes `{ threadId, tool, status }`; only a failed row of these tools reads the
 * thread (`threads.get`), and only one with no folder draws the button.
 */

const Thread = Schema.Struct({ project: Schema.NullOr(Schema.String), folder: Schema.optionalKey(Schema.Literal('none')) })
const decodeThread = Schema.decodeUnknownEffect(Thread)

const FolderAskMessage = UiSchema.TaggedEnum({ Read: { needsFolder: Schema.Boolean }, Pressed: {} })

class ReadThread extends Command.Service<ReadThread>()('folder-ask/ReadThread', { args: {}, success: FolderAskMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams
      const client = yield* KernelClient

      return () => {
        const threadId = params['threadId'] ?? ''
        if (threadId === '' || params['status'] !== 'failed' || !bodyTools.includes(params['tool'] ?? ''))
          return Effect.succeed(FolderAskMessage.Read({ needsFolder: false }))
        return client.invokeById('threads.get', { thread: threadId }).pipe(
          Effect.flatMap(decodeThread),
          Effect.map(thread => FolderAskMessage.Read({ needsFolder: thread.folder === 'none' && thread.project === null })),
          Effect.orElseSucceed(() => FolderAskMessage.Read({ needsFolder: false })),
        )
      }
    }),
  )
}

const styles = {
  button: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    height: '24px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'xs',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '1px' },
    phone: { height: 'tap', fontSize: 'sm' },
  }),
}

const FolderAskDef = Html.component({
  name: 'FolderAsk',
  model: Schema.Struct({ needsFolder: Schema.Boolean }),
  message: FolderAskMessage,
  events: IslandEvents,
})

const FolderAskNoDeps = FolderAskDef.make({
  init: $ => $.set({ needsFolder: false }).run(ReadThread.make()),
  update: {
    Read: ($, { needsFolder }) => $.set({ needsFolder }),
    Pressed: $ => $.emit(IslandEvents.RunCommand({ command: 'thread.folder.pick', input: {} })),
  },
  view: (h, model) =>
    model.needsFolder
      ? h.button.attr('type', 'button').attr('data-folder-ask', '').class(styles.button).on('click', FolderAskMessage.Pressed()).children('Pick a folder')
      : h.span,
})

// Per instance: each row reads its own thread and status.
const FolderAsk = FolderAskNoDeps.pipe(Component.provide([ReadThread.layer], { local: true }))

export default { component: FolderAsk, events: IslandEvents } satisfies IslandModule
