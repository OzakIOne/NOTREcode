import { type GivenAnswer, QuestionAnswers } from '@notrecode/agent-loop/question-answers'
import { Option, Schema } from 'effect'
import type { CaptureAnnotation } from './asks.ts'

/**
 * A message that answers question cards carries the person's name, but its text is written here: it repeats each question
 * and the option picked. None of that is a request. Only what the person typed beside a choice can be one, about the
 * question it answers.
 */

/** The answers one message gave. */
interface Given {
  readonly seq: number
  readonly answers: ReadonlyArray<GivenAnswer>
}

const AnswersPart = Schema.Struct({
  _tag: Schema.Literal('Extension'),
  kind: Schema.Literal(QuestionAnswers.partKind),
  data: QuestionAnswers.Data,
})
const decodeAnswersPart = Schema.decodeUnknownOption(AnswersPart)

/** The answers in a message's parts, as data. */
const inParts = (parts: ReadonlyArray<unknown>): ReadonlyArray<GivenAnswer> =>
  parts.flatMap(part => Option.toArray(decodeAnswersPart(part))).flatMap(part => part.data.answers)

/** Whether a text is the one written for these answers, or reads as such a text on its own. */
const isWritten = (text: string, answers: ReadonlyArray<GivenAnswer>) =>
  (answers.length > 0 && text.trim() === QuestionAnswers.text(answers).trim()) || Option.isSome(QuestionAnswers.allFromText(text))

/** The person's own words in these answers, each about the question it answers. */
const wordsIn = (given: ReadonlyArray<Given>): ReadonlyArray<CaptureAnnotation> =>
  given.flatMap(({ seq, answers }) =>
    answers.flatMap(answer =>
      answer.custom === null || answer.custom.trim() === '' ? [] : [{ seq, text: answer.custom, quote: QuestionAnswers.shortQuestion(answer), message: seq }],
    ),
  )

/** Messages passed as text, with the answers messages among them taken apart. */
const split = <M extends { readonly seq: number; readonly text: string }>(messages: ReadonlyArray<M>) => {
  const read = messages.map(message => ({ message, answers: Option.getOrElse(QuestionAnswers.allFromText(message.text), () => []) }))
  return {
    messages: read.filter(each => each.answers.length === 0).map(each => each.message),
    given: read.filter(each => each.answers.length > 0).map(({ message, answers }) => ({ seq: message.seq, answers })),
  }
}

/** The questions a person answered, newest answer last: not one they skipped, nor one whose recommended option applied by itself. */
const answered = (given: ReadonlyArray<Given>) =>
  given.flatMap(({ seq, answers }) =>
    answers
      .filter(answer => answer.how !== 'recommended' && (answer.selected.length > 0 || answer.custom !== null || (answer.attachments ?? []).length > 0))
      .map(answer => ({ seq, question: answer.questionId })),
  )

export class QuestionAnswerCaptures {
  static readonly inParts = inParts
  static readonly isWritten = isWritten
  static readonly wordsIn = wordsIn
  static readonly split = split
  static readonly answered = answered
}
