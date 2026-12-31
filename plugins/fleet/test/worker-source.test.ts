import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { type SourceEvent, triggersPlugin, triggersSource } from '@notrecode/triggers'
import { Effect, Layer, Ref, Schema, Stream } from 'effect'
import { fleetWorkers, type WorkerSummary } from '../src/contracts.ts'
import { fleetWorkerSource } from '../src/worker-source.ts'

/** A fresh SQLite file per test, from a temp directory the scope removes. */
const database = temporaryDatabase('notrecode.sqlite')

/** One worker as `fleet.workers` answers it; a test varies only what the source reads (its id, labels, draining). */
const worker = (id: string, overrides: Partial<WorkerSummary> = {}): WorkerSummary => ({
  id,
  cpus: 4,
  slots: 1,
  tools: ['node'],
  platform: 'linux',
  arch: 'x64',
  cachedBlobs: 0,
  labels: [],
  outstanding: 0,
  draining: false,
  freeDiskBytes: null,
  freeMemoryBytes: null,
  ...overrides,
})

/**
 * A stand-in for the fleet coordinator: `fleet.workers` answers the next snapshot of the list per call, so a poll reads
 * what a test wrote for that round and the source needs no clock of its own.
 */
const fixturePlugin = (rounds: ReadonlyArray<ReadonlyArray<WorkerSummary>>) =>
  definePlugin({
    id: 'fleet-worker-fixture',
    version: '1.0.0',
    operations: [fleetWorkers],
    setup: Effect.gen(function* () {
      const calls = yield* Ref.make(0)

      return [
        ...fleetWorkerSource,
        contribute(fleetWorkers).impl({
          name: 'fixture',
          run: () =>
            Effect.gen(function* () {
              const round = yield* Ref.getAndUpdate(calls, count => count + 1)

              return rounds[Math.min(round, rounds.length - 1)] ?? []
            }),
        }),
      ]
    }),
  })

/** Pulls the events a `fleet.worker` source emits, dropping the checkpoints, up to `take` of them. */
const collect = (kernel: KernelShape, config: typeof Schema.Json.Type, take: number): Effect.Effect<ReadonlyArray<SourceEvent>> =>
  kernel.stream(triggersSource, { triggerId: 'probe', type: 'fleet.worker', config, cursor: null, createdAt: 0 }).pipe(
    Stream.filter(event => event.checkpoint !== true),
    Stream.take(take),
    Stream.runCollect,
    Effect.map(events => [...events]),
    Effect.orDie,
  )

const summaries = (events: ReadonlyArray<SourceEvent>) => events.map(event => event.summary)

const withSource = <A, E>(rounds: ReadonlyArray<ReadonlyArray<WorkerSummary>>, body: (kernel: KernelShape) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const kernel = yield* makeKernel([triggersPlugin({ reconcileInterval: '1 day', restartDelay: '1 day' }), fixturePlugin(rounds)])
    return yield* body(kernel)
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database)))

describe('fleet.worker source', () => {
  it.live('a fleet.worker source reports joins and departures', () =>
    withSource([[worker('w1')], [worker('w1'), worker('w2')], [worker('w1'), worker('w2')], [worker('w2')], [worker('w2')]], kernel =>
      Effect.map(collect(kernel, { everyMs: 10 }, 2), events =>
        assert.deepStrictEqual(
          summaries(events),
          ['worker w2 joined', 'worker w1 left'],
          'the first round only records who is live, then each change fires once',
        ),
      ),
    ),
  )

  it.live('on: [left] lets a join pass quietly', () =>
    withSource([[worker('w1')], [worker('w1'), worker('w2')], [worker('w2')]], kernel =>
      Effect.map(collect(kernel, { on: ['left'], everyMs: 10 }, 1), events =>
        assert.deepStrictEqual(summaries(events), ['worker w1 left'], 'the join is filtered out, so the departure is the first event'),
      ),
    ),
  )

  it.live('a worker that drains counts as left', () =>
    withSource([[worker('w1')], [worker('w1', { draining: true })]], kernel =>
      Effect.map(collect(kernel, { everyMs: 10 }, 1), events =>
        assert.deepStrictEqual(summaries(events), ['worker w1 left'], 'a draining worker receives nothing new, so it left'),
      ),
    ),
  )
})
