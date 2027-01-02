import { Html } from '@effect/ui/html'
import { Schema } from 'effect'
import { CloudDraft } from '@notrecode/web-plugin/cloud-draft'
import { CloudSheetDialog, CloudSheetEvents } from '@notrecode/web-plugin/cloud-sheet'
import { ThreadViewMessage } from './thread-view-part.ts'

/** The cloud operations the provider sheet calls: the sheet's package names none, so the thread panel that opens it does. */
const cloudOperations = { places: 'cloud.places', start: 'cloud.start', add: 'cloud.add', check: 'cloud.check' }

/**
 * Codex cloud… or Claude Code cloud… over the new-thread page: the sheet hangs from the Runs on chip and sends the
 * composer's text. Lazy like the start bar (`thread-panel-part.ts`), so the page's own code carries none of the sheet's
 * props or its events' mapping; what the sheet reports becomes the thread view's messages here.
 */
export const CloudAdd = Html.component({
  name: 'CloudAdd',
  props: Schema.Struct({
    id: Schema.String,
    /** The id of the element the sheet hangs from (the Runs on chip). */
    anchor: Schema.String,
    provider: Schema.Literals(['codex', 'claude']),
    /** The folder the thread starts from. */
    path: Schema.String,
    /** The composer's text: the exact message the sheet shows and sends. */
    message: Schema.String,
    draft: CloudDraft,
  }),
  model: Schema.Null,
  message: CloudSheetEvents,
  events: ThreadViewMessage,
}).make({
  init: () => null,
  update: {
    // Only a recorded session names the chip; the saved default (Remember) is never written from here.
    Closed: ($, event) =>
      $.emit(
        ThreadViewMessage.ClosedAdd({
          result: '',
          cloudDraft: event.draft,
          ...(event.session === '' ? {} : { cloudRun: $.props.provider }),
        }),
      ),
    WentBack: ($, event) => $.emit(ThreadViewMessage.ClosedAdd({ result: '', cloudDraft: event.draft, back: true })),
  },
  view: h =>
    CloudSheetDialog(h, {
      key: 'cloud-sheet',
      props: {
        id: h.props.id,
        anchor: h.props.anchor,
        provider: h.props.provider,
        path: h.props.path,
        message: h.props.message,
        draft: h.props.draft,
        operations: cloudOperations,
      },
      onEmit: event => event,
    }),
})
