import { assert, describe, it } from '@effect/vitest'
import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsPlugin } from '@notrecode/runs'
import { runsGet, runsList, runsRecover, runsRetry, runsStart } from '@notrecode/runs/contracts'
import { StartedKind } from '@notrecode/runtime-contracts/started-kind'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { ShellJobs, toolsCorePlugin, Workspace } from '@notrecode/tools-core'
import { Effect, Fiber, FileSystem, Layer, Path, Schedule, Schema } from 'effect'
import type { TestFile } from '../src/contracts.ts'
import { TestsRunOutput, testsRun } from '../src/contracts.ts'
import { fleetEnroll, fleetPlugin } from '../src/index.ts'
import { runWorker } from '../src/worker.ts'
import { live, makeWorkspace } from './cluster.ts'
import { makeTestCoordinator } from '../src/testing.ts'

/** Refuses a run that does not say `tests.run` starts it: an agent would be asked a second time for the same thing. */
const startsAsPart = definePlugin({
  id: 'starts-as-part',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(runsStart).admit({
      name: 'says-so',
      guard: () => Effect.map(StartedKind.current, by => (by === 'tests.run' ? Verdict.allow : Verdict.deny('no operation starts this run'))),
    }),
  ]),
})

/**
 * One simulated coordinator lifetime: a new coordinator, kernel, runs journal connection on the same sqlite file, and
 * `workers` in-process workers. Closing its scope is the crash: the coordinator, its sessions and the drive all stop.
 */
const lifetime = Effect.fn('fleet durable lifetime')(function* (input: {
  readonly db: string
  readonly root: string
  readonly workers: number
  readonly prefix: string
}) {
  const coordinator = yield* makeTestCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000 })
  const services = yield* Layer.build(Layer.mergeAll(SqlitePlatform.node({ filename: input.db }), Workspace.layer(input.root), ShellJobs.layer))
  const kernel = yield* makeKernel([toolsCorePlugin(), fleetPlugin({ coordinator }), runsPlugin({ lease: 2_000, heartbeat: 500 }), startsAsPart]).pipe(
    Effect.provideContext(services),
  )
  const enrollment = yield* kernel.invoke(fleetEnroll, {})
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const homes = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-fleet-durable-' })
  yield* Effect.forEach(
    Array.from({ length: input.workers }, (_, index) => `${input.prefix}-${index + 1}`),
    workerId =>
      Effect.forkScoped(
        Effect.scoped(runWorker({ url: enrollment.url, token: enrollment.token, workerId, homeDirectory: path.join(homes, workerId), slots: 1 })),
      ),
    { discard: true },
  )
  yield* coordinator.awaitWorkers(input.workers)

  return { kernel, coordinator }
})

/**
 * One lifetime that dies right after a shard committed: the run is left `running` in the journal, with its committed
 * activities as the only receipt of what it already did.
 */
const crashAfterFirstShard = (input: { readonly db: string; readonly root: string; readonly files: ReadonlyArray<TestFile> }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { kernel } = yield* lifetime({ db: input.db, root: input.root, workers: 2, prefix: 'worker' })
      const running = yield* Effect.forkChild(kernel.invoke(testsRun, { workspace: input.root, files: input.files, localSlots: 1, placement: 'remote' }))
      const detail = yield* kernel.invoke(runsList, { kind: 'tests.run' }).pipe(
        Effect.flatMap(runs => (runs[0] === undefined ? Effect.succeed(undefined) : kernel.invoke(runsGet, { runId: runs[0].runId }))),
        Effect.repeat({
          until: found => (found?.activities ?? []).some(each => each.name.startsWith('shard:')),
          schedule: Schedule.spaced('20 millis'),
        }),
      )
      yield* Fiber.interrupt(running)

      return { runId: detail?.runId ?? '', activities: detail?.activities ?? [] }
    }),
  )

describe('a durable tests.run (runs plugin loaded)', () => {
  it.live(
    'survives a coordinator restart: runs.recover resumes it, a finished shard is not run again and an unfinished one moves to a connected worker (L10)',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const { root, files } = yield* makeWorkspace([
            { name: 'quick', ms: 20 },
            { name: 'slow', ms: 1_000 },
          ])
          const db = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-fleet-db-' }), 'runs.sqlite')

          // Lifetime A: two workers take one shard each; it ends once the quick shard committed and the slow one still runs.
          const committedBeforeCrash = yield* crashAfterFirstShard({ db, root, files })
          assert.lengthOf(
            committedBeforeCrash.activities.filter(each => each.name.startsWith('shard:')),
            1,
            'only the quick shard committed before the crash',
          )

          // Lifetime B: a restarted coordinator whose only worker is a new one; boot recovery resumes the run from its journal.
          const { kernel } = yield* lifetime({ db, root, workers: 1, prefix: 'replacement' })
          const recovery = yield* kernel.invoke(runsRecover, {})
          assert.deepStrictEqual(
            recovery.resumed.map(run => run.runId),
            [committedBeforeCrash.runId],
          )
          const detail = yield* kernel.invoke(runsGet, { runId: committedBeforeCrash.runId })
          assert.strictEqual(detail.state, 'completed')
          const output = yield* Schema.decodeUnknownEffect(Schema.toCodecJson(TestsRunOutput))(detail.output)
          const ranOn = Object.fromEntries(output.results.map(result => [result.path, result.ranOn]))
          assert.match(ranOn['tests/quick.test.mjs'] ?? '', /^worker-/u, 'the committed shard is replayed from the journal, not run here again')
          assert.strictEqual(ranOn['tests/slow.test.mjs'], 'replacement-1', 'the unfinished shard is re-planned onto the connected worker, not run here')
          assert.isTrue(output.results.every(result => result.exitCode === 0))
        }),
      ),
    // Two kernel lifetimes on one sqlite file, two real workers, and the slow test file (1 s of CPU) run in the second.
    20_000,
  )

  it.live(
    'rejects changed input after snapshot cache loss: a resumed shard refuses a workspace that drifted from its journaled snapshot (R11)',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const { root, files } = yield* makeWorkspace([
            { name: 'quick', ms: 20 },
            { name: 'slow', ms: 1_000 },
          ])
          const db = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-fleet-db-' }), 'runs.sqlite')

          const committedBeforeCrash = yield* crashAfterFirstShard({ db, root, files })

          // A sentinel input the run never executes changes after its plan was journaled, so the plan's snapshot id no
          // longer describes this workspace; the new coordinator holds no cached snapshot to notice it with.
          const sentinel = path.join(root, 'src', 'data.json')
          const original = yield* fs.readFileString(sentinel)
          const drifted = original.replace('"row-0"', '"drift-0"')
          assert.notStrictEqual(drifted, original, 'the sentinel input really changed')
          yield* fs.writeFileString(sentinel, drifted)

          const { kernel, coordinator } = yield* lifetime({ db, root, workers: 1, prefix: 'replacement' })
          yield* kernel.invoke(runsRecover, {})

          const refused = yield* kernel.invoke(runsGet, { runId: committedBeforeCrash.runId })
          assert.strictEqual(refused.state, 'failed')
          assert.match(refused.reason ?? '', /changed since this run planned snapshot|names no snapshot/u, 'the failure names the drift')
          assert.deepStrictEqual(refused.activities, committedBeforeCrash.activities, 'no shard started and the committed receipt is unchanged')
          const replacement = (yield* coordinator.liveWorkers).find(worker => worker.id === 'replacement-1')
          assert.strictEqual(replacement?.cachedBlobs.size ?? 0, 0, 'the drifted snapshot never reached a worker')

          // Restored to the bytes it planned, the same run continues: only the unfinished shard runs, on the new worker.
          yield* fs.writeFileString(sentinel, original)
          const retried = yield* kernel.invoke(runsRetry, { runId: committedBeforeCrash.runId })
          assert.strictEqual(retried.state, 'completed')
          const detail = yield* kernel.invoke(runsGet, { runId: committedBeforeCrash.runId })
          const output = yield* Schema.decodeUnknownEffect(Schema.toCodecJson(TestsRunOutput))(detail.output)
          const ranOn = Object.fromEntries(output.results.map(result => [result.path, result.ranOn]))
          assert.match(ranOn['tests/quick.test.mjs'] ?? '', /^worker-/u, 'the committed shard is still replayed from the journal')
          assert.strictEqual(ranOn['tests/slow.test.mjs'], 'replacement-1', 'only the unfinished shard runs, on the connected worker')
          assert.isTrue(output.results.every(result => result.exitCode === 0))
        }),
      ),
    // Two lifetimes, two real workers, one refused recovery and the slow test file (1 s of CPU) run once in the retry.
    20_000,
  )
})
