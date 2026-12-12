import { assert, describe, it } from '@effect/vitest'
import { contribute, definePlugin, Kernel } from '@maocode/kernel'
import { runsGet, runsRecover, runsStart } from '@maocode/runs'
import type { RecoveryReport } from '@maocode/runs/contracts'
import { Clock, Deferred, Duration, Effect, Fiber, Layer, Option, Queue, Ref } from 'effect'
import { local, type ProfileOptions, Runtime } from '../src/index.ts'
import { environment, platform, scratch, shoutPlugin } from './harness.ts'

/**
 * A clock the test moves by hand: `advance` passes a lease's reported deadline without waiting for it, while the base
 * clock still runs every timer the runtime sets for itself. Two boots given the same clock read the same deadlines, so
 * a renewed lease and a lapsed one are decided by the test, never by how long it took.
 */
const fixtureClock = Effect.gen(function* () {
  const base = yield* Clock.Clock
  const offset = yield* Ref.make(0)
  const waiters = yield* Ref.make<ReadonlyArray<{ readonly target: number; readonly resume: Deferred.Deferred<void> }>>([])
  const now = () => base.currentTimeMillisUnsafe() + Ref.getUnsafe(offset)
  const sleep = (duration: Duration.Duration) =>
    Effect.gen(function* () {
      const resume = yield* Deferred.make<void>()
      const target = now() + Duration.toMillis(duration)
      yield* Ref.update(waiters, entries => [...entries, { target, resume }])
      // Either the test moves the clock to the target, or the runtime's own timer fires on real time.
      yield* Effect.raceFirst(Deferred.await(resume), Effect.asVoid(base.sleep(duration)))
      yield* Ref.update(waiters, entries => entries.filter(entry => entry.resume !== resume))
    })
  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: now,
    currentTimeMillis: Effect.sync(now),
    currentTimeNanosUnsafe: () => base.currentTimeNanosUnsafe() + BigInt(Ref.getUnsafe(offset)) * 1_000_000n,
    currentTimeNanos: Effect.sync(() => base.currentTimeNanosUnsafe() + BigInt(Ref.getUnsafe(offset)) * 1_000_000n),
    monotonicTimeNanosUnsafe: base.monotonicTimeNanosUnsafe,
    monotonicTimeNanos: base.monotonicTimeNanos,
    sleep,
  }
  const advance = (millis: number) =>
    Effect.gen(function* () {
      yield* Ref.update(offset, current => current + millis)
      const entries = yield* Ref.get(waiters)
      const reached = entries.filter(entry => entry.target <= now())
      yield* Ref.set(
        waiters,
        entries.filter(entry => entry.target > now()),
      )
      yield* Effect.forEach(reached, entry => Deferred.succeed(entry.resume, undefined), { discard: true })
    })
  return { clock, advance }
})

/** One process lifetime on `home`: its own kernel, its own storage connection, closed when `use` ends. */
const session = <A, E>(options: {
  readonly home: string
  readonly clock: Clock.Clock
  readonly profile: ProfileOptions
  readonly use: Effect.Effect<A, E, Kernel | Runtime>
}) =>
  options.use.pipe(
    Effect.provide(local(options.profile).pipe(Layer.provide(environment({ NOTRECODE_HOME: options.home })))),
    Effect.provideService(Clock.Clock, options.clock),
  )

/**
 * The installation every scenario here runs on. `events.backend` stays in-process: two lifetimes share this home, and a
 * SQLite event bus would poll it from both. The runs lease and heartbeat are the scenario's: a heartbeat far away is a
 * process that died (a killed process runs no finalizer, `plugins/runs/src/runs-plugin.ts`), a short one is a process
 * that keeps its run.
 */
const installation = (runs: { readonly leaseMillis: number; readonly heartbeatMillis: number }) => ({
  events: { backend: 'in-process' },
  plugins: { builtin: { runs: { config: { leaseMillis: runs.leaseMillis, heartbeatMillis: runs.heartbeatMillis } } } },
})

/**
 * A driver that stops inside the `hold` step and never resumes it: the run is journaled `running` under a lease this
 * process keeps until it is told to stop, like a process that is still alive but no longer doing anything. `settle`
 * ends the lifetime, releasing the lease.
 */
const stalledOwner = (options: {
  readonly home: string
  readonly clock: Clock.Clock
  readonly executed: (word: string) => Effect.Effect<void>
  readonly reached: Deferred.Deferred<void>
  readonly settle: Deferred.Deferred<void>
}) =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>()
    const lifetime = yield* Effect.forkChild(
      session({
        home: options.home,
        clock: options.clock,
        profile: {
          project: null,
          pluginLoad: 'off',
          plugins: [shoutPlugin({ hold: Effect.andThen(Deferred.succeed(options.reached, undefined), Effect.never), executed: options.executed })],
        },
        use: Effect.gen(function* () {
          const kernel = yield* Kernel
          // The run stays scoped to this lifetime: the owner holds it while the other lifetime boots.
          yield* Effect.forkChild(kernel.invoke(runsStart, { kind: 'fixture.shout', input: { words: ['a', 'hold', 'c'] }, runId: 'run-1' }))
          yield* Deferred.await(options.reached)
          yield* Deferred.succeed(started, undefined)
          yield* Deferred.await(options.settle)
        }),
      }),
    )
    yield* Deferred.await(started)
    return lifetime
  })

/**
 * An observer of every `runs.recover` pass a lifetime runs, so a test reads what each pass reported instead of guessing
 * when one happened. Observers are outside a pinned plan (`packages/kernel/src/kernel.ts`), so two lifetimes with
 * different plugin sets still share one identity.
 */
const passObserver = (passes: Queue.Queue<RecoveryReport>) =>
  definePlugin({
    id: 'recovery-passes',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(runsRecover).observe({
        name: 'passes',
        tap: event => (event._tag === 'Succeeded' ? Queue.offer(passes, event.output) : Effect.void),
      }),
    ]),
  })

describe('boot recovery of runs another process leases', () => {
  /**
   * `runs.recover` reports a live lease with the deadline it lapses at, and the boot that ran it ends there. A profile
   * that stays up has to come back to that result on its own: after the deadline, the same kernel asks again, takes the
   * run the dead owner left, and finishes it without a restart and without anyone typing `mao runs resume`.
   */
  it.live('one boot recovers a live-looking lease after its owner dies', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* dirs.writeJson(dirs.installationFile, installation({ leaseMillis: 15_000, heartbeatMillis: 3_600_000 }))
      const executed = yield* Ref.make<ReadonlyArray<string>>([])
      const record = (word: string) => Ref.update(executed, words => [...words, word])
      const clock = yield* fixtureClock
      const reached = yield* Deferred.make<void>()
      const settle = yield* Deferred.make<void>()
      const owner = yield* stalledOwner({ home: dirs.home, clock: clock.clock, executed: record, reached, settle })
      const passes = yield* Queue.unbounded<RecoveryReport>()

      const recovered = yield* session({
        home: dirs.home,
        clock: clock.clock,
        profile: {
          project: null,
          pluginLoad: 'off',
          plugins: [shoutPlugin({ hold: Effect.void, executed: record }), passObserver(passes)],
        },
        use: Effect.gen(function* () {
          const runtime = yield* Runtime
          const kernel = yield* Kernel
          const report = Option.getOrThrow(yield* runtime.recovery)
          // The lease is live at boot: the dead owner's run is left alone, and this boot ran nothing of it.
          assert.deepStrictEqual(
            [report.resumed.length, report.leased.map(lease => lease.runId)],
            [0, ['run-1']],
            'the boot pass left the live lease to its owner',
          )
          assert.deepStrictEqual(yield* Ref.get(executed), ['a'], 'the owner committed its first step and nothing ran twice')
          assert.strictEqual((yield* kernel.invoke(runsGet, { runId: 'run-1' })).state, 'running', 'the run is stranded, not settled')
          assert.isTrue(Option.isSome(yield* Effect.timeoutOption(Queue.take(passes), '5 seconds')), 'the boot pass is the one the observer saw')

          // Past the reported deadline: no restart, no manual resume, one recheck under this boot's own kernel.
          yield* clock.advance(30_000)
          const recheck = Option.getOrThrow(yield* Effect.timeoutOption(Queue.take(passes), '5 seconds'))
          assert.deepStrictEqual(
            recheck.resumed.map(run => [run.runId, run.state]),
            [['run-1', 'completed']],
            'the boot that stayed up reclaimed the run after the lease lapsed and finished it',
          )
          assert.deepStrictEqual(yield* Ref.get(executed), ['a', 'hold', 'c'], 'each step ran once across both lifetimes')
          assert.strictEqual(yield* Queue.size(passes), 0, 'two passes and no more: the boot pass and one recheck')
          return report
        }),
      }).pipe(Effect.ensuring(Effect.andThen(Deferred.succeed(settle, undefined), Effect.ignore(Fiber.join(owner)))))

      // A graceful stop releases its lease at once; the run is already settled, so this changed nothing.
      assert.deepStrictEqual(yield* Ref.get(executed), ['a', 'hold', 'c'], 'the terminated owner re-ran nothing')
      assert.deepStrictEqual(
        recovered.leased.map(lease => lease.runId),
        ['run-1'],
        'the boot report names the lease it left alone',
      )
      assert.deepStrictEqual(recovered.drifted, [])
    }).pipe(Effect.provide(platform)),
  )

  /**
   * The two leases a recheck must not take: one another process keeps renewing, and one in a profile that disabled
   * recovery. A recheck runs when the deadline it last heard about passes, so it asks again and leaves a renewed lease
   * alone; a profile with `recoverRuns: false` runs no pass at all, at boot or later.
   */
  it.live('a renewed lease is left alone, and recoverRuns: false drives nothing', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* dirs.writeJson(dirs.installationFile, installation({ leaseMillis: 3_000, heartbeatMillis: 100 }))
      const executed = yield* Ref.make<ReadonlyArray<string>>([])
      const record = (word: string) => Ref.update(executed, words => [...words, word])
      const clock = yield* fixtureClock
      const reached = yield* Deferred.make<void>()
      const settle = yield* Deferred.make<void>()
      const owner = yield* stalledOwner({ home: dirs.home, clock: clock.clock, executed: record, reached, settle })
      const passes = yield* Queue.unbounded<RecoveryReport>()

      const watching = yield* Effect.gen(function* () {
        return yield* session({
          home: dirs.home,
          clock: clock.clock,
          profile: { project: null, pluginLoad: 'off', plugins: [shoutPlugin({ hold: Effect.void, executed: record }), passObserver(passes)] },
          use: Effect.gen(function* () {
            const runtime = yield* Runtime
            const first = Option.getOrThrow(yield* runtime.recovery)
            assert.deepStrictEqual(
              [first.resumed.length, first.leased.map(lease => lease.runId)],
              [0, ['run-1']],
              'the boot pass left the live lease to its owner',
            )
            assert.isTrue(Option.isSome(yield* Effect.timeoutOption(Queue.take(passes), '5 seconds')), 'the boot pass is the one the observer saw')

            // The owner renews before the deadline it wrote passes: the recheck finds the lease live again.
            yield* clock.advance(200)
            yield* clock.advance(2_900)
            const second = Option.getOrThrow(yield* Effect.timeoutOption(Queue.take(passes), '5 seconds'))
            assert.deepStrictEqual([second.resumed.length, second.leased.map(lease => lease.runId)], [0, ['run-1']], 'the recheck left the renewed lease alone')
            return second
          }),
        })
      }).pipe(Effect.ensuring(Effect.andThen(Deferred.succeed(settle, undefined), Effect.ignore(Fiber.join(owner)))))
      assert.deepStrictEqual(
        watching.leased.map(lease => lease.runId),
        ['run-1'],
      )
      assert.deepStrictEqual(yield* Ref.get(executed), ['a'], 'the renewed run kept its one committed step')

      const disabled = yield* session({
        home: dirs.home,
        clock: clock.clock,
        profile: {
          project: null,
          pluginLoad: 'off',
          recoverRuns: false,
          plugins: [shoutPlugin({ hold: Effect.void, executed: record })],
        },
        use: Effect.gen(function* () {
          const runtime = yield* Runtime
          const kernel = yield* Kernel
          return { recovery: yield* runtime.recovery, state: (yield* kernel.invoke(runsGet, { runId: 'run-1' })).state }
        }),
      })
      assert.isTrue(Option.isNone(disabled.recovery), 'a profile that disabled recovery runs no pass')
      assert.strictEqual(disabled.state, 'running', 'and drives nothing, at boot or later')
      assert.deepStrictEqual(yield* Ref.get(executed), ['a'], 'no second marker from a profile that stayed out')

      assert.deepStrictEqual(yield* Ref.get(executed), ['a'], 'the terminated owner re-ran nothing')
    }).pipe(Effect.provide(platform)),
  )
})
