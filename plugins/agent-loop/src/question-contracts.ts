import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

/**
 * Questions an agent asks the user, with choices and an optional HTML preview; the asking call waits for the answer.
 * Ported from DSH's ask-user tool (`@dshfiles/tool-ask-user` 0.1.0 and `@dshfiles/user-questions` 0.1.0, MIT,
 * astahmer/dshfiles): the input shape (question, options with descriptions, multi-select, a custom answer, a sandboxed
 * HTML preview) and the skip semantics. The asking call is an agent's tool, so questions live with the agent loop; the inbox shows each one as a row.
 */

const maxOptions = 12
const maxPreviewChars = 200_000

const QuestionOption = Schema.Struct({
  label: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(120)),
  description: Schema.optionalKey(Schema.Trimmed.check(Schema.isMaxLength(500))),
  /** Self-contained HTML shown under this choice in a sandboxed frame: a mockup, a chart or a table for that option. */
  preview: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(maxPreviewChars))),
})
type QuestionOption = typeof QuestionOption.Type

const QuestionStatus = Schema.Literals(['open', 'answered', 'skipped', 'withdrawn', 'expired'])
type QuestionStatus = typeof QuestionStatus.Type

const Answer = Schema.Struct({
  /** Labels of the chosen options; empty with no `custom` means the user skipped the question. */
  selected: Schema.Array(Schema.String),
  custom: Schema.NullOr(Schema.String),
  by: Schema.String,
  at: Schema.Int,
  /**
   * The person's own message this answer was confirmed from, when they answered from a chat reply instead of the choices.
   * Set by `questions.answer` only after the agent proposed that message and the person confirmed it: a claim over a
   * message is evidence, never an answer on its own.
   */
  fromMessageId: Schema.optionalKey(Schema.String),
})
type Answer = typeof Answer.Type

/**
 * The person's chat reply the agent reads as an answer, waiting for the person's confirmation: never terminal, never
 * wakes a run. `questions.answer` with `fromMessageId` is what turns it into the answer.
 */
const AnswerProposal = Schema.Struct({
  messageId: Schema.String,
  selected: Schema.Array(Schema.String),
  custom: Schema.NullOr(Schema.String),
  /** Who proposed it (an agent's participant id) and when. */
  by: Schema.String,
  at: Schema.Int,
})
type AnswerProposal = typeof AnswerProposal.Type

export const Question = Schema.Struct({
  id: Schema.String,
  /** Who asked (an agent's participant id) and on behalf of whom: the person whose inbox shows it. */
  askedBy: Schema.String,
  recipient: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  /** The top thread of the asking thread's delegation chain, where the question is relayed; absent when asked in a top-level thread. */
  relayThreadId: Schema.optionalKey(Schema.String),
  question: Schema.String,
  options: Schema.Array(QuestionOption),
  multiSelect: Schema.Boolean,
  allowCustom: Schema.Boolean,
  /** Self-contained HTML the UI shows in a sandboxed frame (no network, no access to the page); null without one. */
  preview: Schema.NullOr(Schema.String),
  status: QuestionStatus,
  answer: Schema.NullOr(Answer),
  /** The agent's proposed reading of a chat reply; the question stays `open` until the person confirms it. */
  proposal: Schema.optionalKey(AnswerProposal),
  createdAt: Schema.Int,
  expiresAt: Schema.Int,
})
export type Question = typeof Question.Type

export class QuestionNotFound extends Schema.TaggedError<QuestionNotFound>()('QuestionNotFound', { message: Schema.String, hint: Schema.String }) {}

export class QuestionRefused extends Schema.TaggedError<QuestionRefused>()('QuestionRefused', { message: Schema.String, hint: Schema.String }) {}

export class QuestionStorageFailure extends Schema.TaggedError<QuestionStorageFailure>()('QuestionStorageFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/**
 * The id cannot name one question: shorter than the prefix `mao questions list` prints, or a prefix several questions
 * share. `questions.answer` and `questions.get` accept the first 8+ characters of a question id.
 */
export class QuestionIdInvalid extends Schema.TaggedError<QuestionIdInvalid>()('QuestionIdInvalid', {
  /** What the caller passed, trimmed. */
  id: Schema.String,
  reason: Schema.Literals(['too-short', 'ambiguous']),
  /** The questions the prefix matches, newest first; empty when the prefix is too short to look one up. */
  matches: Schema.Array(Schema.String),
  message: Schema.String,
  hint: Schema.String,
}) {}

const QuestionError = Schema.Union([QuestionNotFound, QuestionRefused, QuestionIdInvalid, QuestionStorageFailure])

export const AskOutcome = Schema.Struct({
  questionId: Schema.String,
  status: QuestionStatus,
  selected: Schema.Array(Schema.String),
  custom: Schema.NullOr(Schema.String),
  /** What to do next, in words the model can act on. */
  note: Schema.String,
})
export type AskOutcome = typeof AskOutcome.Type

export const questionsAsk = defineOperation({
  id: 'questions.ask',
  kind: 'mutation',
  description:
    'Ask the user a question and wait for the answer: brief and self-contained, with `options` to pick from (put a recommended one first and say so), `multiSelect` for several, and `allowCustom` (default true) for a typed answer. `preview` is optional self-contained HTML (a mockup, a chart, a table) shown in a sandboxed frame with no network; an option can carry its own `preview` the same way, shown under its choice. Use it only for information or a decision inspection cannot settle; keep working on what the answer does not block. An empty answer means the user skipped it: continue without it and do not ask again. Runs only when the work needs the user’s decision.',
  input: Schema.Struct({
    question: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(4_000)),
    options: Schema.optionalKey(Schema.Array(QuestionOption).check(Schema.isMaxLength(maxOptions))),
    multiSelect: Schema.optionalKey(Schema.Boolean),
    allowCustom: Schema.optionalKey(Schema.Boolean),
    preview: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(maxPreviewChars))),
    threadId: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))),
    timeoutSeconds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 7 * 24 * 3_600 }))).annotate({
      description: 'How long to wait; default from config (30 minutes). An unanswered question expires.',
    }),
  }),
  output: AskOutcome,
  error: QuestionError,
})

export const questionsAnswer = defineOperation({
  id: 'questions.answer',
  kind: 'mutation',
  description:
    'Answer an open question: `selected` option labels and/or a `custom` text; neither skips it. The waiting agent continues with the answer. An expired question can still be answered: the asking thread gets the answer as a message and its agent is woken. Only a person answers. `fromMessageId` confirms the person’s own chat reply the agent proposed for this question, instead of the choices. Runs only when the user answers.',
  input: Schema.Struct({
    id: Schema.NonEmptyString.annotate({
      description: 'The full question id, or any unique prefix of at least 8 characters that `mao questions list` prints.',
    }),
    selected: Schema.optionalKey(Schema.Array(Schema.String).check(Schema.isMaxLength(maxOptions))),
    custom: Schema.optionalKey(Schema.Trimmed.check(Schema.isMaxLength(4_000))),
    fromMessageId: Schema.optionalKey(
      Schema.String.annotate({
        description: "The id of the person's own reply the agent proposed for this question: the answer is confirmed from that message.",
      }),
    ),
  }),
  output: Question,
  error: QuestionError,
})

export const questionsProposeAnswer = defineOperation({
  id: 'questions.proposeAnswer',
  kind: 'mutation',
  description:
    'Propose one of the person’s own replies as the answer to an open question, with the choice it reads as. Nothing is answered: the person confirms it, or answers another way, and the question stays open until then. Refused when the message is not the person’s own, is in another thread, or predates the question. Runs only when a reply actually answers a question you asked.',
  input: Schema.Struct({
    id: Schema.NonEmptyString.annotate({
      description: 'The full question id, or any unique prefix of at least 8 characters that `mao questions list` prints.',
    }),
    messageId: Schema.NonEmptyString.annotate({ description: 'The id of the person’s own message that reads as the answer.' }),
    selected: Schema.optionalKey(Schema.Array(Schema.String).check(Schema.isMaxLength(maxOptions))),
    custom: Schema.optionalKey(Schema.Trimmed.check(Schema.isMaxLength(4_000))),
  }),
  output: Question,
  error: QuestionError,
})

export const questionsWithdraw = defineOperation({
  id: 'questions.withdraw',
  kind: 'mutation',
  description:
    'Withdraw your own open question when its answer is no longer needed (the turn was cancelled, the answer was found elsewhere): the record keeps the question and its status becomes `withdrawn`, and the waiting call returns without an answer. Refused once the question is answered, skipped or expired. Runs only when you cancel a question you asked.',
  input: Schema.Struct({
    id: Schema.NonEmptyString.annotate({
      description: 'The full question id, or any unique prefix of at least 8 characters that `mao questions list` prints.',
    }),
  }),
  output: Question,
  error: QuestionError,
})

export const questionsGet = defineOperation({
  id: 'questions.get',
  kind: 'query',
  description:
    'One question with its choices, preview and answer: by `id`, or the question a `questions.ask` tool call of a thread asked (`threadId` + `callId`, as the timeline card asks). Read-only.',
  input: Schema.Struct({
    id: Schema.optionalKey(
      Schema.String.annotate({ description: 'The full question id, or any unique prefix of at least 8 characters that `mao questions list` prints.' }),
    ),
    threadId: Schema.optionalKey(Schema.String),
    callId: Schema.optionalKey(Schema.String),
  }),
  output: Question,
  error: QuestionError,
})

export const questionsList = defineOperation({
  id: 'questions.list',
  kind: 'query',
  description:
    'Questions asked of the caller, newest first; `status: "open"` (default) lists what still waits for an answer, and `status: "all"` every status including answered, withdrawn and expired. Read-only.',
  input: Schema.Struct({
    status: Schema.optionalKey(Schema.Literals(['open', 'all', 'answered', 'skipped', 'withdrawn', 'expired'])),
    threadId: Schema.optionalKey(Schema.String),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  }),
  output: Schema.Array(Question),
  error: QuestionError,
})

export const questionOperations = [questionsAsk, questionsAnswer, questionsProposeAnswer, questionsWithdraw, questionsGet, questionsList] as const

/** `plugins.builtin.agent-loop.config.questions`. */
export const QuestionsOptions = Schema.Struct({
  /** Off: no question tools. Default on: asking is how an agent gets a decision instead of guessing. */
  enabled: Schema.optionalKey(Schema.Boolean),
  /** How long a question waits when the call names no timeout. Default 1800 s. */
  defaultTimeoutSeconds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 7 * 24 * 3_600 }))),
  /** How often a waiting call looks for an answer given in another process. Default 1000 ms. */
  pollMillis: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 60_000 }))),
  /** Relay a subagent's question to the top thread of its delegation chain. Default on. */
  relayToParent: Schema.optionalKey(Schema.Boolean),
  /** Let the person still answer a question that expired: the asking thread gets the answer as a message and its agent a turn. Default on. */
  lateAnswers: Schema.optionalKey(Schema.Boolean),
})
export type QuestionsOptions = typeof QuestionsOptions.Type
