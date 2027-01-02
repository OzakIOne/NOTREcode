import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeInboxPlugin } from '@notrecode/inbox'
import { inboxList } from '@notrecode/inbox/contracts'
import { Effect, Ref } from 'effect'
import { triggersCreate, triggersRunNow } from '../src/index.ts'
import { triggerNotificationKinds } from '../src/notification.ts'
import { as, boot, type Recorded, scratch } from './harness.ts'

/**
 * A trigger that failed is actionable: something the person armed did not do its work, and only `triggers.history` said
 * so. It reaches the Inbox once for the firing that failed, with the way back in its words, and the retry of that firing
 * updates that row instead of stacking another.
 */
describe('a failed trigger reaches the Inbox', () => {
  it.live('one notice per failing firing, with what to do next, and a retry adds none', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const calls = yield* Ref.make<ReadonlyArray<Recorded>>([])
      const kernel = yield* boot({
        db,
        calls,
        plugins: [makeInboxPlugin({ notificationKinds: triggerNotificationKinds })],
      })
      const trigger = yield* as(
        kernel.invoke(triggersCreate, {
          name: 'poll the build',
          source: { type: 'timer', config: { every: '1h' } },
          // An operation this installation does not have: the action fails, and the fire records why.
          action: { _tag: 'Invoke', operation: 'fixture.missing', input: {} },
        }),
      )

      const first = yield* kernel.invoke(triggersRunNow, { id: trigger.id, key: 'delivery-1', summary: 'a redelivered webhook' })
      assert.strictEqual(first.outcome, 'failed')
      // The same delivery again: the pipeline resumes that firing, so it is one failure, not a second one.
      const retry = yield* kernel.invoke(triggersRunNow, { id: trigger.id, key: 'delivery-1', summary: 'a redelivered webhook' })
      assert.strictEqual(retry.outcome, 'failed')

      const notices = (yield* as(kernel.invoke(inboxList, {}))).items.filter(item => item.notification?.kind === 'triggers.failed')
      assert.lengthOf(notices, 1)
      const [notice] = notices
      assert.isDefined(notice)
      if (notice === undefined) return
      assert.strictEqual(notice.title, 'poll the build failed')
      assert.include(notice.body, `notre triggers run-now ${trigger.id}`)
      assert.include(notice.body, `notre triggers disable ${trigger.id}`)
      assert.include(notice.body, `notre triggers history ${trigger.id}`)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
