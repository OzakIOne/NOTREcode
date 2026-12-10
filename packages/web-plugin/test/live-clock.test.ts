import { assert, describe, it } from '@effect/vitest'
import { wallSeconds } from '@maocode/web-plugin/live-clock'
import { Effect, Fiber, Stream } from 'effect'
import { TestClock } from 'effect/testing'

describe('the page’s wall-second tick', () => {
  it.effect('starts now, then lands on each wall second, so two views mounted apart tick together', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_300)
      const fiber = yield* Stream.runCollect(Stream.take(wallSeconds, 3)).pipe(Effect.forkChild)
      yield* TestClock.adjust('2 seconds')
      assert.deepStrictEqual([...(yield* Fiber.join(fiber))], [1_300, 2_000, 3_000])
    }),
  )
})
