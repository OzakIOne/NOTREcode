import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { type IdempotencyStoreShape, IdempotencyStore, makeIdempotency } from '@notrecode/kernel/idempotency'
import { idempotencyKeyField } from '@notrecode/kernel/idempotency-key'
import { makeKernel } from '@notrecode/kernel/kernel'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Deferred, Effect, Fiber, FileSystem, Layer, Option, Path, Ref, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { SqlitePlatform } from '../src/platform-sqlite.ts'
import { sqlIdempotencyStore } from '../src/idempotency-store.ts'

/**
 * The idempotency answers a write carried a key for outlive the process: a repeat a store re-open later (a restart)
 * answers the first call's result instead of running the write again.
 */

const bump = defineOperation({
  id: 'counter.bump',
  kind: 'mutation',
  input: Schema.Struct({ text: Schema.String, idempotencyKey: idempotencyKeyField }),
  output: Schema.Number,
  idempotencyKey: input => input.idempotencyKey,
})

const counterPlugin = (counter: Ref.Ref<number>) =>
  definePlugin({
    id: 'counter',
    version: '1.0.0',
    operations: [bump],
    setup: Effect.succeed([contribute(bump).impl({ name: 'count', run: () => Ref.updateAndGet(counter, count => count + 1) })]),
  })

/** The store's layer over one database file: building it opens the file, closing the effect closes it again. */
const databaseAt = (filename: string) => sqlIdempotencyStore.pipe(Layer.provide(SqlitePlatform.node({ filename })), Layer.orDie)

/** One boot over `filename`: the kernel stays alive as long as `use` runs, and its store closes with it. */
const withStore = <A, E>(options: { readonly filename: string; readonly use: (store: IdempotencyStoreShape) => Effect.Effect<A, E> }) =>
  Effect.scoped(Effect.flatMap(IdempotencyStore, options.use).pipe(Effect.provide(databaseAt(options.filename))))

const withKernel = <A, E>(options: {
  readonly filename: string
  readonly counter: Ref.Ref<number>
  readonly use: (kernel: KernelShape) => Effect.Effect<A, E>
}) => Effect.scoped(Effect.flatMap(makeKernel([counterPlugin(options.counter)]), options.use).pipe(Effect.provide(databaseAt(options.filename))))

const scratchFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped()

  return path.join(directory, 'test.db')
})

describe('the sqlite idempotency store', () => {
  it.live('keeps an answer across a re-open and reads nothing for a key it never stored', () =>
    Effect.gen(function* () {
      const filename = yield* scratchFile
      yield* withStore({ filename, use: store => store.put('k1', { at: 1_000, result: { runId: 'r1' } }) })
      const kept = yield* withStore({ filename, use: store => store.get('k1') })
      assert.deepStrictEqual(kept, Option.some({ at: 1_000, result: { runId: 'r1' } }))
      assert.isTrue(Option.isNone(yield* withStore({ filename, use: store => store.get('never-stored') })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a key answered before the store re-opened answers the first result instead of running the write again', () =>
    Effect.gen(function* () {
      const filename = yield* scratchFile
      const counter = yield* Ref.make(0)
      const first = yield* withKernel({ filename, counter, use: kernel => kernel.invoke(bump, { text: 'a', idempotencyKey: 'k1' }) })
      const again = yield* withKernel({ filename, counter, use: kernel => kernel.invoke(bump, { text: 'a', idempotencyKey: 'k1' }) })
      assert.deepStrictEqual([first, again], [1, 1], 'the second boot answers the first result')
      assert.strictEqual(yield* Ref.get(counter), 1, 'the write ran once across both boots')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('two calls with one key that start while the store is slow to answer run the write once', () =>
    Effect.gen(function* () {
      const filename = yield* scratchFile
      const runs = yield* Ref.make(0)
      const answers = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const store = yield* IdempotencyStore
        const holding = yield* Deferred.make<void>()
        const release = yield* Deferred.make<void>()
        const holder = yield* Effect.forkChild(sql.withTransaction(Effect.andThen(Deferred.succeed(holding, undefined), Deferred.await(release))), {
          startImmediately: true,
        })
        yield* Deferred.await(holding)
        const idempotency = makeIdempotency(store)
        const call = idempotency.once({ key: 'k1', run: Ref.updateAndGet(runs, count => count + 1), output: Schema.Number })
        const first = yield* Effect.forkChild(call, { startImmediately: true })
        const second = yield* Effect.forkChild(call, { startImmediately: true })
        yield* Deferred.succeed(release, undefined)
        yield* Fiber.join(holder)

        return [yield* Fiber.join(first), yield* Fiber.join(second)]
      }).pipe(Effect.scoped, Effect.provide(sqlIdempotencyStore.pipe(Layer.provideMerge(SqlitePlatform.node({ filename })), Layer.orDie)))
      assert.deepStrictEqual(answers, [1, 1], 'the second call answers the first result')
      assert.strictEqual(yield* Ref.get(runs), 1, 'the write ran once')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
