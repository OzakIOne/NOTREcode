import { assert, describe, it } from '@effect/vitest'
import { contribute, definePlugin, Kernel, type KernelShape, type Plugin } from '@maocode/kernel'
import { Deferred, Effect, Fiber, Schema, Stream } from 'effect'
import { bootKernel, fileLines, fixtureAppend, platform, scratch, type Services } from './fixtures.ts'
import { MoveContinuationRecord, runsApprove, runsGet, runsMovePark, runsMoveResume, runsStart, runsWatch, type RunEventBody } from '../src/contracts.ts'
import { activity, recoverRuns, runKind, RunScope } from '../src/index.ts'

/**
 * HH6, the driver half (`plugins/runs`): a durable turn parks at a safe point for a machine move and resumes on the
 * same run id. The journal is the interpreter's continuation, so a park waits for the receipt of the effect already in
 * flight, never cuts it, never starts the next one, and a resume replays every committed receipt instead of re-running
 * one. Recovery in another process leaves a parked move alone, and a run with nothing to continue from is reported as
 * blocked instead of being started again.
 */

/** A gate on the append of one line: signals `reached` while the append is in flight, then waits for `release`. */
const gate = (options: { readonly line: string; readonly reached: Deferred.Deferred<void>; readonly release: Deferred.Deferred<void> }) =>
  definePlugin({
    id: 'fixture-move-gate',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(fixtureAppend).around({
        name: 'gate',
        band: 'outermost',
        wrap: next => input =>
          input.line === options.line
            ? Effect.andThen(Deferred.succeed(options.reached, undefined), Effect.andThen(Deferred.await(options.release), next(input)))
            : next(input),
      }),
    ]),
  })

const Nothing = Schema.Struct({})

/**
 * A body that says it cannot be moved: an external CLI session keeps its state in a terminal nobody can checkpoint, so
 * the run declares a blocker instead of claiming a safe point it does not have.
 */
const blockedKind = (options: { readonly declared: Deferred.Deferred<void>; readonly release: Deferred.Deferred<void> }) =>
  definePlugin({
    id: 'fixture-move-blocked',
    version: '1.0.0',
    setup: Effect.succeed([
      ...runKind({
        kind: 'fixture.blocked',
        description: 'Declares that it has no safe point to continue from, then waits for the test.',
        input: Nothing,
        output: Nothing,
        run: () =>
          Effect.gen(function* () {
            const scope = yield* RunScope
            yield* scope.record(MoveContinuationRecord, { blocker: 'an external CLI session keeps its state in a terminal, not in the journal' })
            yield* Deferred.succeed(options.declared, undefined)
            return yield* activity('external', () => Effect.as(Deferred.await(options.release), {}), { output: Nothing })
          }),
      }),
    ]),
  })

/** One process lifetime on the journal: its own kernel and SQLite connection, closed when `use` returns. */
const lifetime = <A, E, R>(
  options: { readonly db: string; readonly plugins?: ReadonlyArray<Plugin<Services>> },
  use: (kernel: KernelShape) => Effect.Effect<A, E, R>,
) => Effect.flatMap(bootKernel(options), use).pipe(Effect.scoped)

/** Waits on the journal (not on time) until the run parks or settles. */
const settled = (kernel: KernelShape, runId: string) => {
  const states: ReadonlyArray<string> = ['completed', 'failed', 'cancelled', 'waitingApproval', 'paused']
  return kernel.stream(runsWatch, { runId }).pipe(
    Stream.map(entry => entry.event),
    Stream.filter((event): event is Extract<RunEventBody, { readonly _tag: 'Lifecycle' }> => event._tag === 'Lifecycle' && states.includes(event.state)),
    Stream.runHead,
  )
}

const lines = (input: { readonly path: string; readonly lines: ReadonlyArray<string>; readonly runId?: string }) => ({
  kind: 'fixture.lines',
  input: { path: input.path, lines: [...input.lines] },
  runId: input.runId ?? 'run-1',
})

describe('parking a run for a move', () => {
  it.live('a park requested while a tool runs waits for its receipt and starts no next effect', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      const reached = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      yield* lifetime({ db, plugins: [gate({ line: 'B', reached, release })] }, kernel =>
        Effect.gen(function* () {
          const running = yield* Effect.forkChild(kernel.invoke(runsStart, lines({ path: file, lines: ['A', 'B', 'C'] })))
          yield* Deferred.await(reached)
          // B's append is in flight: A committed, nothing after B began.
          const park = yield* kernel.invoke(runsMovePark, { runId: 'run-1', moveId: 'mv-1' })
          assert.isFalse(park.parked, 'a park does not stop an effect already in flight')
          assert.strictEqual(park.move?.phase, 'requested')
          assert.strictEqual((yield* kernel.invoke(runsGet, { runId: 'run-1' })).state, 'running')
          assert.strictEqual((yield* fileLines(file)).length, 1, 'only A has committed so far')

          yield* Deferred.succeed(release, undefined)
          yield* settled(kernel, 'run-1')
          yield* Fiber.await(running)

          const parked = yield* kernel.invoke(runsGet, { runId: 'run-1' })
          assert.strictEqual(parked.state, 'paused')
          assert.strictEqual(parked.move?.phase, 'parked')
          assert.strictEqual(parked.move?.stage, 'receipt')
          assert.strictEqual(parked.move?.continuation?.lastReceipt, 'line:B')
          assert.strictEqual(parked.move?.continuation?.receipts, 2)
          assert.strictEqual((yield* fileLines(file)).length, 2, 'B committed and C never started')
          assert.isFalse(
            parked.activities.some(activity => activity.name === 'line:C'),
            'the effect after the park never ran: the journal holds receipts, not intentions',
          )
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('recovery in another process does not steal a parked move', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      const reached = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      yield* lifetime({ db, plugins: [gate({ line: 'B', reached, release })] }, kernel =>
        Effect.gen(function* () {
          const running = yield* Effect.forkChild(kernel.invoke(runsStart, lines({ path: file, lines: ['A', 'B', 'C'] })))
          yield* Deferred.await(reached)
          yield* kernel.invoke(runsMovePark, { runId: 'run-1', moveId: 'mv-1' })
          yield* Deferred.succeed(release, undefined)
          yield* settled(kernel, 'run-1')
          yield* Fiber.await(running)
        }),
      )

      // The source process is gone. Its lease was released by the park, so recovery here sees the run and must leave it.
      yield* lifetime({ db }, kernel =>
        Effect.gen(function* () {
          const report = yield* recoverRuns().pipe(Effect.provideService(Kernel, kernel))
          assert.deepStrictEqual(report.resumed, [], 'a moving run is not stranded work: its move owns it')
          const after = yield* kernel.invoke(runsGet, { runId: 'run-1' })
          assert.strictEqual(after.state, 'paused')
          assert.strictEqual(after.move?.phase, 'parked')
          assert.strictEqual((yield* fileLines(file)).length, 2, 'recovery ran no effect of the moving run')
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('the resume continues the same run id for one committed effect, and charges no redrive', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      const reached = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      yield* lifetime({ db, plugins: [gate({ line: 'B', reached, release })] }, kernel =>
        Effect.gen(function* () {
          const running = yield* Effect.forkChild(kernel.invoke(runsStart, lines({ path: file, lines: ['A', 'B', 'C'] })))
          yield* Deferred.await(reached)
          yield* kernel.invoke(runsMovePark, { runId: 'run-1', moveId: 'mv-1' })
          yield* Deferred.succeed(release, undefined)
          yield* settled(kernel, 'run-1')
          yield* Fiber.await(running)

          const resumed = yield* kernel.invoke(runsMoveResume, { runId: 'run-1', moveId: 'mv-1' })
          assert.isTrue(resumed.resumed, 'the move continues the run its park stopped')
          assert.strictEqual(resumed.move?.phase, 'resumed')
          const done = yield* kernel.invoke(runsGet, { runId: 'run-1' })
          assert.strictEqual(done.runId, 'run-1', 'the move changes where a run executes, never which run it is')
          assert.strictEqual(done.state, 'completed')
          assert.strictEqual(done.redrives, 0, 'a planned move is not a crash redrive')
          assert.deepStrictEqual(
            (yield* fileLines(file)).map(line => line.split('\t')[1]),
            ['A', 'B', 'C'],
            'each line was appended exactly once across the park and the resume',
          )

          // Asking twice is harmless: a move resumes a run once, and a settled run is left as it is.
          const again = yield* kernel.invoke(runsMoveResume, { runId: 'run-1', moveId: 'mv-1' })
          assert.isFalse(again.resumed)
          assert.deepStrictEqual(
            (yield* fileLines(file)).map(line => line.split('\t')[1]),
            ['A', 'B', 'C'],
          )
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('an approval that lands during the park is applied once, by the resume', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      yield* lifetime({ db }, kernel =>
        Effect.gen(function* () {
          const running = yield* Effect.forkChild(kernel.invoke(runsStart, lines({ path: file, lines: ['A', 'deploy it', 'B'] })))
          yield* settled(kernel, 'run-1')
          yield* Fiber.await(running)
          const waiting = yield* kernel.invoke(runsGet, { runId: 'run-1' })
          assert.strictEqual(waiting.state, 'waitingApproval')

          // The move parks the run on the wait it already stopped at, and keeps its approval ID.
          const park = yield* kernel.invoke(runsMovePark, { runId: 'run-1', moveId: 'mv-1' })
          assert.isTrue(park.parked)
          assert.strictEqual(park.move?.stage, 'wait')

          // The approval is recorded once and applied by the move, not by this process driving a moving run.
          const approved = yield* kernel.invoke(runsApprove, { runId: 'run-1' })
          assert.isTrue(approved.recorded)
          assert.strictEqual(approved.run.state, 'waitingApproval', 'a moving run is driven by its move, never stolen here')

          const resumed = yield* kernel.invoke(runsMoveResume, { runId: 'run-1', moveId: 'mv-1' })
          assert.isTrue(resumed.resumed)
          const done = yield* kernel.invoke(runsGet, { runId: 'run-1' })
          assert.strictEqual(done.state, 'completed')
          assert.strictEqual(done.activities.filter(activity => activity.name.startsWith('approval:')).length, 1, 'one decision, applied once')
          assert.deepStrictEqual(
            (yield* fileLines(file)).map(line => line.split('\t')[1]),
            ['A', 'deploy it', 'B'],
            'the decision resumed the run where it stopped, exactly once',
          )
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('a run with no safe point reports a blocker instead of being started again', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const declared = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      yield* lifetime({ db, plugins: [blockedKind({ declared, release })] }, kernel =>
        Effect.gen(function* () {
          const running = yield* Effect.forkChild(kernel.invoke(runsStart, { kind: 'fixture.blocked', input: {}, runId: 'run-1' }))
          yield* Deferred.await(declared)
          // The body declared why it cannot move: no park claims a safe point it does not have, and nothing is paused.
          const refused = yield* kernel.invoke(runsMovePark, { runId: 'run-1', moveId: 'mv-1' }).pipe(Effect.flip)
          assert.strictEqual(refused._tag, 'MoveBlocked')
          assert.include(refused.message, 'an external CLI session keeps its state in a terminal')
          assert.strictEqual((yield* kernel.invoke(runsGet, { runId: 'run-1' })).state, 'running')
          yield* Deferred.succeed(release, undefined)
          yield* Fiber.await(running)

          // A run nobody parked has no continuation either: the resume says what to do instead of starting a new run.
          const notMoved = yield* kernel.invoke(runsMoveResume, { runId: 'run-1', moveId: 'mv-1' }).pipe(Effect.flip)
          assert.strictEqual(notMoved._tag, 'MoveBlocked')
          assert.include(notMoved.message, 'not parked for a move')
          assert.strictEqual((yield* kernel.invoke(runsGet, { runId: 'run-1' })).runId, 'run-1')
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})
