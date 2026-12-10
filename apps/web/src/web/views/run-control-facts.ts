import { PendingApproval, PendingWait } from '@maocode/runs/contracts'
import { Schema } from 'effect'
import { makePanelChannels } from '../effect-ui/panel-channel.ts'

/**
 * What the run control tells its card (`run-control-component.ts`) on every draw. The thread panel keeps the run's
 * state, because the page's commands (`page.run.approve`, `page.run.reject`) and the ui-control snapshot read it; the
 * card draws it and reports which answer the person chose.
 */
/**
 * Who answered the run's approval, drawn where the buttons were: its kind and the name it resolved to. `race`: this page
 * pressed too and lost ("Already approved by"); otherwise it is everyone's receipt ("Approved by").
 */
/**
 * Who answered the wait the run rested on: an approval approved or rejected, or a question answered (where it was asked)
 * or skipped. `name` is `''` when the answer came from the question itself rather than from a person's press here.
 */
export const Decided = Schema.NullOr(
  Schema.Struct({
    kind: Schema.Literals(['approve', 'reject', 'answer', 'skip']),
    name: Schema.String,
    race: Schema.Boolean,
    /** A question wait's question ("Which style should the docs use?"), drawn muted above its record; absent otherwise. */
    question: Schema.optionalKey(Schema.String),
    /** The answer this page sent ("Concise"); `''` when it was answered elsewhere. */
    answer: Schema.optionalKey(Schema.String),
    /** When the run heard the answer, epoch milliseconds: the record's age ("now", "4m"). */
    at: Schema.optionalKey(Schema.Number),
  }),
)

/** The call the run is parked on, read from the thread view. */
export const RunControlCall = Schema.Struct({
  tool: Schema.String,
  summary: Schema.String,
  /** The call's main target (its command, its file) from the tool's declared view; absent when it declares none. */
  target: Schema.optionalKey(Schema.String),
  /** The operation id (`fs.write`) and the arguments as the timeline holds them, for the card's preview; a redacted call (D24) holds the marker. */
  operation: Schema.optionalKey(Schema.String),
  input: Schema.optionalKey(Schema.Json),
})
export type RunControlCall = typeof RunControlCall.Type

/**
 * One answer the plugin that parks a run on its tool declared (`ApprovalView`), drawn in place of Approve and Reject:
 * its words, how it sits in the row, and what the press runs (`page.*` or an operation id) with the run filled in.
 */
export const DeclaredAnswer = Schema.Struct({
  label: Schema.String,
  command: Schema.String,
  input: Schema.Record(Schema.String, Schema.Json),
  primary: Schema.Boolean,
  quiet: Schema.Boolean,
  /** What the press leads to, as the button's tooltip ("The agent continues without an answer"). */
  hint: Schema.String,
  /** The label beside an in-place question (a secondary link); empty keeps `label`. */
  formLabel: Schema.String,
})
export type DeclaredAnswer = typeof DeclaredAnswer.Type

/**
 * The open question a run waits on (`ApprovalView.question`), read with `questions.list` and answered in place with
 * `questions.answer`: its words without the asker's prefix, who asked, and how it may be answered.
 */
export const WaitingQuestion = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  /** The agent that asked ("codex"), from the wait's request; empty when the wait names none. */
  asker: Schema.String,
  options: Schema.Array(Schema.Struct({ label: Schema.String, description: Schema.String })),
  multiSelect: Schema.Boolean,
  allowCustom: Schema.Boolean,
})
export type WaitingQuestion = typeof WaitingQuestion.Type

export const RunControlFacts = Schema.Struct({
  /** The panel's id scope (`id-scope.ts`): empty for the focused thread tab, the panel id for every other. */
  scope: Schema.String,
  state: Schema.String,
  reason: Schema.String,
  pendingApproval: Schema.NullOr(PendingApproval),
  /** The explained wait the run rests in: the card's countdown line with Retry now and Stop. */
  pendingWait: Schema.NullOr(PendingWait),
  decided: Decided,
  /** The call the run is parked on, read from the thread view; absent until its event arrives. */
  call: Schema.NullOr(RunControlCall),
  answering: Schema.Boolean,
  error: Schema.String,
  /** The person holds the thread's `approve` right (`thread-rights.ts`): false draws the parked call waiting, no answers. */
  mayDecide: Schema.Boolean,
  /** The answers the waiting tool's `ApprovalView` declares; null keeps Approve, Allow for this thread and Reject. */
  declared: Schema.NullOr(Schema.Array(DeclaredAnswer)),
  /** The run waits on a question it asked (`ApprovalView.question`): the card says "Needs your answer". */
  asksQuestion: Schema.Boolean,
  /** That question once read: the card draws its choices; null until `questions.list` answers, or when none matched. */
  question: Schema.NullOr(WaitingQuestion),
})
export type RunControlFacts = typeof RunControlFacts.Type

const emptyFacts: RunControlFacts = {
  scope: '',
  state: '',
  reason: '',
  pendingApproval: null,
  pendingWait: null,
  decided: null,
  call: null,
  answering: false,
  error: '',
  mayDecide: true,
  declared: null,
  asksQuestion: false,
  question: null,
}

const sameCall = (left: RunControlFacts['call'], right: RunControlFacts['call']): boolean =>
  left === right ||
  (left !== null &&
    right !== null &&
    left.tool === right.tool &&
    left.summary === right.summary &&
    left.target === right.target &&
    left.operation === right.operation &&
    left.input === right.input)

/** Declared answers are rebuilt on every draw: equal when they say and run the same. */
const sameDeclared = (left: RunControlFacts['declared'], right: RunControlFacts['declared']): boolean =>
  left === right || (left !== null && right !== null && JSON.stringify(left) === JSON.stringify(right))

const sameFacts = (left: RunControlFacts, right: RunControlFacts): boolean =>
  left.scope === right.scope &&
  left.state === right.state &&
  left.reason === right.reason &&
  left.pendingApproval === right.pendingApproval &&
  left.pendingWait === right.pendingWait &&
  left.decided === right.decided &&
  sameCall(left.call, right.call) &&
  left.answering === right.answering &&
  left.error === right.error &&
  left.mayDecide === right.mayDecide &&
  sameDeclared(left.declared, right.declared) &&
  left.asksQuestion === right.asksQuestion &&
  JSON.stringify(left.question) === JSON.stringify(right.question)

/** One channel per thread tab, by the layout's panel id. */
export const runControlChannels = makePanelChannels({ empty: emptyFacts, same: sameFacts })
