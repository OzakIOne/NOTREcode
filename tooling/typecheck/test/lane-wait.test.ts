import { assert, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Clock, Effect, Fiber, FileSystem, Layer, Path, Queue } from 'effect'
import { IdleTime } from '../../../packages/kernel/test/idle-time.ts'
import { MachineLock } from '../machine-lock.ts'

// f7typ2qe: host.sh samples held-up once a second. A new log line identifies a
// new holder, so counting lines alone cannot give either runs delayed or seconds.
// The lock polls real files: the clock jumps only once no file operation is in flight,
// so a poll never straddles a jump (a TestClock moved by hand raced those writes).
it.live('one waiting typecheck spans two holders and three marked ticks', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped()
    const waitsFile = path.join(directory, 'held-up')
    const announcements = yield* Queue.unbounded<string>()
    const common = { directory, pollEvery: '1 second' as const, isAlive: () => Effect.succeed(true) }
    const holder = <A, E, R>(pid: number, run: Effect.Effect<A, E, R>) =>
      MachineLock.hold({ ...common, pid, token: '/ws/' + pid, onWait: () => Effect.die('unexpected contention'), run })
    const start = yield* Clock.currentTimeMillis
    const waiting = MachineLock.hold({
      ...common,
      pid: 303,
      token: '/ws/303',
      waitsFile,
      onWait: who => Queue.offer(announcements, who).pipe(Effect.asVoid),
      run: Effect.gen(function* () {
        assert.isFalse(yield* fs.exists(waitsFile))

        return (yield* Clock.currentTimeMillis) - start
      }),
    })
    // The second holder enters between polls, before the waiter can claim the lock.
    const waiter = yield* holder(
      101,
      Effect.gen(function* () {
        const fiber = yield* waiting.pipe(Effect.forkScoped)
        assert.strictEqual(yield* Queue.take(announcements), 'pid 101 (/ws/101)')
        assert.strictEqual(yield* fs.readFileString(waitsFile), 'pid 101 (/ws/101)\n')

        return fiber
      }),
    )
    yield* holder(
      202,
      Effect.gen(function* () {
        // The poll at 1 s names the new holder.
        assert.strictEqual(yield* Queue.take(announcements), 'pid 202 (/ws/202)')
        assert.strictEqual((yield* Clock.currentTimeMillis) - start, 1000)
        assert.strictEqual(yield* fs.readFileString(waitsFile), 'pid 202 (/ws/202)\n')
        // Half-way between the polls at 2 s and 3 s: the one at 2 s saw the same holder and said nothing. A release
        // during a poll would meet its recovery guard and fail, so the holder leaves between polls.
        // oxlint-disable-next-line notrecode/no-wall-clock-in-tests -- IdleTime's clock: it jumps, no real time passes
        yield* Effect.sleep('1500 millis')
        assert.strictEqual(yield* Queue.size(announcements), 0)
        assert.strictEqual(yield* fs.readFileString(waitsFile), 'pid 202 (/ws/202)\n')
      }),
    )
    assert.strictEqual(yield* Fiber.join(waiter), 3000)
  }).pipe(Effect.scoped, Effect.provide(IdleTime.layer.pipe(Layer.provideMerge(NodeServices.layer)))),
)
