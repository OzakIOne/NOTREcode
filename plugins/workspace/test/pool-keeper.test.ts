import { assert, describe, it } from '@effect/vitest'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { migrate } from '@notrecode/storage'
import { Effect, Fiber, Layer, Path, Queue, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { SqlClient } from 'effect/sql'
import { landingHere, makePoolKeeper } from '../src/pool-keeper.ts'
import { makePoolStore } from '../src/pool-store.ts'
import type { Refilled } from '../src/pool.ts'
import { migrationLedger, migrations } from '../src/store.ts'

const services = Layer.mergeAll(Path.layer, temporaryDatabase('pool-keeper.db'))
const project = '/p/shop'

/** A keeper of one project whose refills answer what the test says and report each call. */
const setUp = (answer: () => Effect.Effect<Refilled, { readonly message: string }>) =>
  Effect.gen(function* () {
    yield* migrate({ plugin: migrationLedger, migrations })
    const store = makePoolStore(yield* SqlClient.SqlClient)
    const keeper = yield* makePoolKeeper({ path: yield* Path.Path, store, sizes: { [`${project}/`]: 2 } })
    const calls = yield* Queue.unbounded<string>()
    const refill = (asked: string) => answer().pipe(Effect.ensuring(Queue.offer(calls, asked)))

    return { keeper, calls, refill }
  })

const nothing: Refilled = { made: 0, removed: 0, held: null }

/** Why a refill that met little free space stopped, as the board draws it: two words for the page, a sentence for its tip. */
const lowDisk = {
  reason: 'disk',
  text: 'Less than 8 GB free: free some space, or a new thread makes its own workspace the usual way.',
} as const

describe('the keeper of spare workspaces', () => {
  it.effect('refills at the start, after a use and every ten minutes, and tells why it is held back', () =>
    Effect.gen(function* () {
      let answer: Refilled = { ...nothing, held: 'space' }
      const { keeper, calls, refill } = yield* setUp(() => Effect.sync(() => answer))
      const running = yield* Effect.forkChild(keeper.keep({ refill, stopped: Effect.succeed(false) }))
      assert.strictEqual(yield* Queue.take(calls), project)
      yield* keeper.used(project)
      yield* Queue.take(calls)
      assert.deepStrictEqual(yield* keeper.spare(project), { size: 2, ready: 0, held: lowDisk })
      answer = nothing
      yield* TestClock.adjust('10 minutes')
      yield* Queue.take(calls)
      yield* TestClock.adjust('1 minute')
      assert.deepStrictEqual(yield* keeper.spare(project), { size: 2, ready: 0, held: null })
      assert.isNull(yield* keeper.spare('/p/other'))
      yield* Fiber.interrupt(running)
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  /**
   * A landing check ends by itself, so the page stays quiet while it runs: only one the keeper has seen outlast a pass of
   * its own is worth two words (owner, 27 Dec: the page shows nothing while all is well).
   */
  it.effect('a landing check says nothing for ten minutes, then says so, counting from when it started to hold', () =>
    Effect.gen(function* () {
      let answer: Refilled = { ...nothing, held: 'landing' }
      const { keeper, calls, refill } = yield* setUp(() => Effect.sync(() => answer))
      const running = yield* Effect.forkChild(keeper.keep({ refill, stopped: Effect.succeed(false) }))
      yield* Queue.take(calls)
      assert.deepStrictEqual(yield* keeper.spare(project), { size: 2, ready: 0, held: null })
      yield* TestClock.adjust('9 minutes')
      assert.deepStrictEqual(yield* keeper.spare(project), { size: 2, ready: 0, held: null })
      // The keeper's next pass is refused again, and the reason keeps the moment it first held.
      yield* TestClock.adjust('2 minutes')
      yield* Queue.take(calls)
      assert.deepStrictEqual(yield* keeper.spare(project), {
        size: 2,
        ready: 0,
        held: { reason: 'landing', text: 'A landing check is running: the next spare workspace is made when it ends.' },
      })
      // The check ends and the space comes back: the words go with it.
      answer = nothing
      yield* keeper.used(project)
      yield* Queue.take(calls)
      assert.deepStrictEqual(yield* keeper.spare(project), { size: 2, ready: 0, held: null })
      yield* Fiber.interrupt(running)
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.effect('a refill that failed is not tried again by the clock, only by the next use', () =>
    Effect.gen(function* () {
      const { keeper, calls, refill } = yield* setUp(() => Effect.fail({ message: 'pnpm install failed' }))
      const running = yield* Effect.forkChild(keeper.keep({ refill, stopped: Effect.succeed(false) }))
      yield* Queue.take(calls)
      yield* TestClock.adjust('1 hour')
      assert.strictEqual(yield* Queue.size(calls), 0)
      assert.strictEqual((yield* keeper.spare(project))?.held?.text, 'pnpm install failed')
      yield* keeper.used(project)
      yield* Queue.take(calls)
      yield* Fiber.interrupt(running)
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.effect('makes nothing once a next server took over', () =>
    Effect.gen(function* () {
      const { keeper, calls, refill } = yield* setUp(() => Effect.succeed(nothing))
      const running = yield* Effect.forkChild(keeper.keep({ refill, stopped: Effect.succeed(true) }))
      yield* TestClock.adjust('1 hour')
      assert.strictEqual(yield* Queue.size(calls), 0)
      yield* Fiber.interrupt(running)
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})

class LandingQueueUnavailable extends Schema.TaggedError<LandingQueueUnavailable>()('LandingQueueUnavailable', { message: Schema.String }) {}
class LedgerBroken extends Schema.TaggedError<LedgerBroken>()('LedgerBroken', { message: Schema.String }) {}

const landers = defineOperation({
  id: 'landing.landers',
  kind: 'query',
  description: 'The landers of a fleet.',
  input: Schema.Struct({}),
  output: Schema.Array(Schema.Struct({ ssh: Schema.String, state: Schema.String })),
  error: Schema.Union([LandingQueueUnavailable, LedgerBroken]),
})

type Landers = Effect.Effect<ReadonlyArray<{ readonly ssh: string; readonly state: string }>, LandingQueueUnavailable | LedgerBroken>

const landing = (run: Landers) =>
  Effect.gen(function* () {
    const fleet = definePlugin({
      id: 'fleet-stand-in',
      version: '1.0.0',
      operations: [landers],
      setup: Effect.succeed([contribute(landers).impl({ name: 'base', run: () => run })]),
    })
    const kernel = yield* makeKernel([fleet])

    return yield* landingHere.pipe(Effect.provideService(Kernel, kernel))
  }).pipe(Effect.scoped)

describe('whether a landing check runs here', () => {
  it.effect('only a running lander of this machine counts, and an answer that cannot be read is no answer', () =>
    Effect.gen(function* () {
      assert.isTrue(yield* landing(Effect.succeed([{ ssh: 'local', state: 'running' }])))
      assert.isFalse(
        yield* landing(
          Effect.succeed([
            { ssh: 'local', state: 'idle' },
            { ssh: 'far', state: 'running' },
          ]),
        ),
      )
      assert.isFalse(yield* landing(Effect.fail(new LandingQueueUnavailable({ message: 'no landq.conf' }))))
      assert.include((yield* Effect.flip(landing(Effect.fail(new LedgerBroken({ message: 'x' }))))).message, 'could not be read')
      const none = yield* makeKernel([])
      assert.isFalse(yield* landingHere.pipe(Effect.provideService(Kernel, none)))
    }).pipe(Effect.scoped),
  )
})
