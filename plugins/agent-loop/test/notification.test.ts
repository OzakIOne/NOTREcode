import { assert, describe, it } from '@effect/vitest'
import { contribute, definePlugin, Kernel, makeKernel } from '@maocode/kernel'
import { type NotificationEvent, notifyPublish, PublishReceipt } from '@maocode/runtime-contracts/notifications'
import { Effect } from 'effect'
import { type AskedQuestion, publishQuestionAsked, questionAskedDedupeKey, questionAskedKind, questionNotificationKinds } from '../src/notification.ts'

const question: AskedQuestion = {
  participant: 'alice',
  questionId: 'q-1',
  choices: ['SQLite (Recommended)', 'Postgres'],
  thread: 'thread-1',
  title: 'Question: Which database should the tests use?',
  body: 'Which database should the tests use?\n- SQLite (Recommended): No setup.\n- Postgres\nmao questions answer q-1 --selected …',
}

/** A receiver that records what it accepts, with no inbox and no database behind it. */
const receiver = (accepted: Array<NotificationEvent>) =>
  definePlugin({
    id: 'notification-receiver-fixture',
    version: '1.0.0',
    operations: [notifyPublish],
    setup: Effect.succeed([
      contribute(notifyPublish).impl({
        name: 'capture',
        run: input =>
          Effect.sync(() => {
            accepted.push(input)
            return PublishReceipt.make({ _tag: 'Accepted' })
          }),
      }),
    ]),
  })

describe('questions.asked notification', () => {
  it.effect('publishes one blocking event to the person whose answer the turn needs, with the labels it offers', () =>
    Effect.gen(function* () {
      const accepted: Array<NotificationEvent> = []
      const kernel = yield* makeKernel([receiver(accepted)])
      const receipt = yield* publishQuestionAsked(question).pipe(Effect.provideService(Kernel, kernel))
      assert.deepStrictEqual(receipt, PublishReceipt.make({ _tag: 'Accepted' }))
      const [event] = accepted
      if (event === undefined) return yield* Effect.die('no event')
      assert.deepStrictEqual(event.audience, { _tag: 'Participant', participant: 'alice' })
      assert.strictEqual(event.kind, 'questions.asked')
      assert.strictEqual(event.producer, 'agent-loop')
      assert.strictEqual(event.severity, 'blocking')
      assert.deepStrictEqual(event.subject, { kind: 'question', id: question.questionId, thread: 'thread-1' })
      assert.deepStrictEqual(event.payload, { questionId: question.questionId, choices: ['SQLite (Recommended)', 'Postgres'] })
      assert.strictEqual(event.dedupeKey, questionAskedDedupeKey(question.questionId, question.participant))
      assert.strictEqual(event.title, question.title)
      assert.strictEqual(event.body, question.body)
    }),
  )

  it.effect('with no center, publishing is a cheap no-op instead of a dependency', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([])
      assert.deepStrictEqual(yield* publishQuestionAsked(question).pipe(Effect.provideService(Kernel, kernel)), PublishReceipt.make({ _tag: 'NoAdapter' }))
      assert.strictEqual(questionAskedKind.severity, 'blocking')
      assert.lengthOf(questionNotificationKinds, 1)
    }),
  )
})
