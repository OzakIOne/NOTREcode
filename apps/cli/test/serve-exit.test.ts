import { assert, describe, it } from '@effect/vitest'
import { Host, type HostShape } from '@notrecode/host'
import { Deferred, Duration, Effect, Fiber, Ref } from 'effect'
import { TestClock } from 'effect/testing'
import { ProcessOwnership, ServeExit } from '../src/serve-exit.ts'

type Sent = Parameters<HostShape['signal']>[0]

/**
 * 2026-12-14: a handed-off `notre serve` reached its drain cap, wrote "stopped", then lived on for 22 hours renewing the
 * lease of a run whose drive never ended when interrupted; SIGTERM went through the same teardown and only SIGKILL ended
 * it. Past the grace the server names the runs it still holds and forces its exit; a teardown that ends leaves no timer.
 */
describe('a stopping `notre serve` exits within its grace', () => {
  const grace = Duration.seconds(30)

  const recorder = Effect.gen(function* () {
    const host = yield* Host
    const signals = yield* Ref.make<ReadonlyArray<Sent>>([])
    const lines = yield* Ref.make<ReadonlyArray<string>>([])
    const signaled = yield* Deferred.make<void>()
    const fake: HostShape = {
      ...host,
      activeResources: Effect.succeed(['TCPSocketWrap', 'Timeout', 'Timeout', 'ZlibStream']),
      signal: input => Ref.update(signals, all => [...all, input]).pipe(Effect.andThen(Deferred.succeed(signaled, undefined))),
    }
    // A drive whose interruption does not complete: the scope's teardown waits on it until the test lets it go.
    const stuck = yield* Deferred.make<void>()

    return {
      host: fake,
      signals,
      lines,
      signaled,
      report: (line: string) => Ref.update(lines, all => [...all, line]),
      stuckDrive: Effect.addFinalizer(() => Deferred.await(stuck)),
      release: Deferred.succeed(stuck, undefined),
    }
  })

  it.effect('forces the exit and names the held runs when the teardown after the drain never ends', () =>
    Effect.gen(function* () {
      const seen = yield* recorder
      const serving = ServeExit.bounded({
        grace,
        report: seen.report,
        serving: exit =>
          Effect.scoped(
            Effect.gen(function* () {
              yield* seen.stuckDrive
              yield* exit.arm(Effect.succeed(['wake-session-a', 'run-b']))
            }),
          ),
      })
      yield* serving.pipe(Effect.provideService(Host, seen.host), Effect.forkChild({ startImmediately: true }))

      yield* TestClock.adjust(Duration.subtract(grace, Duration.millis(1)))
      assert.deepStrictEqual(yield* Ref.get(seen.signals), [])
      yield* TestClock.adjust(Duration.millis(1))

      assert.deepStrictEqual(yield* Ref.get(seen.signals), [{ pid: seen.host.pid, signal: 'SIGKILL' }])
      const lines = yield* Ref.get(seen.lines)
      assert.strictEqual(lines.length, 1)
      assert.include(lines[0], 'wake-session-a')
      assert.include(lines[0], 'run-b')
      assert.include(lines[0], 'still open: timers 2, sockets 1, ZlibStream 1;')
      yield* seen.release
    }),
  )

  it.effect('forces the exit when a stop signal interrupts a server whose teardown never ends', () =>
    Effect.gen(function* () {
      const seen = yield* recorder
      const armed = yield* Deferred.make<void>()
      const server = yield* ServeExit.bounded({
        grace,
        report: seen.report,
        serving: exit =>
          Effect.scoped(
            Effect.gen(function* () {
              yield* seen.stuckDrive
              yield* exit.arm(Effect.succeed(['run-c']))
              yield* Deferred.succeed(armed, undefined)
              yield* Effect.never
            }),
          ),
      }).pipe(Effect.provideService(Host, seen.host), Effect.forkChild({ startImmediately: true }))
      yield* Deferred.await(armed)
      // What `start.ts` does on SIGTERM: interrupt the command, whose teardown then hangs.
      yield* Effect.forkDetach(Fiber.interrupt(server))

      yield* TestClock.adjust(grace)

      assert.deepStrictEqual(yield* Ref.get(seen.signals), [{ pid: seen.host.pid, signal: 'SIGKILL' }])
      assert.include((yield* Ref.get(seen.lines))[0], 'run-c')
      yield* seen.release
    }),
  )

  it.effect('leaves nothing armed once the teardown ends: no line and no signal, however long the clock runs', () =>
    Effect.gen(function* () {
      const seen = yield* recorder
      yield* ServeExit.bounded({
        grace,
        report: seen.report,
        serving: exit =>
          Effect.scoped(
            Effect.gen(function* () {
              yield* Effect.addFinalizer(() => Effect.void)
              yield* exit.arm(Effect.succeed(['run-d']))
            }),
          ),
      }).pipe(Effect.provideService(Host, seen.host))

      yield* TestClock.adjust(Duration.times(grace, 4))

      assert.deepStrictEqual(yield* Ref.get(seen.signals), [])
      assert.deepStrictEqual(yield* Ref.get(seen.lines), [])
    }),
  )

  /** A teardown that ends cleanly in a process the server owns still forces that process out if a fiber keeps it alive. */
  it.live('an owned process whose teardown ended is still forced out once the grace elapses', () =>
    Effect.gen(function* () {
      const seen = yield* recorder
      yield* ServeExit.bounded({
        grace: Duration.millis(20),
        report: seen.report,
        serving: exit =>
          Effect.scoped(
            Effect.gen(function* () {
              yield* exit.arm(Effect.succeed(['run-e']))
            }),
          ),
      }).pipe(Effect.provideService(Host, seen.host))

      yield* Deferred.await(seen.signaled)
      assert.deepStrictEqual(yield* Ref.get(seen.signals), [{ pid: seen.host.pid, signal: 'SIGKILL' }])
    }),
  )

  /** 2026-12-23: 53 of 64 forced exits said "it holds no run" on a journal that had already closed. */
  it.live('says the runs could not be read when the journal does not answer, never that there are none', () =>
    Effect.gen(function* () {
      const seen = yield* recorder
      yield* ServeExit.bounded({
        grace: Duration.millis(20),
        report: seen.report,
        serving: exit => Effect.scoped(exit.arm(Effect.fail(new Error('database is not open')))),
      }).pipe(Effect.provideService(Host, seen.host))

      yield* Deferred.await(seen.signaled)
      const lines = yield* Ref.get(seen.lines)
      assert.include(lines[0], 'could not be read')
      assert.notInclude(lines[0], 'holds no run')
    }),
  )

  /** An in-process host (the unit-test runner, a worker thread) outlives the command: a clean teardown must never signal it. */
  it.live('a hosted process is never signalled after its teardown ends', () =>
    Effect.gen(function* () {
      const seen = yield* recorder
      yield* ServeExit.bounded({
        grace: Duration.millis(20),
        report: seen.report,
        serving: exit =>
          Effect.scoped(
            Effect.gen(function* () {
              yield* exit.arm(Effect.succeed(['run-f']))
            }),
          ),
      }).pipe(Effect.provideService(Host, seen.host), Effect.provideService(ProcessOwnership, { owned: false }))
      // The unref'd timer runs outside TestClock. Arm a later owned timer to witness the hosted grace passing.
      const owned = yield* recorder
      yield* ServeExit.bounded({
        grace: Duration.millis(30),
        report: owned.report,
        serving: exit => Effect.scoped(exit.arm(Effect.succeed(['run-g']))),
      }).pipe(Effect.provideService(Host, owned.host), Effect.provideService(ProcessOwnership, { owned: true }))
      yield* Deferred.await(owned.signaled)

      assert.deepStrictEqual(yield* Ref.get(seen.signals), [])
      assert.deepStrictEqual(yield* Ref.get(seen.lines), [])
    }),
  )
})
