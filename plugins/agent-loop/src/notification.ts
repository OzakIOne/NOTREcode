import { CallerGrant, type Kernel, type Participant, withInvocation } from '@maocode/kernel'
import { type NotificationKind, NotificationKinds, type PublishReceipt } from '@maocode/runtime-contracts/notifications'
import { Clock, Effect, Schema } from 'effect'

/** The producer identity a question is published under; the center accepts the kind from this owner only. */
const agentLoopProducer: Participant = { id: 'agent-loop', kind: 'service' }

/**
 * An agent asked its person to choose, and its turn waits for the answer. The payload names the question and the labels
 * it offers, so a surface can offer one press per choice without re-reading the question's table; the body keeps the
 * preview text and the recovery command.
 */
export const questionAskedKind = NotificationKinds.define({
  id: 'questions.asked',
  title: 'An agent asks you a question',
  version: 1,
  producer: 'agent-loop',
  severity: 'blocking',
  payload: Schema.Struct({
    questionId: Schema.String.check(Schema.isMaxLength(200)),
    choices: Schema.Array(Schema.String.check(Schema.isMaxLength(80))),
  }),
})

/** The kind the center accepts from this producer, registered by whoever composes it with the center. */
export const questionNotificationKinds: ReadonlyArray<{
  readonly kind: NotificationKind<unknown>
  readonly owner: { readonly id: string; readonly kind: Participant['kind']; readonly installation: string | null }
}> = [{ kind: questionAskedKind, owner: { ...agentLoopProducer, installation: null } }]

/** One question is one row per recipient: asking the same question id again updates that row instead of stacking another. */
export const questionAskedDedupeKey = (id: string, participant: string): string => `question:${id}:${participant}`.slice(0, 400)

/** What one asked question says, and the person it waits on. */
export interface AskedQuestion {
  /** `question.recipient`: the person whose answer the turn needs. */
  readonly participant: string
  readonly questionId: string
  /** The labels offered; the answer is one of them. */
  readonly choices: ReadonlyArray<string>
  /** The thread to answer in: the relayed parent thread, or the asking thread. */
  readonly thread: string | null
  readonly title: string
  readonly body: string
}

/**
 * One neutral event, published as the agent-loop producer: a center stores it if one is loaded, and nothing happens
 * when it is not, so asking a question never depends on the inbox. The questions table stays the source of truth for
 * the answer.
 */
export const publishQuestionAsked = (question: AskedQuestion): Effect.Effect<PublishReceipt, never, Kernel> =>
  Effect.gen(function* () {
    const dedupeKey = questionAskedDedupeKey(question.questionId, question.participant)
    const questionId = question.questionId.slice(0, 200)
    const subject = {
      kind: 'question',
      id: questionId,
      ...(question.thread === null ? {} : { thread: question.thread }),
    }
    return yield* NotificationKinds.publish({
      kind: questionAskedKind,
      payload: {
        questionId,
        choices: question.choices.slice(0, 20).map(choice => choice.slice(0, 80)),
      },
      audience: { _tag: 'Participant', participant: question.participant },
      eventId: dedupeKey.slice(0, 200),
      dedupeKey,
      subject,
      title: question.title.slice(0, 200),
      body: question.body.slice(0, 2_000),
      occurredAt: yield* Clock.currentTimeMillis,
    }).pipe(
      withInvocation({
        participant: agentLoopProducer,
        scope: question.thread === null ? {} : { thread: question.thread },
        correlationId: `question-notification:${question.questionId}`.slice(0, 200),
      }),
      Effect.provideService(CallerGrant, undefined),
    )
  })
