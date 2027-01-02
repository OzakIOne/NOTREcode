import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { agent, human } from '@notrecode/kernel-test/invocation'
import type { NotificationEvent } from '@notrecode/runtime-contracts/notifications'
import { personGateStandIn } from '@notrecode/runtime-contracts/person-only-testing'
import { Effect, Ref, Schema } from 'effect'
import { triggersCreate, triggersList } from '../src/index.ts'
import { boot, type Recorded, scratch } from './harness.ts'

const guarded = defineOperation({
  id: 'fixture.guarded',
  kind: 'mutation',
  description: 'Does nothing. Runs only when the user asked.',
  input: Schema.Struct({}),
  output: Schema.Struct({}),
})

/** Its guard breaks instead of answering. */
const brokenGuard = definePlugin({
  id: 'fixture-broken-guard',
  version: '1.0.0',
  operations: [guarded],
  setup: Effect.succeed([
    contribute(guarded).impl({ name: 'guarded', run: () => Effect.succeed({}) }),
    contribute(guarded).admit({ name: 'broken', guard: () => Effect.die(new Error('the guard broke')) }),
  ]),
})

const trigger = {
  name: 'nightly',
  source: { type: 'timer', config: { every: '1h' } },
  action: { _tag: 'Invoke', operation: 'fixture.guarded', input: {} },
} as const

describe('arming a call whose guard breaks', () => {
  it.live('asks an agent, saying it cannot be checked here, and arms nothing; a person arms it', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const kernel = yield* boot({ db, calls: yield* Ref.make<ReadonlyArray<Recorded>>([]), plugins: [brokenGuard] })
      const armed = Effect.map(kernel.invoke(triggersList, {}), listed => listed.map(each => each.name))

      const refused = yield* Effect.flip(kernel.invoke(triggersCreate, trigger).pipe(withInvocation(agent('agent:builder'))))
      assert.strictEqual(refused._tag, 'ApprovalRequired')
      assert.include(refused._tag === 'ApprovalRequired' ? refused.reason : '', 'fixture.guarded cannot be checked here')
      assert.deepStrictEqual(yield* armed, [])

      yield* kernel.invoke(triggersCreate, trigger).pipe(withInvocation(human('alice')))
      assert.deepStrictEqual(yield* armed, ['nightly'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('the owner’s agent in full access arms it, and the owner is told once it is saved, never when the call is only judged', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const kept = yield* Ref.make<ReadonlyArray<NotificationEvent>>([])
      const kernel = yield* boot({
        db,
        calls: yield* Ref.make<ReadonlyArray<Recorded>>([]),
        plugins: [brokenGuard, personGateStandIn(true, event => Ref.update(kept, notices => [...notices, event]))],
      })
      const ownersAgent = withInvocation(agent('agent:builder', { onBehalfOf: human('alice').participant }))

      const judged = yield* kernel.judge(triggersCreate.id, trigger).pipe(ownersAgent)
      assert.strictEqual(judged.verdict._tag, 'Allow')
      assert.deepStrictEqual(yield* Ref.get(kept), [], 'a judged call arms nothing, so nobody is told')

      yield* kernel.invoke(triggersCreate, trigger).pipe(ownersAgent)
      assert.deepStrictEqual(
        Array.from(yield* kernel.invoke(triggersList, {}), each => each.name),
        ['nightly'],
      )
      assert.deepStrictEqual(
        (yield* Ref.get(kept)).map(notice => notice.body),
        ['It did what you would: arm the trigger that runs fixture.guarded yourself. To undo it: disarm the trigger: it stops running the call.'],
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
