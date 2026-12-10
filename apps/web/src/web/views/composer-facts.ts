import { Schema } from 'effect'
import { makePanelChannels } from '../effect-ui/panel-channel.ts'
import { Pending } from './attachments.ts'

/**
 * What the thread view tells its composer (`composer-component.ts`) on every draw: the thread view keeps the draft, the
 * files and the run, because the page's commands (`page.composer.type`, `page.composer.send`) and its readback act on
 * that Model, while the composer owns the typing and the keys.
 */
export const ComposerFacts = Schema.Struct({
  /** The panel's id scope (`id-scope.ts`): empty for the focused thread tab, the panel id for every other. */
  scope: Schema.String,
  threadId: Schema.String,
  draft: Schema.String,
  /** The draft is an earlier message ↑ recalled, unedited: ↑ and ↓ walk the recall (`composer-recall.ts`). */
  recalling: Schema.Boolean,
  busy: Schema.Boolean,
  /** The turn waits on a question it asked: the card above answers it, and nothing runs to stop or steer. */
  answerWait: Schema.Boolean,
  runId: Schema.String,
  pending: Schema.Array(Pending),
  /** What Enter does while a turn runs (`web.busyEnter`): queue the draft, or steer the turn. */
  busyEnter: Schema.Literals(['queue', 'steer']),
})
export type ComposerFacts = typeof ComposerFacts.Type

const emptyFacts: ComposerFacts = {
  scope: '',
  threadId: '',
  draft: '',
  recalling: false,
  busy: false,
  answerWait: false,
  runId: '',
  pending: [],
  busyEnter: 'queue',
}

const sameFacts = (left: ComposerFacts, right: ComposerFacts): boolean =>
  left.scope === right.scope &&
  left.threadId === right.threadId &&
  left.draft === right.draft &&
  left.recalling === right.recalling &&
  left.busy === right.busy &&
  left.answerWait === right.answerWait &&
  left.runId === right.runId &&
  left.pending === right.pending &&
  left.busyEnter === right.busyEnter

/** One channel per thread tab, by the layout's panel id. */
export const composerChannels = makePanelChannels({ empty: emptyFacts, same: sameFacts })

/**
 * One text input while a question waits (Slack's and iMessage's reply in place), one channel per thread tab: who the
 * composer answers (`as`, which it publishes, with whether its field holds text), the question whose Answering chip was closed, and the composer's last send
 * as the answer (`custom`, counted by `sent`), which the question card answers with its picks. Deciding and drawing it
 * are the composer's and the card's lazy chunks; the page's commands drive it too.
 */
interface ComposerAnswer {
  readonly as: string
  /** The field holds text while it answers: the card's choices step back, since a send answers with those words. */
  readonly typing: boolean
  readonly dismissed: string
  readonly custom: string
  readonly sent: number
}

export const composerAnswers = makePanelChannels<ComposerAnswer>({
  empty: { as: '', typing: false, dismissed: '', custom: '', sent: 0 },
  same: (left, right) => left.as === right.as && left.typing === right.typing && left.dismissed === right.dismissed && left.sent === right.sent,
})

/** Sends `custom` as the answer of the question `panel`'s composer answers; false when it answers none or `custom` is blank. */
export const sendAnswer = (options: { readonly panel: string; readonly custom: string }): boolean => {
  const channel = composerAnswers.of(options.panel)
  const now = channel.current()
  if (now.as === '' || options.custom.trim() === '') return false
  channel.publish({ ...now, custom: options.custom, sent: now.sent + 1 })
  return true
}
