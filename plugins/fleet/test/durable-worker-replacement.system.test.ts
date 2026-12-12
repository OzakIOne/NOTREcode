import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { runsPlugin } from '@maocode/runs'
import { runsGet, runsList, runsRecover } from '@maocode/runs/contracts'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import { ConfigProvider, Effect, Fiber, FileSystem, Layer, Path, PubSub, Schedule, Schema, Stream } from 'effect'
import { ChildProcess } from 'effect/process'
import { type TestFile, TestsRunOutput, testsRun } from '../src/contracts.ts'
import type { CoordinatorEvent } from '../src/coordinator.ts'
import { fleetEnroll, fleetPlugin } from '../src/index.ts'
import { expectedOutput, type FixtureTest, live, makeWorkspace, testPath, waitForEmptyRunDirectories } from './cluster.ts'
import { makeTestCoordinator } from '../src/testing.ts'

/**
 * The opt-in recovery lane: with `NOTRECODE_FLEET_RECOVER_READONLY_TESTS=1`, a durable `tests.run` whose synced workers all
 * disappear waits for an eligible replacement instead of running the leftovers here. Read-only, scratch-only test
 * commands only: a shard that never committed is scratch work, a committed one is replayed from the journal.
 *
 * The plan packs the longest file first, so `committed` (the more expensive one to plan) takes shard 0 and `pending`
 * takes shard 1; one shard runs at a time on a worker, so a dispatch of shard 1 means shard 0 committed.
 */
const tests: ReadonlyArray<FixtureTest> = [
  { name: 'committed', ms: 1_000, historicalMs: 2_000 },
  { name: 'pending', ms: 1_500, historicalMs: 1_000 },
]

const committedFile = 'tests/committed.test.mjs'
const pendingFile = 'tests/pending.test.mjs'

/**
 * The lane's two settings, provided to the effect a test runs: this process's own environment is never mutated, so each
 * test's budget is its own and nothing has to be restored afterwards.
 */
const recoverLane = (waitMs: number) =>
  Effect.provideService(
    ConfigProvider.ConfigProvider,
    ConfigProvider.fromEnvRecord({
      ...globalThis.process.env,
      NOTRECODE_FLEET_RECOVER_READONLY_TESTS: '1',
      NOTRECODE_FLEET_RECOVER_WAIT_MS: String(waitMs),
    }),
  )

const firstEvent = <T extends CoordinatorEvent['_tag']>(
  subscription: PubSub.Subscription<CoordinatorEvent>,
  tag: T,
  where: (event: Extract<CoordinatorEvent, { _tag: T }>) => boolean,
) =>
  Stream.fromSubscription(subscription).pipe(
    Stream.filter((event): event is Extract<CoordinatorEvent, { _tag: T }> => event._tag === tag),
    Stream.filter(where),
    Stream.runHead,
  )

/** One coordinator lifetime with the runs journal, a workspace and real worker OS processes (a `kill -9` is the claim). */
const startLane = Effect.fn('fleet late-worker lane')(function* (input: { readonly db: string; readonly root: string }) {
  const coordinator = yield* makeTestCoordinator({ leaseTtlMs: 400, heartbeatMs: 50 })
  const services = yield* Layer.build(Layer.mergeAll(SqlitePlatform.node({ filename: input.db }), Workspace.layer(input.root), ShellJobs.layer))
  const kernel = yield* makeKernel([toolsCorePlugin(), fleetPlugin({ coordinator }), runsPlugin({ lease: 500, heartbeat: 100 })]).pipe(
    Effect.provideContext(services),
  )
  const enrollment = yield* kernel.invoke(fleetEnroll, {})
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const homes = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-fleet-late-worker-' })
  const workerMain = yield* path.fromFileUrl(new URL('../src/worker-main.ts', import.meta.url))
  /**
   * `worker-main.ts` as its own OS process: the slots decide how many shards the plan makes, and the scope ends it with
   * SIGTERM. A `SIGKILL` takes the whole process group, so the fixture's `node` child dies with it.
   */
  const spawn = Effect.fn('fleet late-worker spawn')(function* (worker: { readonly workerId: string; readonly slots: number }) {
    const homeDirectory = path.join(homes, worker.workerId)
    const handle = yield* ChildProcess.make(
      globalThis.process.execPath,
      [workerMain, '--url', enrollment.url, '--id', worker.workerId, '--home', homeDirectory, '--slots', String(worker.slots)],
      { env: { NOTRECODE_ENROLLMENT_TOKEN: enrollment.token }, extendEnv: true, stdin: 'ignore', stdout: 'inherit', stderr: 'inherit' },
    )
    return {
      workerId: worker.workerId,
      home: homeDirectory,
      kill: (signal: ChildProcess.Signal) => Effect.ignore(handle.kill({ killSignal: signal })),
    }
  })
  return { coordinator, kernel, spawn }
})

type Lane = Effect.Success<ReturnType<typeof startLane>>
type LaneKernel = Lane['kernel']
type NamedActivity = { readonly name: string }

const onlyRun = (kernel: LaneKernel) => kernel.invoke(runsList, { kind: 'tests.run' })

/** The one `tests.run` of this workspace, waited for until `name` is committed. */
const waitedForShard = (kernel: LaneKernel, name: string) =>
  kernel.invoke(runsList, { kind: 'tests.run' }).pipe(
    Effect.flatMap(runs => kernel.invoke(runsGet, { runId: runs[0]?.runId ?? '' })),
    Effect.repeat({
      until: found => found.activities.some((each: NamedActivity) => each.name === name),
      schedule: Schedule.spaced('20 millis'),
    }),
  )

const activityNames = (detail: { readonly activities: ReadonlyArray<NamedActivity> }) => detail.activities.map(each => each.name)

const endings = (results: ReadonlyArray<{ readonly path: string; readonly exitCode: number; readonly output: string }>) =>
  results.map(result => `${result.path} ${result.exitCode} ${result.output}`)

const expectedEndings = Effect.forEach(
  [...tests].sort((left, right) => testPath(left).localeCompare(testPath(right))),
  test => Effect.map(expectedOutput(test), output => `${testPath(test)} 0 ${output}`),
)

const ranOnOf = (results: ReadonlyArray<{ readonly path: string; readonly ranOn: string }>) =>
  Object.fromEntries(results.map(result => [result.path, result.ranOn]))

const runInput = (root: string) => ({
  workspace: root,
  files: tests.map((test): TestFile => ({ path: testPath(test), historicalMs: test.historicalMs ?? test.ms })),
  localSlots: 1,
  placement: 'remote' as const,
})

/** A durable run over the two fixtures, killed once its second shard started and its first one committed. */
const runUntilSecondShard = Effect.fn('fleet late-worker kill')(function* (cluster: Lane, root: string) {
  const events = yield* PubSub.subscribe(cluster.coordinator.events)
  const running = yield* Effect.forkChild(cluster.kernel.invoke(testsRun, runInput(root)))
  yield* firstEvent(events, 'ShardDispatched', event => event.shard === 1)
  const committed = yield* waitedForShard(cluster.kernel, 'shard:0')
  const receipt = committed.activities.find((each: NamedActivity) => each.name === 'shard:0')
  assert.isDefined(receipt, 'the first shard committed before the worker was killed')
  return { events, running, committed, receipt }
})

describe('a durable tests.run whose synced workers all disappear', () => {
  it.live(
    'a late worker resumes a lost durable shard without rerunning the committed one',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const { root } = yield* makeWorkspace(tests)
          const db = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-fleet-late-db-' }), 'runs.sqlite')
          const cluster = yield* startLane({ db, root })
          // Two slots on one machine: the plan makes two shards, and the worker runs them one at a time.
          const victim = yield* cluster.spawn({ workerId: 'process-1', slots: 2 })
          yield* cluster.coordinator.awaitWorkers(1)

          const { events, running, receipt } = yield* runUntilSecondShard(cluster, root)
          yield* victim.kill('SIGKILL')
          yield* firstEvent(events, 'WorkerLost', event => event.workerId === 'process-1')

          // Only now is there a replacement: the run has to wait for it instead of running the leftover shard here.
          const late = yield* cluster.spawn({ workerId: 'process-2', slots: 1 })
          const run = yield* Fiber.join(running)

          assert.deepStrictEqual(endings(run.results), yield* expectedEndings)
          assert.deepStrictEqual(
            ranOnOf(run.results),
            { [committedFile]: 'process-1', [pendingFile]: 'process-2' },
            'the committed shard is replayed from the journal, the lost one resumes on the worker that joined late',
          )
          assert.strictEqual(run.rescheduledShards, 1)
          assert.strictEqual(run.ranLocallyAfterLoss, 0, 'the opt-in lane never runs a leftover shard here')

          const runs = yield* onlyRun(cluster.kernel)
          assert.lengthOf(runs, 1, 'the run resumed in place instead of being started again')
          const detail = yield* cluster.kernel.invoke(runsGet, { runId: runs[0]?.runId ?? '' })
          assert.strictEqual(detail.state, 'completed')
          assert.deepStrictEqual(activityNames(detail), ['plan', 'shard:0', 'shard:1'], 'each shard committed exactly once')
          const kept = detail.activities.find((each: NamedActivity) => each.name === 'shard:0')
          assert.strictEqual(kept?.committedAt, receipt?.committedAt, 'the committed shard keeps its original receipt')

          // The late sync is released like the first one: its run directory does not outlive the run.
          yield* waitForEmptyRunDirectories(path.join(late.home, 'runs'))
        }),
      ).pipe(recoverLane(10_000)),
    // Two worker OS processes (~0.5 s of Node boot each), a 400 ms lease and the two fixtures (1 s and 1.5 s).
    25_000,
  )

  it.live(
    'fails with a placement failure naming the next step when no replacement joins in time, and runs the leftover shard nowhere',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const { root } = yield* makeWorkspace(tests)
          const db = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-fleet-late-db-' }), 'runs.sqlite')
          const cluster = yield* startLane({ db, root })
          const victim = yield* cluster.spawn({ workerId: 'process-1', slots: 2 })
          yield* cluster.coordinator.awaitWorkers(1)

          const { events, running } = yield* runUntilSecondShard(cluster, root)
          yield* victim.kill('SIGKILL')
          yield* firstEvent(events, 'WorkerLost', event => event.workerId === 'process-1')

          const outcome = yield* Effect.result(Fiber.join(running))
          assert.strictEqual(outcome._tag, 'Failure')
          const error = outcome._tag === 'Failure' ? outcome.failure : undefined
          assert.strictEqual(error?._tag, 'PlacementFailed')
          assert.match(error?.message ?? '', /replacement|no eligible worker/u, 'the failure says why nothing ran')
          assert.match(error?.hint ?? '', /worker join|runs retry/u, 'the failure names the next step')

          const runs = yield* onlyRun(cluster.kernel)
          assert.lengthOf(runs, 1)
          // Whatever ran the leftover shard — here or on a worker — commits through the same step, so an uncommitted
          // `shard:1` is the proof that it ran nowhere.
          const detail = yield* cluster.kernel.invoke(runsGet, { runId: runs[0]?.runId ?? '' })
          assert.deepStrictEqual(activityNames(detail), ['plan', 'shard:0'], 'the pending shard was not executed here')
          assert.notStrictEqual(detail.state, 'completed')
        }),
      ).pipe(recoverLane(300)),
    // The same two-process boot and lease, plus the 300 ms the lane was told to wait.
    25_000,
  )

  it.live(
    'cancelling the wait releases its scope: the pending shard stays uncommitted and the next resume runs it exactly once',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const { root } = yield* makeWorkspace(tests)
          const db = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-fleet-late-db-' }), 'runs.sqlite')
          const cluster = yield* startLane({ db, root })
          const victim = yield* cluster.spawn({ workerId: 'process-1', slots: 2 })
          yield* cluster.coordinator.awaitWorkers(1)

          const { events, running } = yield* runUntilSecondShard(cluster, root)
          yield* victim.kill('SIGKILL')
          // The shard went back in the queue, so the run is in the lane, waiting for a worker that never joins.
          yield* firstEvent(events, 'ShardRescheduled', event => event.shard === 1)

          yield* Fiber.interrupt(running)
          const interrupted = yield* waitedForShard(cluster.kernel, 'shard:0')
          assert.deepStrictEqual(activityNames(interrupted), ['plan', 'shard:0'], 'nothing ran between the loss and the cancellation')

          // A worker joins only after the cancellation, so a wait left running could still have picked it up: the resumed
          // run runs the pending shard once, on it.
          yield* cluster.spawn({ workerId: 'process-2', slots: 1 })
          yield* cluster.coordinator.awaitWorkers(1)
          yield* cluster.kernel
            .invoke(runsRecover, {})
            .pipe(Effect.repeat({ until: report => report.resumed.length > 0, schedule: Schedule.spaced('50 millis') }), Effect.timeout('10 seconds'))
          const resumed = yield* cluster.kernel.invoke(runsGet, { runId: interrupted.runId })
          assert.strictEqual(resumed.state, 'completed')
          assert.deepStrictEqual(activityNames(resumed), ['plan', 'shard:0', 'shard:1'], 'the pending shard committed exactly once')
          const output = yield* Schema.decodeUnknownEffect(Schema.toCodecJson(TestsRunOutput))(resumed.output)
          assert.deepStrictEqual(ranOnOf(output.results), { [committedFile]: 'process-1', [pendingFile]: 'process-2' })
        }),
      ).pipe(recoverLane(10_000)),
    // Two worker OS processes, the lease, both fixtures, then the journal lease the resume waits for.
    30_000,
  )
})
