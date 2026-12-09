import { makeKernelWithBus } from '@maocode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@maocode/kernel'
import { Effect } from 'effect'
import { threadsSee, threadsSeen, threadsSeenMany } from '../src/seen-contracts.ts'
import { threadsPlugin } from '../src/index.ts'
import { alice, bob, createThread, database } from './harness.ts'

/** A reader's place in a thread (`threads.seen`, `threads.see`): the caller's own, and only ever forward. */
describe("a reader's place in a thread", () => {
  it.effect('starts at 0, moves forward only, and is kept per reader', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      const asAlice = withInvocation(alice)
      assert.deepStrictEqual(yield* kernel.invoke(threadsSeen, { thread: thread.id }).pipe(asAlice), { thread: thread.id, seq: 0, at: null })
      assert.strictEqual((yield* kernel.invoke(threadsSee, { thread: thread.id, seq: 5 }).pipe(asAlice)).seq, 5)
      assert.strictEqual((yield* kernel.invoke(threadsSee, { thread: thread.id, seq: 3 }).pipe(asAlice)).seq, 5, 'an older seq does not move it back')
      assert.strictEqual((yield* kernel.invoke(threadsSeen, { thread: thread.id }).pipe(withInvocation(bob))).seq, 0, "bob's place is his own")
    }).pipe(Effect.provide(database)),
  )

  it.effect("reads many threads' places in one call, in the order asked, the caller's own", () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const first = yield* createThread(kernel)
      const second = yield* createThread(kernel)
      const asAlice = withInvocation(alice)
      yield* kernel.invoke(threadsSee, { thread: second.id, seq: 4 }).pipe(asAlice)
      const seen = (yield* kernel.invoke(threadsSeenMany, { threads: [first.id, second.id, 'gone'] }).pipe(asAlice)).seen
      assert.deepStrictEqual(
        seen.map(each => [each.thread, each.seq, each.at === null]),
        [
          [first.id, 0, true],
          [second.id, 4, false],
          ['gone', 0, true],
        ],
      )
      assert.strictEqual(seen[1]?.at, (yield* kernel.invoke(threadsSeen, { thread: second.id }).pipe(asAlice)).at, 'the same place threads.seen reads')
      const bobs = (yield* kernel.invoke(threadsSeenMany, { threads: [second.id] }).pipe(withInvocation(bob))).seen
      assert.strictEqual(bobs[0]?.seq, 0, "bob's places are his own")
    }).pipe(Effect.provide(database)),
  )
})
