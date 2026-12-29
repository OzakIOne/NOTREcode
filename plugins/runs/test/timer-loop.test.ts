import { assert, describe, it } from '@effect/vitest'
import { definePlugin } from '@notrecode/kernel/plugin'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { Deferred, Effect, Fiber, Logger, Option, Queue, Ref, Schema, Stream } from 'effect'
import type { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import { activity, awaitTimer, runKind, RunScope } from '../src/authoring.ts'
import { runsGet, runsStart, runsWatch } from '../src/index.ts'
import { RunStates } from '../src/contracts.ts'
import { healthProbe, type HealthReportType, platform, restart, scratch } from './fixtures.ts'

const Empty = Schema.Struct({})

interface Gate {
  readonly reached: Deferred.Deferred<void>
  readonly release: Deferred.Deferred<void>
}

/** The runs the timer-loop tests drive: waits that end, waits that stay busy on a gate, and turns that park on a timer or hold a turn slot. */
const timerLoopPlugin = (gates: ReadonlyMap<string, Gate>) => {
  const busyBody = Effect.gen(function* () {
    const gate = gates.get((yield* RunScope).runId)
    if (gate === undefined) return
    yield* activity('busy', Effect.andThen(Deferred.succeed(gate.reached, undefined), Deferred.await(gate.release)).pipe(Effect.as({})), { output: Empty })
  })

  return definePlugin({
    id: 'fixture-timer-loop',
    version: '1.0.0',
    setup: Effect.succeed([
      ...runKind({
        kind: 'fixture.timerThenBusy',
        description: 'Waits for a timer, then stays busy until the test releases its gate.',
        input: Schema.Struct({ minutes: Schema.Number }),
        output: Empty,
        run: input =>
          Effect.gen(function* () {
            yield* awaitTimer({ duration: `${input.minutes} minutes` })
            yield* busyBody

            return {}
          }),
      }),
      ...runKind({
        kind: 'fixture.timer',
        description: 'Waits for a timer, then ends.',
        input: Schema.Struct({ minutes: Schema.Number }),
        output: Empty,
        run: input =>
          Effect.gen(function* () {
            yield* awaitTimer({ duration: `${input.minutes} minutes` })

            return {}
          }),
      }),
      ...runKind({
        kind: 'fixture.timers',
        description: 'Waits out each timer in turn, then ends.',
        input: Schema.Struct({ minutes: Schema.Array(Schema.Number) }),
        output: Empty,
        run: input =>
          Effect.gen(function* () {
            for (const minutes of input.minutes) yield* awaitTimer({ duration: `${minutes} minutes` })

            return {}
          }),
      }),
      ...runKind({
        kind: 'fixture.turnTimer',
        description: 'An agent turn that waits for a timer, then ends.',
        input: Schema.Struct({ minutes: Schema.Number }),
        output: Empty,
        startOperation: 'agent.run',
        run: input =>
          Effect.gen(function* () {
            yield* awaitTimer({ duration: `${input.minutes} minutes` })

            return {}
          }),
      }),
      ...runKind({
        kind: 'fixture.turnBusy',
        description: 'An agent turn that stays busy until the test releases its gate.',
        input: Schema.Struct({}),
        output: Empty,
        startOperation: 'agent.run',
        run: () =>
          Effect.gen(function* () {
            yield* busyBody

            return {}
          }),
      }),
    ]),
  })
}

/** Completes once the run reaches a final or failed state, read from the journal's own event feed. */
const settled = (kernel: KernelShape, runId: string) =>
  kernel.stream(runsWatch, { runId }).pipe(
    Stream.filter(event => event.event._tag === 'Lifecycle' && RunStates.isTerminal(event.event.state)),
    Stream.runHead,
    Effect.andThen(kernel.invoke(runsGet, { runId })),
  )

/** Waits for `effect` with the real clock so a run that is never woken fails the test instead of hanging it. */
const within = <A, E, R>(effect: Effect.Effect<A, E, R>) => TestClock.withLive(effect.pipe(Effect.timeoutOption('2 seconds')))

/** Reads the run until `check` holds: a forked start or wake reaches its state on its own schedule. */
const untilRun = (kernel: KernelShape, runId: string, check: (run: typeof runsGet.output.Type) => boolean) =>
  Effect.gen(function* () {
    while (true) {
      const run = yield* kernel.invoke(runsGet, { runId })
      if (check(run)) return run
      yield* Effect.yieldNow
    }
  })

/** Counts the timer loop's reads of the next-due instant and says when a turn stands in line for a slot. */
const watchStatements = (reads: Ref.Ref<number>, lined: Deferred.Deferred<void>) => (client: SqlClient.SqlClient) =>
  new Proxy(client, {
    apply: (target, _, [parts, ...values]: [TemplateStringsArray, ...Array<unknown>]) => {
      const statement = target(parts, ...values)
      const text = Array.isArray(parts) ? parts.join('?') : ''
      if (text.includes('INSERT INTO run_line')) return Effect.tap(statement, () => Deferred.succeed(lined, undefined).pipe(Effect.asVoid))
      return text.includes('SELECT MIN(due)') ? Effect.tap(statement, () => Ref.update(reads, count => count + 1)) : statement
    },
  })

const gateMap = Effect.gen(function* () {
  const gates = new Map<string, Gate>()
  const release = yield* Deferred.make<void>()
  const add = (runId: string) =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>()
      gates.set(runId, { reached, release })

      return reached
    })

  return { gates, release, add }
})

describe('the runs timer loop', () => {
  it.effect('wakes a later timer while an earlier run it woke stays busy', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const { gates, release, add } = yield* gateMap
      const reached = yield* add('busy')
      const observed = yield* restart({
        db,
        runs: { timerPollInterval: '1 hour' },
        plugins: [timerLoopPlugin(gates)],
        use: session =>
          Effect.gen(function* () {
            const busy = yield* session.kernel.invoke(runsStart, { kind: 'fixture.timerThenBusy', input: { minutes: 1 }, runId: 'busy' })
            assert.strictEqual(busy.state, 'waiting')
            const later = yield* session.kernel.invoke(runsStart, { kind: 'fixture.timer', input: { minutes: 2 }, runId: 'later' })
            assert.strictEqual(later.state, 'waiting')
            yield* TestClock.adjust('1 minute')
            const busyReached = yield* within(Deferred.await(reached))
            assert.isTrue(Option.isSome(busyReached), 'the first run reached its busy body')
            yield* TestClock.adjust('1 minute')
            const woken = yield* within(settled(session.kernel, 'later'))
            yield* Deferred.succeed(release, undefined)
            const done = yield* settled(session.kernel, 'busy')

            return { woken, done }
          }),
      })
      assert.isTrue(Option.isSome(observed.woken), 'the later run was woken while the first stayed busy')
      assert.strictEqual(Option.getOrThrow(observed.woken).state, 'completed')
      assert.strictEqual(observed.done.state, 'completed')
    }).pipe(Effect.provide(platform)),
  )

  it.effect('fires a later deadline while an earlier run it woke stays busy', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const { gates, release, add } = yield* gateMap
      const reached = yield* add('busy')
      const observed = yield* restart({
        db,
        runs: { timerPollInterval: '1 hour' },
        plugins: [timerLoopPlugin(gates)],
        use: session =>
          Effect.gen(function* () {
            const busy = yield* session.kernel.invoke(runsStart, { kind: 'fixture.timerThenBusy', input: { minutes: 1 }, runId: 'busy' })
            assert.strictEqual(busy.state, 'waiting')
            const parked = yield* session.kernel.invoke(runsStart, {
              kind: 'fixture.timer',
              input: { minutes: 10 },
              runId: 'parked',
              timeoutMillis: 2 * 60_000,
            })
            assert.strictEqual(parked.state, 'waiting')
            yield* TestClock.adjust('1 minute')
            const busyReached = yield* within(Deferred.await(reached))
            assert.isTrue(Option.isSome(busyReached), 'the first run reached its busy body')
            yield* TestClock.adjust('1 minute')
            const timedOut = yield* within(settled(session.kernel, 'parked'))
            yield* Deferred.succeed(release, undefined)
            const done = yield* settled(session.kernel, 'busy')

            return { timedOut, done }
          }),
      })
      assert.isTrue(Option.isSome(observed.timedOut), 'the deadline fired while the first run stayed busy')
      const timedOut = Option.getOrThrow(observed.timedOut)
      assert.strictEqual(timedOut.state, 'cancelled')
      assert.isTrue(timedOut.reason?.startsWith('timed out:') === true, `reason was ${String(timedOut.reason)}`)
      assert.strictEqual(observed.done.state, 'completed')
    }).pipe(Effect.provide(platform)),
  )

  it.effect('wakes a tenth timer while nine earlier runs it woke all stay busy', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const { gates, release, add } = yield* gateMap
      const busyIds = Array.from({ length: 9 }, (_, index) => `busy-${index + 1}`)
      const reached = yield* Effect.forEach(busyIds, add)
      const observed = yield* restart({
        db,
        runs: { timerPollInterval: '1 hour' },
        plugins: [timerLoopPlugin(gates)],
        use: session =>
          Effect.gen(function* () {
            for (const runId of busyIds) {
              const parked = yield* session.kernel.invoke(runsStart, { kind: 'fixture.timerThenBusy', input: { minutes: 1 }, runId })
              assert.strictEqual(parked.state, 'waiting')
            }
            const later = yield* session.kernel.invoke(runsStart, { kind: 'fixture.timer', input: { minutes: 2 }, runId: 'later' })
            assert.strictEqual(later.state, 'waiting')
            yield* TestClock.adjust('1 minute')
            const allBusy = yield* within(Effect.forEach(reached, gate => Deferred.await(gate), { discard: true }))
            yield* TestClock.adjust('1 minute')
            const woken = Option.isSome(allBusy) ? yield* within(settled(session.kernel, 'later')) : Option.none()
            yield* Deferred.succeed(release, undefined)
            const done = Option.isSome(woken) ? yield* within(settled(session.kernel, 'later')) : Option.none()

            return { allBusy, woken, done }
          }),
      })
      assert.isTrue(Option.isSome(observed.allBusy), 'all nine runs reached their busy body')
      assert.isTrue(Option.isSome(observed.woken), 'the tenth run was woken while the nine stayed busy')
      assert.strictEqual(Option.getOrThrow(observed.woken).state, 'completed')
      assert.isTrue(Option.isSome(observed.done), 'the tenth run settled')
    }).pipe(Effect.provide(platform)),
  )

  it.effect('fires a second timer parked during the first wake at its own deadline, not at the poll ceiling', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const { gates } = yield* gateMap
      const observed = yield* restart({
        db,
        runs: { timerPollInterval: '1 hour' },
        plugins: [timerLoopPlugin(gates)],
        use: session =>
          Effect.gen(function* () {
            const parked = yield* session.kernel.invoke(runsStart, { kind: 'fixture.timers', input: { minutes: [1, 1] }, runId: 'twice' })
            assert.strictEqual(parked.state, 'waiting')
            assert.strictEqual(parked.pendingWait?.key, 'wait:1')
            yield* TestClock.adjust('1 minute')
            const second = yield* within(untilRun(session.kernel, 'twice', run => run.pendingWait?.key === 'wait:2'))
            assert.isTrue(Option.isSome(second), 'the run parked again on its second timer')
            yield* TestClock.adjust('1 minute')
            const woken = yield* within(settled(session.kernel, 'twice'))

            return { woken }
          }),
      })
      assert.isTrue(Option.isSome(observed.woken), 'the second timer fired at its own deadline')
      assert.strictEqual(Option.getOrThrow(observed.woken).state, 'completed')
    }).pipe(Effect.provide(platform)),
  )

  it.effect('a woken turn waiting for a turn slot does not make the timer loop read again and again', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const { gates, release, add } = yield* gateMap
      const holderReached = yield* add('holder')
      const reads = yield* Ref.make(0)
      const lined = yield* Deferred.make<void>()
      const observed = yield* restart({
        db,
        runs: { timerPollInterval: '1 hour', maxRunningTurns: 1 },
        statements: watchStatements(reads, lined),
        plugins: [timerLoopPlugin(gates)],
        use: session =>
          Effect.gen(function* () {
            const waiting = yield* session.kernel.invoke(runsStart, {
              kind: 'fixture.turnTimer',
              input: { minutes: 1 },
              runId: 'waiting-turn',
            })
            assert.strictEqual(waiting.state, 'waiting')
            const holder = yield* Effect.forkChild(session.kernel.invoke(runsStart, { kind: 'fixture.turnBusy', input: {}, runId: 'holder' }))
            const holding = yield* within(Deferred.await(holderReached))
            assert.isTrue(Option.isSome(holding), 'the holder took the only turn slot')
            yield* TestClock.adjust('1 minute')
            const standing = yield* within(Deferred.await(lined))
            assert.isTrue(Option.isSome(standing), 'the woken turn stood in line for a slot')
            // Let the tick that forked the wake finish, then count reads while the wake waits for the slot.
            yield* Effect.forEach(Array.from({ length: 20 }), () => Effect.yieldNow, { discard: true })
            const before = yield* Ref.get(reads)
            yield* Effect.forEach(Array.from({ length: 100 }), () => Effect.yieldNow, { discard: true })
            const after = yield* Ref.get(reads)
            yield* Deferred.succeed(release, undefined)
            yield* Fiber.join(holder)
            const done = yield* within(settled(session.kernel, 'waiting-turn'))

            return { done, extraReads: after - before }
          }),
      })
      assert.isTrue(observed.extraReads <= 1, `the loop kept reading while the turn waited for a slot: ${observed.extraReads} reads`)
      assert.isTrue(Option.isSome(observed.done), 'the turn started and ended once the slot was free')
      assert.strictEqual(Option.getOrThrow(observed.done).state, 'completed')
    }).pipe(Effect.provide(platform)),
  )

  it.effect('a refused wake signal write is logged once, stays out until the ceiling, and does not hold up another due timer', () => {
    const said: Array<string> = []
    const logger = Logger.make(({ logLevel, message }) => {
      if (logLevel === 'Warn') said.push(String(message))
    })

    return Effect.gen(function* () {
      const { db } = yield* scratch
      const { gates } = yield* gateMap
      const attempts = yield* Ref.make(0)
      const refusing = yield* Ref.make(true)
      const statements = (client: SqlClient.SqlClient) =>
        new Proxy(client, {
          apply: (target, _, [parts, ...values]: [TemplateStringsArray, ...Array<unknown>]) => {
            const statement = target(parts, ...values)
            const text = Array.isArray(parts) ? parts.join('?') : ''
            if (!(text.includes('INSERT OR IGNORE INTO run_signals') && values[0] === 'failing')) return statement

            return Effect.flatMap(
              Ref.update(attempts, count => count + 1),
              () => Effect.flatMap(Ref.get(refusing), refuse => (refuse ? Effect.fail(new Error('test: the wake signal write is refused')) : statement)),
            )
          },
        })
      const observed = yield* restart({
        db,
        runs: { timerPollInterval: '1 minute' },
        statements,
        plugins: [timerLoopPlugin(gates)],
        use: session =>
          Effect.gen(function* () {
            const failing = yield* session.kernel.invoke(runsStart, { kind: 'fixture.timer', input: { minutes: 1 }, runId: 'failing' })
            assert.strictEqual(failing.state, 'waiting')
            const other = yield* session.kernel.invoke(runsStart, { kind: 'fixture.timer', input: { minutes: 1 }, runId: 'other' })
            assert.strictEqual(other.state, 'waiting')
            yield* TestClock.adjust('1 minute')
            const tried = yield* within(
              Effect.gen(function* () {
                while ((yield* Ref.get(attempts)) === 0) yield* Effect.yieldNow
              }),
            )
            assert.isTrue(Option.isSome(tried), 'the refused signal write was tried')
            yield* Effect.forEach(Array.from({ length: 100 }), () => Effect.yieldNow, { discard: true })
            const attemptsAfterYields = yield* Ref.get(attempts)
            const otherRun = yield* within(settled(session.kernel, 'other'))
            const warningsAfterYields = [...said]
            yield* Ref.set(refusing, false)
            yield* TestClock.adjust('1 minute')
            const recovered = yield* within(settled(session.kernel, 'failing'))
            const attemptsAfterCeiling = yield* Ref.get(attempts)

            return { attemptsAfterYields, attemptsAfterCeiling, otherRun, recovered, warningsAfterYields, warningsAfterRecovery: [...said] }
          }),
      })
      const timerWarnings = (lines: ReadonlyArray<string>) => lines.filter(line => line.includes('failed to wake it'))
      assert.strictEqual(observed.attemptsAfterYields, 1, 'the refused wake write is tried once while it fails')
      assert.isTrue(Option.isSome(observed.otherRun), 'the other due timer still fires')
      assert.strictEqual(Option.getOrThrow(observed.otherRun).state, 'completed')
      assert.strictEqual(timerWarnings(observed.warningsAfterYields).length, 1, 'one warning is logged for the refused write')
      assert.isTrue(Option.isSome(observed.recovered), 'the wait is tried again after the ceiling')
      assert.strictEqual(Option.getOrThrow(observed.recovered).state, 'completed')
      assert.strictEqual(observed.attemptsAfterCeiling, 2, 'the retry records the signal and succeeds')
      assert.strictEqual(timerWarnings(observed.warningsAfterRecovery).length, 1, 'no warning after the retry succeeds')
    }).pipe(Effect.provide(platform), Effect.provide(Logger.layer([logger], { mergeWithExisting: false })))
  })

  it.effect('a wait whose read after its wake fails stays out until the ceiling, not without pause', () => {
    const said: Array<string> = []
    const logger = Logger.make(({ logLevel, message }) => {
      if (logLevel === 'Warn') said.push(String(message))
    })

    return Effect.gen(function* () {
      const { db } = yield* scratch
      const { gates } = yield* gateMap
      const writes = yield* Ref.make(0)
      const checks = yield* Ref.make(0)
      const refusing = yield* Ref.make(true)
      // Its wake signal write is refused too, so the wait is still open and due when the read after it runs: the read's
      // own failure is what must keep the run out of the loop until the ceiling.
      const statements = (client: SqlClient.SqlClient) =>
        new Proxy(client, {
          apply: (target, _, [parts, ...values]: [TemplateStringsArray, ...Array<unknown>]) => {
            const text = Array.isArray(parts) ? parts.join('?') : ''
            const mine = values[0] === 'unreadable'
            const refused = (counter: Ref.Ref<number>) =>
              Effect.flatMap(
                Ref.update(counter, count => count + 1),
                () =>
                  Effect.flatMap(Ref.get(refusing), refuse => (refuse ? Effect.fail(new Error('test: the statement is refused')) : target(parts, ...values))),
              )
            if (mine && text.includes('INSERT OR IGNORE INTO run_signals')) return refused(writes)
            if (mine && text.includes('FROM run_waits WHERE run_id')) return refused(checks)

            return target(parts, ...values)
          },
        })
      const observed = yield* restart({
        db,
        runs: { timerPollInterval: '1 minute' },
        statements,
        plugins: [timerLoopPlugin(gates)],
        use: session =>
          Effect.gen(function* () {
            const unreadable = yield* session.kernel.invoke(runsStart, { kind: 'fixture.timer', input: { minutes: 1 }, runId: 'unreadable' })
            assert.strictEqual(unreadable.state, 'waiting')
            const other = yield* session.kernel.invoke(runsStart, { kind: 'fixture.timer', input: { minutes: 1 }, runId: 'other' })
            assert.strictEqual(other.state, 'waiting')
            yield* TestClock.adjust('1 minute')
            const tried = yield* within(
              Effect.gen(function* () {
                while ((yield* Ref.get(checks)) === 0) yield* Effect.yieldNow
              }),
            )
            assert.isTrue(Option.isSome(tried), 'the read after the wake was tried')
            yield* Effect.forEach(Array.from({ length: 100 }), () => Effect.yieldNow, { discard: true })
            const checksAfterYields = yield* Ref.get(checks)
            const writesAfterYields = yield* Ref.get(writes)
            const otherRun = yield* within(settled(session.kernel, 'other'))
            const warningsAfterYields = [...said]
            yield* Ref.set(refusing, false)
            yield* TestClock.adjust('1 minute')
            const recovered = yield* within(settled(session.kernel, 'unreadable'))
            const checksAfterCeiling = yield* Ref.get(checks)

            return { checksAfterYields, writesAfterYields, otherRun, recovered, checksAfterCeiling, warningsAfterYields, warningsAfterRecovery: [...said] }
          }),
      })
      const named = (lines: ReadonlyArray<string>, said: string) => lines.filter(line => line.includes(said))
      assert.strictEqual(observed.checksAfterYields, 1, 'the refused read after the wake is tried once while it fails')
      assert.strictEqual(observed.writesAfterYields, 1, 'the refused wake write is not tried again and again either')
      assert.strictEqual(named(observed.warningsAfterYields, 'could not be checked after its wake').length, 1, 'one warning names the unreadable check')
      assert.isTrue(Option.isSome(observed.otherRun), 'another due timer still fires')
      assert.strictEqual(Option.getOrThrow(observed.otherRun).state, 'completed')
      assert.isTrue(Option.isSome(observed.recovered), 'the wait is tried again after the ceiling')
      assert.strictEqual(Option.getOrThrow(observed.recovered).state, 'completed')
      assert.strictEqual(observed.checksAfterCeiling, 2, 'the read after the ceiling runs once more and succeeds')
      assert.strictEqual(named(observed.warningsAfterRecovery, 'could not be checked after its wake').length, 1, 'no second warning once the read succeeds')
    }).pipe(Effect.provide(platform), Effect.provide(Logger.layer([logger], { mergeWithExisting: false })))
  })

  it.effect('a refused journal read in a tick is reported once, recovers on the next good tick, and the timer keeps firing', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const { gates } = yield* gateMap
      const refusing = yield* Ref.make(true)
      const reports = yield* Queue.unbounded<HealthReportType>()
      const statements = (client: SqlClient.SqlClient) =>
        new Proxy(client, {
          apply: (target, _, [parts, ...values]: [TemplateStringsArray, ...Array<unknown>]) => {
            const statement = target(parts, ...values)
            const text = Array.isArray(parts) ? parts.join('?') : ''
            if (!text.includes('SELECT MIN(due)')) return statement

            return Effect.flatMap(Ref.getAndSet(refusing, false), refuse => (refuse ? Effect.fail(new Error('test: the next-due read is refused')) : statement))
          },
        })
      const timerReport = Effect.gen(function* () {
        while (true) {
          const report = yield* Queue.take(reports)
          if (report.source === 'runs.timer') return report
        }
      })
      const observed = yield* restart({
        db,
        runs: { timerPollInterval: '1 minute' },
        statements,
        plugins: [timerLoopPlugin(gates), healthProbe(reports, [])],
        use: session =>
          Effect.gen(function* () {
            const failed = yield* within(timerReport)
            const parked = yield* session.kernel.invoke(runsStart, { kind: 'fixture.timer', input: { minutes: 1 }, runId: 'after-refusal' })
            assert.strictEqual(parked.state, 'waiting')
            yield* TestClock.adjust('1 minute')
            const recovered = yield* within(timerReport)
            const done = yield* within(settled(session.kernel, 'after-refusal'))
            yield* TestClock.adjust('1 minute')
            const later = (yield* Queue.clear(reports)).filter(report => report.source === 'runs.timer')

            return { failed, recovered, done, later }
          }),
      })
      assert.isTrue(Option.isSome(observed.failed), 'the refused read is reported to health')
      assert.strictEqual(Option.getOrThrow(observed.failed).status, 'failed')
      assert.isTrue(Option.isSome(observed.recovered), 'the next good tick reports the recovery')
      assert.strictEqual(Option.getOrThrow(observed.recovered).status, 'recovered')
      assert.isTrue(Option.isSome(observed.done), 'the timer still wakes a run after the refused read')
      assert.strictEqual(Option.getOrThrow(observed.done).state, 'completed')
      assert.deepStrictEqual(observed.later, [], 'the timer reports nothing more once it is healthy')
    }).pipe(Effect.provide(platform)),
  )
})
