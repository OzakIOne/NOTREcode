import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Fiber, Queue } from 'effect'
import { TestClock } from 'effect/testing'
import { makeKnownAnswer } from '../src/known-answer.ts'
import { PullRequestRefused } from '../src/pull-request-contracts.ts'

/** A read the test answers by hand: `started` gives each read as it starts, and is empty while none did. */
const readByHand = Effect.gen(function* () {
  const started = yield* Queue.unbounded<Deferred.Deferred<string, PullRequestRefused>>()
  const known = makeKnownAnswer(() =>
    Effect.gen(function* () {
      const answer = yield* Deferred.make<string, PullRequestRefused>()
      yield* Queue.offer(started, answer)

      return yield* Deferred.await(answer)
    }),
  )

  return { started, known }
})

describe('a repository read that starts git or jj', () => {
  it.effect('says not known yet after a second, and the answer that comes later is there for the next caller', () =>
    Effect.gen(function* () {
      const { started, known } = yield* readByHand
      const first = yield* Effect.forkChild(Effect.flip(known('/repo')))
      const read = yield* Queue.take(started)
      yield* TestClock.adjust('1 second')
      assert.match((yield* Fiber.join(first)).message, /still being read/u)

      // The caller after it joins the read that still runs, and gets its answer.
      const second = yield* Effect.forkChild(known('/repo'), { startImmediately: true })
      yield* Deferred.succeed(read, 'fetched at nine')
      assert.strictEqual(yield* Fiber.join(second), 'fetched at nine')
      assert.strictEqual(yield* Queue.size(started), 0)
    }),
  )

  it.effect('gives the fresh answer when it comes in time, else the last known one', () =>
    Effect.gen(function* () {
      const { started, known } = yield* readByHand
      for (const told of ['nine', 'ten']) {
        const asked = yield* Effect.forkChild(known('/repo'))
        yield* Deferred.succeed(yield* Queue.take(started), told)
        assert.strictEqual(yield* Fiber.join(asked), told)
      }
      const late = yield* Effect.forkChild(known('/repo'))
      yield* Queue.take(started)
      yield* TestClock.adjust('1 second')
      assert.strictEqual(yield* Fiber.join(late), 'ten')
    }),
  )

  it.effect('tells a refusal and does not keep it', () =>
    Effect.gen(function* () {
      const refusal = new PullRequestRefused({ message: 'no repository here', hint: 'Run `git init`.' })
      let refuses = true
      const known = makeKnownAnswer(() => Effect.suspend(() => (refuses ? Effect.fail(refusal) : Effect.succeed('there now'))))
      assert.strictEqual(yield* Effect.flip(known('/repo')), refusal)
      refuses = false
      assert.strictEqual(yield* known('/repo'), 'there now')
    }),
  )
})
