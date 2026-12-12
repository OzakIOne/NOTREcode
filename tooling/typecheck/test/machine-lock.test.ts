import { assert, describe, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Deferred, Duration, Effect, Fiber, FileSystem, Path, Queue } from 'effect'
import { MachineLock } from '../machine-lock.ts'

const oneSecond: Duration.Input = '1 second'

describe('machine-wide typecheck lock', () => {
  it.live('a second run waits for the first, naming its holder, and starts once the first releases', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fs.makeTempDirectoryScoped()
      const firstStarted = yield* Deferred.make<void>()
      const firstMayFinish = yield* Deferred.make<void>()
      const waits = yield* Queue.unbounded<string>()
      const order: Array<string> = []
      const common = { directory, isAlive: () => Effect.succeed(true), pollEvery: Duration.millis(5) }
      const first = yield* MachineLock.hold({
        ...common,
        pid: 101,
        token: '/ws/one since 06:00',
        onWait: () => Effect.die('the first run never waits'),
        run: Effect.gen(function* () {
          order.push('first start')
          yield* Deferred.succeed(firstStarted, undefined)
          yield* Deferred.await(firstMayFinish)
          order.push('first end')
        }),
      }).pipe(Effect.forkChild)
      yield* Deferred.await(firstStarted)
      const second = yield* MachineLock.hold({
        ...common,
        pid: 202,
        token: '/ws/two since 06:01',
        onWait: holder => Queue.offer(waits, holder).pipe(Effect.asVoid),
        run: Effect.sync(() => order.push('second start')),
      }).pipe(Effect.forkChild)
      assert.strictEqual(yield* Queue.take(waits), 'pid 101 (/ws/one since 06:00)')
      assert.deepStrictEqual(order, ['first start'])
      yield* Deferred.succeed(firstMayFinish, undefined)
      yield* Fiber.join(first)
      yield* Fiber.join(second)
      assert.strictEqual(yield* Queue.size(waits), 0, 'the holder is announced once, not on every poll')
      assert.deepStrictEqual(order, ['first start', 'first end', 'second start'])
      assert.isFalse(yield* fs.exists(path.join(directory, 'typecheck.lock')), 'the last run leaves no lock behind')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('reclaims a lock whose holder is dead without waiting', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fs.makeTempDirectoryScoped()
      yield* fs.makeDirectory(path.join(directory, 'typecheck.lock'))
      yield* fs.writeFileString(path.join(directory, 'typecheck.lock', 'pid'), '999999\n/ws/crashed since 05:00')
      const result = yield* MachineLock.hold({
        directory,
        pid: 303,
        token: '/ws/three',
        isAlive: pid => Effect.succeed(pid !== 999999),
        pollEvery: oneSecond,
        onWait: () => Effect.die('a dead holder is not waited on'),
        run: Effect.succeed('ran'),
      })
      assert.strictEqual(result, 'ran')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('releases the lock when the run fails', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fs.makeTempDirectoryScoped()
      const options = { directory, pid: 404, token: '/ws/four', isAlive: () => Effect.succeed(true), pollEvery: oneSecond, onWait: () => Effect.void }
      const failed = yield* Effect.flip(MachineLock.hold({ ...options, run: Effect.fail('type errors') }))
      assert.strictEqual(failed, 'type errors')
      assert.isFalse(yield* fs.exists(path.join(directory, 'typecheck.lock')))
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it('lives in the per-user cache directory and turns off with NOTRECODE_TYPECHECK_LOCK', () => {
    assert.strictEqual(MachineLock.directoryOf({ HOME: '/home/a' }), '/home/a/.cache/maocode')
    assert.strictEqual(MachineLock.directoryOf({ HOME: '/home/a', XDG_CACHE_HOME: '/c' }), '/c/maocode')
    assert.strictEqual(MachineLock.directoryOf({ HOME: '/home/a', NOTRECODE_TYPECHECK_LOCK_DIR: '/l' }), '/l')
    assert.strictEqual(MachineLock.directoryOf({}), undefined)
    for (const value of ['off', '0', 'false', 'OFF']) assert.isTrue(MachineLock.disabled({ NOTRECODE_TYPECHECK_LOCK: value }), value)
    for (const value of [undefined, '', 'on', '1']) assert.isFalse(MachineLock.disabled({ NOTRECODE_TYPECHECK_LOCK: value }), String(value))
  })
})
