import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { describeError } from '@notrecode/web-plugin/errors'
import { Effect, Schema } from 'effect'
import { Question, questionsAnswer, questionsGet } from '../question-contracts.ts'
import { QuestionAnswer } from './question-answer.ts'

/**
 * The ask-the-user card under a `questions.ask` tool row (`timeline.card:questions.ask`): the question, its preview in a
 * sandboxed frame, and the composer the Questions panel's open row draws (`QuestionAnswer.form`), so a question
 * answers the same way in the timeline and in the panel. The slot passes `{ threadId, callId }`.
 */

const Draft = Schema.Struct({ selected: Schema.Array(Schema.String), custom: Schema.String })

export const QuestionCardMessage = UiSchema.TaggedEnum({
  Loaded: { question: Question },
  Failed: { error: Schema.String },
  Toggled: { label: Schema.String },
  Typed: { text: Schema.String },
  Submitted: {},
  Skipped: {},
  UseReply: { messageId: Schema.String },
})

/** The question this card stands for: the one the slot's `questions.ask` call asked, read once at mount. */
export class ReadQuestion extends Command.Service<ReadQuestion>()('question-card/Read', { args: {}, success: QuestionCardMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams
      const client = yield* KernelClient

      return () =>
        client.invoke(questionsGet, { threadId: params['threadId'] ?? '', callId: params['callId'] ?? '' }).pipe(
          Effect.match({
            onSuccess: question => QuestionCardMessage.Loaded({ question }),
            onFailure: error => QuestionCardMessage.Failed({ error: describeError(error) }),
          }),
        )
    }),
  )
}

/**
 * `questions.answer`: the draft, a skip (nothing chosen), or the agent's proposed reply confirmed by its message id. The
 * question as it stands after the answer comes back, so the card settles on what the kernel stored.
 */
export class AnswerQuestion extends Command.Service<AnswerQuestion>()('question-card/Answer', {
  args: { id: Schema.String, draft: Draft, fromMessageId: Schema.optionalKey(Schema.String) },
  success: QuestionCardMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return input =>
        client
          .invoke(
            questionsAnswer,
            input.fromMessageId === undefined
              ? QuestionAnswer.inputOf({ id: input.id, draft: input.draft })
              : { id: input.id, fromMessageId: input.fromMessageId },
          )
          .pipe(
            Effect.match({
              onSuccess: question => QuestionCardMessage.Loaded({ question }),
              onFailure: error => QuestionCardMessage.Failed({ error: describeError(error) }),
            }),
          )
    }),
  )
}

// One surface (DESIGN.md principle 15): the card is the only box; its choices are plain rows inside its padding.
const styles = {
  card: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    marginTop: 0.5,
    marginBottom: 1,
    padding: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    overflow: 'hidden',
  }),
  prompt: css.class({ margin: 0, fontWeight: 'medium', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }),
  settled: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  alert: css.class({ margin: 0, color: 'danger', fontSize: 'sm' }),
}

/** What a settled question reads as: its answer in words, or why none came; null while it waits. */
const settledText = (question: Question): string | null => {
  if (question.status === 'open') return null
  if (question.status === 'withdrawn') return 'Withdrawn without an answer'
  if (question.status === 'skipped') return 'Skipped'
  if (question.status === 'expired') return 'Expired without an answer'
  return `Answered: ${question.answer === null ? '' : QuestionAnswer.wordsOf(question.answer)}`
}

const QuestionCardModel = Schema.Struct({
  question: Schema.NullOr(Question),
  draft: Draft,
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
})

const Def = Html.component({ name: 'QuestionCard', model: QuestionCardModel, message: QuestionCardMessage, events: IslandEvents })

export const QuestionCardNoDeps = Def.make({
  init: $ => $.set({ question: null, draft: { selected: [], custom: '' }, busy: false, error: null }).run(ReadQuestion.make()),
  update: {
    Loaded: ($, { question }) => $.evolve({ question, busy: false, error: null }),
    Failed: ($, { error }) => $.evolve({ busy: false, error }),
    Toggled: ($, { label }) =>
      $.evolve({
        draft: {
          ...$.model.draft,
          selected: QuestionAnswer.toggled({ selected: $.model.draft.selected, multiSelect: $.model.question?.multiSelect === true, label }),
        },
      }),
    Typed: ($, { text }) => $.evolve({ draft: { ...$.model.draft, custom: text } }),
    Submitted: $ => {
      const question = $.model.question
      if (question === null || $.model.busy || !QuestionAnswer.ready($.model.draft)) return $
      return $.evolve({ busy: true, error: null }).run(AnswerQuestion.make({ id: question.id, draft: $.model.draft }))
    },
    Skipped: $ => {
      const question = $.model.question
      if (question === null || $.model.busy) return $
      return $.evolve({ busy: true, error: null }).run(AnswerQuestion.make({ id: question.id, draft: { selected: [], custom: '' } }))
    },
    UseReply: ($, { messageId }) => {
      const question = $.model.question
      if (question === null || $.model.busy) return $
      return $.evolve({ busy: true, error: null }).run(AnswerQuestion.make({ id: question.id, draft: { selected: [], custom: '' }, fromMessageId: messageId }))
    },
  },
  view: (h, model) => {
    const question = model.question
    const alert = model.error === null ? [] : [h.p.attr('role', 'alert').class(styles.alert).children(model.error)]
    if (question === null)
      return h.section
        .attr('data-question', 'loading')
        .class(styles.card)
        .children(...(model.error === null ? [h.p.class(styles.prompt).children('Question…')] : alert))
    const settled = settledText(question)
    return h.section
      .attr('data-question', question.status)
      .attr('aria-label', 'Question from the agent')
      .class(styles.card)
      .children(
        h.p.class(styles.prompt).children(question.question),
        ...(question.preview === null ? [] : [QuestionAnswer.preview(h, { html: question.preview, label: 'Preview', choice: false })]),
        settled === null
          ? QuestionAnswer.form(h, {
              id: question.id,
              options: question.options.map(option => ({ label: option.label, description: option.description ?? null, preview: option.preview ?? null })),
              multiSelect: question.multiSelect,
              allowCustom: question.allowCustom,
              draft: model.draft,
              proposal: question.proposal === undefined ? null : { messageId: question.proposal.messageId, text: QuestionAnswer.wordsOf(question.proposal) },
              busy: model.busy,
              onChoice: label => QuestionCardMessage.Toggled({ label }),
              onTyped: text => QuestionCardMessage.Typed({ text }),
              onUseReply: messageId => QuestionCardMessage.UseReply({ messageId }),
              answer: QuestionCardMessage.Submitted(),
              skip: QuestionCardMessage.Skipped(),
            })
          : h.p.attr('data-answer', '').class(styles.settled).children(settled),
        ...alert,
      )
  },
})

/** Each card reads its own slot's params (`local`): a shared layer would read the first card's question for all. */
export const QuestionCard = QuestionCardNoDeps.pipe(Component.provide([ReadQuestion.layer, AnswerQuestion.layer], { local: true }))

export default { component: QuestionCard, events: IslandEvents } satisfies IslandModule
