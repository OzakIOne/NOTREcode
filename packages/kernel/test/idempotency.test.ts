import { assert, describe, it } from '@effect/vitest'
import { Clock, Deferred, Effect, Fiber, Option, Ref, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { contribute } from '../src/contribution.ts'
import {
  IdempotencyStore,
  type IdempotencyStoreShape,
  type IdempotencyRecord,
  idempotencyWindowMillis,
  makeIdempotency,
  makeMemoryIdempotencyStore,
} from '../src/idempotency.ts'
import { idempotencyKeyField } from '../src/idempotency-key.ts'
import { type ScopeChain, withInvocation } from '../src/invocation.ts'
import { makeKernel } from '../src/kernel.ts'
import { defineOperation } from '../src/operation.ts'
import { definePlugin } from '../src/plugin.ts'

/**
 * Owner 2026-12-11: clicking a confirm button several times made several annotations. A write that opts in runs once
 * per (caller, key): the repeat gets the first result, whether it arrives during or after the first call.
 */
const add = defineOperation({
  id: 'notes.add',
  kind: 'mutation',
  input: Schema.Struct({ text: Schema.String, idempotencyKey: idempotencyKeyField }),
  output: Schema.Number,
  error: Schema.String,
  idempotencyKey: input => input.idempotencyKey,
})

const notes = (store: Ref.Ref<ReadonlyArray<string>>, gate?: Deferred.Deferred<void>, failFirst?: Ref.Ref<boolean>) =>
  definePlugin({
    id: 'notes',
    version: '1.0.0',
    operations: [add],
    setup: Effect.succeed([
      contribute(add).impl({
        name: 'store',
        run: input =>
          Effect.gen(function* () {
            if (gate !== undefined) yield* Deferred.await(gate)
            if (failFirst !== undefined && (yield* Ref.getAndSet(failFirst, false))) return yield* Effect.fail('the store was busy')
            const next = yield* Ref.updateAndGet(store, all => [...all, input.text])

            return next.length
          }),
      }),
    ]),
  })

const caller = (id: string) => withInvocation({ participant: { id, kind: 'human' }, scope: {}, correlationId: `c-${id}` })

describe('an idempotency key on a write', () => {
  it.live('runs the write once and gives the repeat its first result', () =>
    Effect.gen(function* () {
      const store = yield* Ref.make<ReadonlyArray<string>>([])
      const kernel = yield* makeKernel([notes(store)])
      const first = yield* kernel.invoke(add, { text: 'a', idempotencyKey: 'k1' })
      const again = yield* kernel.invoke(add, { text: 'a', idempotencyKey: 'k1' })
      assert.strictEqual(again, first)
      assert.deepStrictEqual(yield* Ref.get(store), ['a'])
      yield* kernel.invoke(add, { text: 'b' })
      yield* kernel.invoke(add, { text: 'b' })
      assert.lengthOf(yield* Ref.get(store), 3, 'a write without a key runs every time')
    }),
  )

  it.live('a repeat that arrives while the first call runs waits for it instead of running again', () =>
    Effect.gen(function* () {
      const store = yield* Ref.make<ReadonlyArray<string>>([])
      const gate = yield* Deferred.make<void>()
      const kernel = yield* makeKernel([notes(store, gate)])
      const first = yield* Effect.forkChild(kernel.invoke(add, { text: 'a', idempotencyKey: 'k1' }))
      const second = yield* Effect.forkChild(kernel.invoke(add, { text: 'a', idempotencyKey: 'k1' }))
      yield* Deferred.succeed(gate, undefined)
      assert.deepStrictEqual([yield* Fiber.join(first), yield* Fiber.join(second)], [1, 1])
      assert.deepStrictEqual(yield* Ref.get(store), ['a'])
    }),
  )

  it.live('forgets a call that failed, so its retry runs; and a key is the caller’s own', () =>
    Effect.gen(function* () {
      const store = yield* Ref.make<ReadonlyArray<string>>([])
      const failFirst = yield* Ref.make(true)
      const kernel = yield* makeKernel([notes(store, undefined, failFirst)])
      assert.strictEqual(yield* Effect.flip(kernel.invoke(add, { text: 'a', idempotencyKey: 'k1' })), 'the store was busy')
      assert.strictEqual(yield* kernel.invoke(add, { text: 'a', idempotencyKey: 'k1' }), 1)
      yield* kernel.invoke(add, { text: 'b', idempotencyKey: 'k2' }).pipe(caller('ann'))
      yield* kernel.invoke(add, { text: 'b', idempotencyKey: 'k2' }).pipe(caller('bob'))
      assert.deepStrictEqual(yield* Ref.get(store), ['a', 'b', 'b'])
    }),
  )

  it.live('a key belongs to the scope the caller works in: one participant in two threads makes two writes, a retry in one makes none', () =>
    Effect.gen(function* () {
      const store = yield* Ref.make<ReadonlyArray<string>>([])
      const kernel = yield* makeKernel([notes(store)])
      const from = (scope: ScopeChain) =>
        kernel
          .invoke(add, { text: 'a', idempotencyKey: 'k1' })
          .pipe(withInvocation({ participant: { id: 'coordinator', kind: 'agent' }, scope, correlationId: 'c' }))
      assert.strictEqual(yield* from({ project: 'p', thread: 'one' }), 1)
      assert.strictEqual(yield* from({ project: 'p', thread: 'two' }), 2, 'another thread is another intent')
      assert.strictEqual(yield* from({ thread: 'one', project: 'p' }), 1, 'the retry from the first thread, whatever the order of its levels')
      assert.strictEqual(yield* from({}), 3, 'a caller outside every thread shares no key with one inside')
      assert.strictEqual(yield* from({}), 3)
    }),
  )

  it.live('a person’s key is theirs wherever they work, in the form every earlier build stored', () =>
    Effect.gen(function* () {
      const records = new Map<string, IdempotencyRecord>([[JSON.stringify(['', 'ann', 'notes.add', 'k0']), { at: yield* Clock.currentTimeMillis, result: 41 }]])
      const kept: IdempotencyStoreShape = {
        get: key => Effect.sync(() => Option.fromUndefinedOr(records.get(key))),
        put: (key, record) => Effect.sync(() => void records.set(key, record)),
      }
      const store = yield* Ref.make<ReadonlyArray<string>>([])
      const kernel = yield* makeKernel([notes(store)]).pipe(Effect.provideService(IdempotencyStore, kept))
      const from = (scope: ScopeChain, key: string) =>
        kernel.invoke(add, { text: 'a', idempotencyKey: key }).pipe(withInvocation({ participant: { id: 'ann', kind: 'human' }, scope, correlationId: 'c' }))
      assert.strictEqual(yield* from({ thread: 'one' }, 'k0'), 41, 'the answer an earlier build stored')
      assert.strictEqual(yield* from({}, 'k1'), 1)
      assert.strictEqual(yield* from({ project: 'p' }, 'k1'), 1, 'another tab')
      assert.strictEqual(yield* from({ project: 'p', thread: 'one' }, 'k1'), 1)
      assert.deepStrictEqual(yield* Ref.get(store), ['a'])
    }),
  )

  it.live('a provided store answers a repeat from a new kernel, and a store that fails never fails the call', () =>
    Effect.gen(function* () {
      const records = new Map<string, IdempotencyRecord>()
      const kept: IdempotencyStoreShape = {
        get: key => Effect.sync(() => Option.fromUndefinedOr(records.get(key))),
        put: (key, record) => Effect.sync(() => void records.set(key, record)),
      }
      const first = yield* Ref.make<ReadonlyArray<string>>([])
      const booted = yield* makeKernel([notes(first)]).pipe(Effect.provideService(IdempotencyStore, kept))
      assert.strictEqual(yield* booted.invoke(add, { text: 'a', idempotencyKey: 'k1' }), 1)
      // A restarted server: a new kernel with its own memory, over the same store.
      const second = yield* Ref.make<ReadonlyArray<string>>([])
      const restarted = yield* makeKernel([notes(second)]).pipe(Effect.provideService(IdempotencyStore, kept))
      assert.strictEqual(yield* restarted.invoke(add, { text: 'a', idempotencyKey: 'k1' }), 1, 'the answer the store kept')
      assert.deepStrictEqual(yield* Ref.get(first), ['a'])
      assert.deepStrictEqual(yield* Ref.get(second), [], 'the write did not run again')
      const broken: IdempotencyStoreShape = {
        get: () => Effect.die('the store is down'),
        put: () => Effect.die('the store is down'),
      }
      const subject = yield* Ref.make<ReadonlyArray<string>>([])
      const degraded = yield* makeKernel([notes(subject)]).pipe(Effect.provideService(IdempotencyStore, broken))
      assert.strictEqual(yield* degraded.invoke(add, { text: 'b', idempotencyKey: 'k2' }), 1, 'a store that fails never fails the call')
    }),
  )

  it.effect('a first call still running past the repeat window keeps its repeat waiting instead of running again', () =>
    Effect.gen(function* () {
      const runs = yield* Ref.make(0)
      const gate = yield* Deferred.make<void>()
      const idempotency = makeIdempotency(makeMemoryIdempotencyStore())
      const call = idempotency.once({
        key: 'k1',
        run: Effect.andThen(
          Deferred.await(gate),
          Ref.updateAndGet(runs, count => count + 1),
        ),
        output: Schema.Number,
      })
      const first = yield* Effect.forkChild(call, { startImmediately: true })
      yield* TestClock.adjust(idempotencyWindowMillis)
      const second = yield* Effect.forkChild(call, { startImmediately: true })
      yield* Deferred.succeed(gate, undefined)
      assert.deepStrictEqual([yield* Fiber.join(first), yield* Fiber.join(second)], [1, 1], 'the repeat answers the first result')
      assert.strictEqual(yield* Ref.get(runs), 1, 'the write ran once')
    }),
  )
})
