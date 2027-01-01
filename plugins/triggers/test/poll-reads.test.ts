import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation, type Participant } from '@notrecode/kernel/invocation'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Queue, Ref, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { triggersCreate, triggersHistory, triggersList, triggersUpdate } from '../src/index.ts'
import { as, boot, type Recorded, scratch, supervise } from './harness.ts'

/** A poll looks at something on an interval: it looks as its automation, and only at a read. */

/** `fixture.look`, a read by default: a later version of its plugin may make it a change. */
const looksPlugin = (seen: Queue.Queue<Participant>, kind: 'query' | 'mutation' = 'query') => {
  const look = defineOperation({
    id: 'fixture.look',
    kind,
    description: 'Hands out who called it. Runs only when the user asked.',
    input: Schema.Struct({}),
    output: Schema.Struct({ state: Schema.String }),
  })
  const decision = defineOperation({
    id: 'fixture.decision',
    kind: 'query',
    description: 'A read only a person makes.',
    personOnly: { step: 'Ask the person to read it.', undo: 'nothing to undo: it only reads' },
    input: Schema.Struct({}),
    output: Schema.Struct({ state: Schema.String }),
  })

  return definePlugin({
    id: 'fixture-looks',
    version: '1.0.0',
    operations: [look, decision],
    setup: Effect.succeed([
      contribute(look).impl({
        name: 'look',
        run: () =>
          Effect.gen(function* () {
            yield* Queue.offer(seen, (yield* CurrentInvocation).participant)

            return { state: 'OPEN' }
          }),
      }),
      contribute(decision).impl({ name: 'decision', run: () => Effect.succeed({ state: 'OPEN' }) }),
    ]),
  })
}

const action = { _tag: 'Invoke', operation: 'fixture.record', input: { note: 'changed' } } as const
const pollOf = (operation: string) => ({ type: 'poll', config: { operation, input: operation === 'fixture.record' ? { note: 'polled' } : {}, every: '1m' } })

const setup = Effect.gen(function* () {
  const { db } = yield* scratch
  const calls = yield* Ref.make<ReadonlyArray<Recorded>>([])
  const seen = yield* Queue.unbounded<Participant>()

  return { db, calls, seen }
})

describe('a poll on an operation', () => {
  it.effect('reads as its automation, on behalf of whoever created it', () =>
    Effect.gen(function* () {
      const { db, calls, seen } = yield* setup
      const kernel = yield* boot({ db, calls, plugins: [looksPlugin(seen)] })
      const trigger = yield* as(kernel.invoke(triggersCreate, { name: 'look', source: pollOf('fixture.look'), action }))
      yield* supervise(kernel)

      const caller = yield* Queue.take(seen)
      assert.deepInclude(caller, { id: `trigger:${trigger.id}`, kind: 'automation' })
      assert.deepInclude(caller.onBehalfOf, { id: 'alice', kind: 'human' })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('is saved only for a read', () =>
    Effect.gen(function* () {
      const { db, calls, seen } = yield* setup
      const kernel = yield* boot({ db, calls, plugins: [looksPlugin(seen)] })
      const refusedOn = (operation: string) => Effect.flip(as(kernel.invoke(triggersCreate, { name: 'refused', source: pollOf(operation), action })))

      const changing = yield* refusedOn('fixture.record')
      assert.strictEqual(changing._tag, 'InvalidTrigger')
      assert.include(changing.message, 'fixture.record is not a read')
      assert.include((yield* refusedOn('fixture.decision')).message, 'only a person')
      assert.deepStrictEqual(yield* kernel.invoke(triggersList, {}), [])

      const kept = yield* as(kernel.invoke(triggersCreate, { name: 'kept', source: pollOf('fixture.look'), action }))
      const edited = yield* Effect.flip(as(kernel.invoke(triggersUpdate, { id: kept.id, source: pollOf('fixture.record') })))
      assert.include(edited.message, 'fixture.record is not a read')
      assert.deepStrictEqual(
        (yield* kernel.invoke(triggersList, {})).map(trigger => trigger.source),
        [pollOf('fixture.look')],
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('is refused when it runs once its operation is no longer a read, and its history says so', () =>
    Effect.gen(function* () {
      const { db, calls, seen } = yield* setup
      const trigger = yield* Effect.scoped(
        Effect.gen(function* () {
          const before = yield* boot({ db, calls, plugins: [looksPlugin(seen)] })

          return yield* as(before.invoke(triggersCreate, { name: 'look', source: pollOf('fixture.look'), action }))
        }),
      )
      const kernel = yield* boot({ db, calls, plugins: [looksPlugin(seen, 'mutation')] })
      const fires = yield* supervise(kernel)

      const told = yield* Effect.raceFirst(fires.next, Effect.as(Queue.take(seen), undefined))
      assert.strictEqual(told?.outcome, 'failed', 'the operation was called')
      assert.include(told?.reason, 'fixture.look is not a read')
      yield* TestClock.adjust('5 minutes')
      assert.strictEqual(yield* Queue.size(seen), 0)
      assert.include((yield* kernel.invoke(triggersHistory, { id: trigger.id }))[0]?.reason, 'fixture.look is not a read')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
