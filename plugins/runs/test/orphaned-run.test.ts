import { assert, describe, it } from '@effect/vitest'
import { makeKernel, type Plugin } from '@maocode/kernel'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { Deferred, Effect, Fiber, Layer, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import { crashPoints, linesPlugin, platform, scratch, type Services } from './fixtures.ts'
import { runsCancel, runsGet, runsList, runsPlugin, type RunsOptions, runsRecover, runsStart, runsWatch } from '../src/index.ts'

/** One process lifetime on the shared journal; its crash point pauses the run before line `B`. */
const lifetime = (options: { readonly db: string; readonly runs?: RunsOptions }) =>
  Effect.gen(function* () {
    const paused = yield* Deferred.make<void>()
    const crash = crashPoints({
      emit: event => (event.type === 'paused' ? Effect.asVoid(Deferred.succeed(paused, undefined)) : Effect.void),
      pauseBefore: 'B',
    })
    const context = yield* Layer.build(SqlitePlatform.node({ filename: options.db }))
    const plugins: ReadonlyArray<Plugin<Services>> = [runsPlugin(options.runs), linesPlugin(), crash]
    const kernel = yield* makeKernel(plugins).pipe(Effect.provideContext(context))
    const sql = SqlClient.SqlClient.pipe(Effect.provideContext(context))
    return { kernel, paused: Deferred.await(paused), sql }
  })

/** The run's process ends at `B`: the drive is gone, the row still says `running`. */
const orphan = (db: string, file: string) =>
  Effect.gen(function* () {
    const first = yield* lifetime({ db })
    const fiber = yield* Effect.forkChild(first.kernel.invoke(runsStart, { kind: 'fixture.lines', input: { path: file, lines: ['A', 'B'] }, runId: 'run-1' }))
    yield* first.paused
    yield* Fiber.interrupt(fiber)
    assert.strictEqual((yield* first.kernel.invoke(runsGet, { runId: 'run-1' })).state, 'running')
  })

describe('a running run whose process ended', () => {
  it.live('runs.cancel settles it: the row is cancelled and runs.list stops reporting it as running', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      yield* orphan(db, file)
      // The server that is still up: it did not start the run and never drove it.
      const server = yield* lifetime({ db })
      yield* server.kernel.invoke(runsCancel, { runId: 'run-1' })
      assert.strictEqual((yield* server.kernel.invoke(runsGet, { runId: 'run-1' })).state, 'cancelled')
      const running = yield* server.kernel.invoke(runsList, { states: ['running'] })
      assert.deepStrictEqual(
        running.map(run => run.runId),
        [],
      )
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.effect('a lease that lapses while the server runs fails the run, saying its process ended and how to run it again', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      yield* orphan(db, file)
      const server = yield* lifetime({ db, runs: { timerPollInterval: '1 second' } })
      const settled = yield* Effect.forkChild(
        server.kernel.stream(runsWatch, { runId: 'run-1' }).pipe(
          Stream.filter(entry => entry.event._tag === 'Lifecycle' && entry.event.state === 'failed'),
          Stream.runHead,
        ),
      )
      // Another process held it and died after this server booted: its lease lapses half a second from now.
      const sql = yield* server.sql
      yield* sql`UPDATE runs SET owner = 'a-process-that-died', lease_until = 500 WHERE run_id = 'run-1'`
      yield* TestClock.adjust('2 seconds')
      yield* Fiber.join(settled)
      const run = yield* server.kernel.invoke(runsGet, { runId: 'run-1' })
      assert.strictEqual(run.state, 'failed')
      assert.include(run.reason ?? '', 'its process ended')
      assert.include(run.reason ?? '', 'mao runs retry run-1')
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.effect('a lease a recovery pass left to its recheck is still failed once no recheck came after its deadline', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      // Its own scope: the lifetime that drove the run must be gone, or its own lapse sweep settles the run instead.
      yield* Effect.scoped(orphan(db, file))
      const server = yield* lifetime({ db, runs: { timerPollInterval: '1 second' } })
      const settled = yield* Effect.forkChild(
        server.kernel.stream(runsWatch, { runId: 'run-1' }).pipe(
          Stream.filter(entry => entry.event._tag === 'Lifecycle' && entry.event.state === 'failed'),
          Stream.runHead,
        ),
      )
      const sql = yield* server.sql
      yield* sql`UPDATE runs SET owner = 'a-process-that-died', lease_until = 500 WHERE run_id = 'run-1'`
      // The boot pass finds the live lease and leaves the run to its recheck; that watch then stops (a later pass
      // failed), so no pass ever comes back for it.
      const report = yield* server.kernel.invoke(runsRecover, {})
      assert.deepStrictEqual(
        report.leased.map(lease => lease.runId),
        ['run-1'],
      )
      yield* TestClock.adjust('1 minute')
      yield* Fiber.join(settled)
      const run = yield* server.kernel.invoke(runsGet, { runId: 'run-1' })
      assert.strictEqual(run.state, 'failed')
      assert.include(run.reason ?? '', 'its process ended')
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})
