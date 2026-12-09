import { assert, describe, it } from '@effect/vitest'
import { contribute, definePlugin, Kernel, makeKernel } from '@maocode/kernel'
import { type NotificationEvent, notifyPublish, notifyResolve, PublishReceipt, type ResolveEvent } from '@maocode/runtime-contracts/notifications'
import { Effect } from 'effect'
import { type AskedQuestion, questionAskedKind, QuestionNotices, questionNotificationKinds } from '../src/notification.ts'

const question: AskedQuestion = {
  participant: 'alice',
  questionId: 'q-1',
  choices: ['SQLite (Recommended)', 'Postgres'],
  thread: 'thread-1',
  title: 'Question: Which database should the tests use?',
  body: 'Which database should the tests use?\n- SQLite (Recommended): No setup.\n- Postgres\nmao questions answer q-1 --selected …',
}

/** A receiver that records what it accepts and closes, with no inbox and no database behind it. */
const receiver = (accepted: Array<NotificationEvent>, resolved: Array<ResolveEvent> = []) =>
  definePlugin({
    id: 'notification-receiver-fixture',
    version: '1.0.0',
    operations: [notifyPublish, notifyResolve],
    setup: Effect.succeed([
      contribute(notifyPublish).impl({
        name: 'capture',
        run: input =>
          Effect.sync(() => {
            accepted.push(input)
            return PublishReceipt.make({ _tag: 'Accepted' })
          }),
      }),
      contribute(notifyResolve).impl({
        name: 'capture',
        run: input =>
          Effect.sync(() => {
            resolved.push(input)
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
      const receipt = yield* QuestionNotices.publish(question).pipe(Effect.provideService(Kernel, kernel))
      assert.deepStrictEqual(receipt, PublishReceipt.make({ _tag: 'Accepted' }))
      const [event] = accepted
      if (event === undefined) return yield* Effect.die('no event')
      assert.deepStrictEqual(event.audience, { _tag: 'Participant', participant: 'alice' })
      assert.strictEqual(event.kind, 'questions.asked')
      assert.strictEqual(event.producer, 'agent-loop')
      assert.strictEqual(event.severity, 'blocking')
      assert.deepStrictEqual(event.subject, { kind: 'question', id: question.questionId, thread: 'thread-1' })
      assert.deepStrictEqual(event.payload, { questionId: question.questionId, choices: ['SQLite (Recommended)', 'Postgres'] })
      assert.strictEqual(event.dedupeKey, QuestionNotices.dedupeKey(question.questionId, question.participant))
      assert.strictEqual(event.title, question.title)
      assert.strictEqual(event.body, question.body)
    }),
  )

  it.effect('a settled question closes the row it published, by the same key', () =>
    Effect.gen(function* () {
      const resolved: Array<ResolveEvent> = []
      const kernel = yield* makeKernel([receiver([], resolved)])
      yield* QuestionNotices.resolve(question).pipe(Effect.provideService(Kernel, kernel))
      const [closed] = resolved
      assert.strictEqual(closed?.kind, 'questions.asked')
      assert.strictEqual(closed?.producer, 'agent-loop')
      assert.strictEqual(closed?.dedupeKey, QuestionNotices.dedupeKey(question.questionId, question.participant))
      assert.strictEqual(closed?.resolution, 'resolved')
    }),
  )

  it.effect('with no center, publishing is a cheap no-op instead of a dependency', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([])
      assert.deepStrictEqual(yield* QuestionNotices.publish(question).pipe(Effect.provideService(Kernel, kernel)), PublishReceipt.make({ _tag: 'NoAdapter' }))
      assert.strictEqual(questionAskedKind.severity, 'blocking')
      assert.lengthOf(questionNotificationKinds, 1)
    }),
  )
})
