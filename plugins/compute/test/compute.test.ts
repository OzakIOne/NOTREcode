import { assert, describe, it } from '@effect/vitest'
import { fleetEnroll, fleetRun, fleetWorkers, runWorker } from '@notrecode/fleet'
import { fleetHosts } from '@notrecode/fleet/contracts'
import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { StartedKind } from '@notrecode/runtime-contracts/started-kind'
import { usageReport } from '@notrecode/runtime-contracts/usage'
import { runsGet, runsRecover, runsStart } from '@notrecode/runs'
import { Deferred, Effect, Exit, Fiber, FileSystem, Path, Ref } from 'effect'
import { TestClock } from 'effect/testing'
import {
  ComputeFailure,
  computeAdapterCreate,
  computeAdapterProbe,
  computeAdapterStart,
  computeGet,
  computeList,
  computeProviders,
  computeProvision,
  computeRelease,
} from '../src/contracts.ts'
import { boot, coordinator, platformLayer, ratePerHour, scratch } from './harness.ts'

const live = <A, E, R>(body: Effect.Effect<A, E, R>) => Effect.scoped(body).pipe(Effect.provide(platformLayer))

/** Counts `compute.adapter.create` calls and remembers every enrollment token the fleet issued. */
const observer = (seen: { readonly creates: Ref.Ref<number>; readonly tokens: Ref.Ref<ReadonlyArray<string>> }) =>
  definePlugin({
    id: 'observer',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(computeAdapterCreate).observe({
        name: 'count',
        tap: event => (event._tag === 'Started' ? Ref.update(seen.creates, count => count + 1) : Effect.void),
      }),
      contribute(fleetEnroll).observe({
        name: 'tokens',
        tap: event => (event._tag === 'Succeeded' ? Ref.update(seen.tokens, tokens => [...tokens, event.output.token]) : Effect.void),
      }),
    ]),
  })

/** Refuses a run that does not say `compute.provision` starts it: an agent would be asked a second time for the same thing. */
const startsAsPart = definePlugin({
  id: 'starts-as-part',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(runsStart).admit({
      name: 'says-so',
      guard: () => Effect.map(StartedKind.current, by => (by === 'compute.provision' ? Verdict.allow : Verdict.deny('no operation starts this run'))),
    }),
  ]),
})

/** Shell builtins only: a PATH lookup of `cat` costs seconds on a Nix machine. */
const readHello = 'IFS= read -r line < hello.txt; printf "%s\n" "$line"'

const makeSeen = Effect.all({ creates: Ref.make(0), tokens: Ref.make<ReadonlyArray<string>>([]) })

describe('compute', () => {
  it.live(
    'local provider end to end: provision → enroll → fleet.run on it by label → release, cost recorded',
    () =>
      live(
        Effect.gen(function* () {
          const dir = yield* scratch
          const seen = yield* makeSeen
          const kernel = yield* boot({ dir, coordinator: yield* coordinator, extra: [observer(seen), startsAsPart] })
          const providers = yield* kernel.invoke(computeProviders, {})
          assert.deepStrictEqual(
            providers.map(provider => [provider.provider, provider.configured]),
            [['local', true]],
          )

          const machine = yield* kernel.invoke(computeProvision, { provider: 'local', machineId: 'm1', spec: { labels: ['gpu'], cpu: 2 } })
          assert.strictEqual(machine.state, 'ready')
          assert.strictEqual(machine.workerId, 'm1')
          assert.strictEqual(machine.runId, 'compute-provision-m1')
          const worker = (yield* kernel.invoke(fleetWorkers, {})).find(candidate => candidate.id === 'm1')
          assert.deepStrictEqual([worker?.labels, worker?.slots], [['gpu'], 2])

          // `fleet.run` snapshots the workspace it names: without one a bare command ships an empty snapshot, and a
          // worker would read it in a directory that holds no file.
          const ran = yield* kernel.invoke(fleetRun, { command: readHello, labels: ['gpu'], workspace: dir.workspace })
          assert.deepStrictEqual([ran.placement.reason, ran.placement.workerId, ran.result.ranOn], ['auto-picked-worker', 'm1', 'm1'])
          assert.strictEqual(ran.result.stdout, 'hello from the workspace\n')

          // Provisioning the same id again is idempotent: the same machine, no second create.
          const again = yield* kernel.invoke(computeProvision, { provider: 'local', machineId: 'm1' })
          assert.strictEqual(again.id, 'm1')
          assert.strictEqual(yield* Ref.get(seen.creates), 1)

          const released = yield* kernel.invoke(computeRelease, { machineId: 'm1', confirm: true })
          assert.strictEqual(released.state, 'released')
          assert.strictEqual(released.reason, 'released on request')
          assert.isFalse((yield* kernel.invoke(fleetWorkers, {})).some(candidate => candidate.id === 'm1'))
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          assert.isFalse(yield* fs.exists(path.join(dir.homes, 'm1')))
          const usage = yield* kernel.invoke(usageReport, { groupBy: 'model' })
          assert.deepStrictEqual(
            usage.groups.map(group => [group.key, group.calls, group.costMicros]),
            [['local', 1, released.costMicros]],
          )
          assert.strictEqual((yield* kernel.invoke(computeRelease, { machineId: 'm1', confirm: true })).state, 'released')
          assert.strictEqual((yield* kernel.invoke(runsGet, { runId: 'compute-provision-m1' })).state, 'completed')
          assert.deepStrictEqual(
            (yield* kernel.invoke(computeList, {})).map(entry => [entry.id, entry.state]),
            [['m1', 'released']],
          )
        }),
      ),
    // 4 s: one real WebSocket worker joins and runs a shell command; the kernel boots runs, compute and sqlite.
    4_000,
  )

  it.live('the enrollment token is one-time, bound to the machine id, and never stored', () =>
    live(
      Effect.gen(function* () {
        const dir = yield* scratch
        const seen = yield* makeSeen
        const fleet = yield* coordinator
        const kernel = yield* boot({ dir, coordinator: fleet, extra: [observer(seen)] })
        yield* kernel.invoke(computeProvision, { provider: 'local', machineId: 'm2' })
        const tokens = yield* Ref.get(seen.tokens)
        assert.strictEqual(tokens.length, 1)
        const token = tokens[0] ?? ''
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const join = (workerId: string) =>
          Effect.exit(Effect.scoped(runWorker({ url: fleet.url, token, workerId, homeDirectory: path.join(dir.root, `intruder-${workerId}`) })))
        // Spent by the machine's join: replaying it fails, under the machine's id or any other.
        const replay = yield* join('m2')
        const other = yield* join('intruder')
        assert.isTrue(Exit.isFailure(replay) && String(replay.cause).includes('unknown or expired'), String(replay))
        assert.isTrue(Exit.isFailure(other) && String(other.cause).includes('enrollment token unknown or expired'), String(other))
        // Neither the machines table nor the runs journal holds it.
        const database = yield* fs.readFile(dir.db)
        assert.isFalse(new TextDecoder().decode(database).includes(token))
        yield* kernel.invoke(computeRelease, { machineId: 'm2', confirm: true })
      }),
    ),
  )

  it.live(
    'a crash mid-provision resumes from the journal: the machine is not created twice and joins on recovery',
    () =>
      live(
        Effect.gen(function* () {
          const dir = yield* scratch
          const fleet = yield* coordinator
          const seen = yield* makeSeen
          const paused = yield* Deferred.make<void>()
          const armed = yield* Ref.make(true)
          // Lifetime A dies while the worker is being started: the create step committed, the enroll step did not. Both
          // lifetimes load the same plugins (a restart does), so the run's pinned plan still matches; it fires once.
          const crashPoint = definePlugin({
            id: 'crash-point',
            version: '1.0.0',
            setup: Effect.succeed([
              contribute(computeAdapterStart).around({
                name: 'hang',
                band: 'outermost',
                wrap: next => input =>
                  Effect.flatMap(Ref.getAndSet(armed, false), fire => (fire ? Effect.andThen(Deferred.succeed(paused, undefined), Effect.never) : next(input))),
              }),
            ]),
          })
          yield* Effect.scoped(
            Effect.gen(function* () {
              const kernel = yield* boot({ dir, coordinator: fleet, extra: [observer(seen), crashPoint] })
              const provisioning = yield* Effect.forkChild(kernel.invoke(computeProvision, { provider: 'local', machineId: 'm3' }))
              yield* Deferred.await(paused)
              yield* Fiber.interrupt(provisioning)
              assert.strictEqual((yield* kernel.invoke(computeGet, { machineId: 'm3' })).state, 'enrolling')
            }),
          )
          // Lifetime B: boot recovery (what the runtime forks at start) drives the stranded run on.
          const kernel = yield* boot({ dir, coordinator: fleet, extra: [observer(seen), crashPoint] })
          const recovery = yield* kernel.invoke(runsRecover, {})
          assert.deepStrictEqual(
            recovery.resumed.map(run => run.runId),
            ['compute-provision-m3'],
          )
          const machine = yield* kernel.invoke(computeGet, { machineId: 'm3' })
          assert.deepStrictEqual([machine.state, machine.workerId], ['ready', 'm3'])
          assert.strictEqual(yield* Ref.get(seen.creates), 1)
          assert.strictEqual((yield* Ref.get(seen.tokens)).length, 2)
          yield* kernel.invoke(computeRelease, { machineId: 'm3', confirm: true })
        }),
      ),
    // 4 s: two kernel lifetimes on one sqlite file, and a real worker join in the second.
    4_000,
  )

  it.effect('a ready machine with no work is released after its idle TTL (TestClock), and its cost is the time it lived', () =>
    live(
      Effect.gen(function* () {
        const dir = yield* scratch
        const released = yield* Deferred.make<string>()
        const watcher = definePlugin({
          id: 'release-watcher',
          version: '1.0.0',
          setup: Effect.succeed([
            contribute(computeRelease).observe({
              name: 'released',
              tap: event => (event._tag === 'Succeeded' ? Effect.asVoid(Deferred.succeed(released, event.output.reason ?? '')) : Effect.void),
            }),
          ]),
        })
        const kernel = yield* boot({ dir, coordinator: yield* coordinator, compute: { idleCheckMs: 10_000 }, extra: [watcher] })
        const machine = yield* kernel.invoke(computeProvision, { provider: 'local', machineId: 'm4', spec: { idleTtlMs: 60_000 } })
        assert.strictEqual(machine.readyAt, 0)
        yield* TestClock.adjust('50 seconds')
        assert.isFalse(yield* Deferred.isDone(released))
        yield* TestClock.adjust('10 seconds')
        assert.strictEqual(yield* Deferred.await(released), 'idle for 60000 ms (TTL 60000 ms)')
        const after = yield* kernel.invoke(computeGet, { machineId: 'm4' })
        assert.deepStrictEqual([after.state, after.releasedAt], ['released', 60_000])
        // One dollar per hour for 60 s, rounded up to whole micro-dollars.
        assert.strictEqual(after.costMicros, Math.ceil((ratePerHour * 60_000) / 3_600_000))
      }),
    ),
  )

  it.live(
    'fleet.run --labels provisions a matching worker on demand when the policy allows it, and refuses when it is off',
    () =>
      live(
        Effect.gen(function* () {
          const fleet = yield* coordinator
          const off = yield* boot({ dir: yield* scratch, coordinator: fleet })
          const refused = yield* Effect.flip(off.invoke(fleetRun, { command: 'true', labels: ['gpu'] }))
          assert.strictEqual(refused._tag, 'PlacementFailed')
          assert.include(refused.message, 'on-demand provisioning is off')
          assert.lengthOf(yield* off.invoke(computeList, {}), 0)

          const dir = yield* scratch
          const on = yield* boot({
            dir,
            coordinator: fleet,
            compute: { onDemand: { enabled: true, provider: 'local', spec: { labels: ['spot'] } } },
          })
          const ran = yield* on.invoke(fleetRun, { command: readHello, labels: ['gpu'], workspace: dir.workspace })
          assert.strictEqual(ran.placement.reason, 'provisioned-worker')
          const machines = yield* on.invoke(computeList, {})
          assert.lengthOf(machines, 1)
          const machine = machines[0]
          assert.deepStrictEqual([machine?.state, machine?.spec.labels, ran.result.ranOn], ['ready', ['spot', 'gpu'], machine?.id])
          assert.strictEqual(ran.result.stdout, 'hello from the workspace\n')
          // The next labelled run reuses it instead of provisioning again.
          const second = yield* on.invoke(fleetRun, { command: 'true', labels: ['gpu'] })
          assert.deepStrictEqual([second.placement.reason, second.placement.workerId], ['auto-picked-worker', machine?.id])
          assert.lengthOf(yield* on.invoke(computeList, {}), 1)
          yield* on.invoke(computeRelease, { machineId: machine?.id ?? '', confirm: true })
        }),
      ),
    // 4 s: two kernels and a real worker join.
    4_000,
  )

  it.live('an unknown provider fails with the known ones and a hint', () =>
    live(
      Effect.gen(function* () {
        const kernel = yield* boot({ dir: yield* scratch, coordinator: yield* coordinator })
        const error = yield* Effect.flip(kernel.invoke(computeProvision, { provider: 'nowhere' }))
        assert.strictEqual(error._tag, 'ComputeProviderUnknown')
        assert.deepStrictEqual(error._tag === 'ComputeProviderUnknown' ? error.known : [], ['local'])
      }),
    ),
  )

  it.live('a provisioning whose worker cannot start fails with a hint, and the created machine is destroyed', () =>
    live(
      Effect.gen(function* () {
        const dir = yield* scratch
        const seen = yield* makeSeen
        const broken = definePlugin({
          id: 'broken-start',
          version: '1.0.0',
          setup: Effect.succeed([
            contribute(computeAdapterStart).around({
              name: 'refuse',
              band: 'outermost',
              wrap: () => () => Effect.fail(new ComputeFailure({ message: 'the image has no worker', hint: 'use another image' })),
            }),
          ]),
        })
        const kernel = yield* boot({ dir, coordinator: yield* coordinator, extra: [observer(seen), broken] })
        const error = yield* Effect.flip(kernel.invoke(computeProvision, { provider: 'local', machineId: 'm5' }))
        assert.strictEqual(error._tag, 'ComputeFailure')
        assert.include(error._tag === 'ComputeFailure' ? error.hint : '', 'notre runs timeline compute-provision-m5')
        const machine = yield* kernel.invoke(computeGet, { machineId: 'm5' })
        assert.strictEqual(machine.state, 'failed')
        assert.include(machine.reason ?? '', 'the image has no worker')
        assert.strictEqual(yield* Ref.get(seen.creates), 1)
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        assert.isFalse(yield* fs.exists(path.join(dir.homes, 'm5')), 'the compensation removed the machine directory')
      }),
    ),
  )

  it.live(
    'after a crash mid-provision, releasing the stranded machine cancels its run and cleans it up instead of resuming',
    () =>
      live(
        Effect.gen(function* () {
          const dir = yield* scratch
          const fleet = yield* coordinator
          const seen = yield* makeSeen
          const paused = yield* Deferred.make<void>()
          const crashPoint = definePlugin({
            id: 'crash-point',
            version: '1.0.0',
            setup: Effect.succeed([
              contribute(computeAdapterStart).around({
                name: 'hang',
                band: 'outermost',
                wrap: () => () => Effect.andThen(Deferred.succeed(paused, undefined), Effect.never),
              }),
            ]),
          })
          yield* Effect.scoped(
            Effect.gen(function* () {
              const kernel = yield* boot({ dir, coordinator: fleet, extra: [observer(seen), crashPoint] })
              const provisioning = yield* Effect.forkChild(kernel.invoke(computeProvision, { provider: 'local', machineId: 'm6' }))
              yield* Deferred.await(paused)
              yield* Fiber.interrupt(provisioning)
            }),
          )
          const kernel = yield* boot({ dir, coordinator: fleet, extra: [observer(seen), crashPoint] })
          const released = yield* kernel.invoke(computeRelease, { machineId: 'm6', confirm: true, reason: 'abandoned after a crash' })
          assert.deepStrictEqual([released.state, released.reason], ['released', 'abandoned after a crash'])
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          assert.isFalse(yield* fs.exists(path.join(dir.homes, 'm6')))
          // The release cancelled the stranded run; recovery finds nothing to resume and provisions nothing again.
          yield* kernel.invoke(runsRecover, {})
          assert.strictEqual((yield* kernel.invoke(runsGet, { runId: 'compute-provision-m6' })).state, 'cancelled')
          assert.strictEqual((yield* kernel.invoke(computeGet, { machineId: 'm6' })).state, 'released')
          assert.lengthOf(yield* kernel.invoke(fleetWorkers, {}), 0)
          assert.strictEqual(yield* Ref.get(seen.creates), 1)
        }),
      ),
    // 4 s: two kernel lifetimes on one sqlite file.
    4_000,
  )

  it.effect('a machine that stops answering the health probe turns unhealthy, takes no new work, and returns to ready when it answers', () =>
    live(
      Effect.gen(function* () {
        const dir = yield* scratch
        const answers = yield* Ref.make(true)
        // The local adapter has no probe of its own: this fixture answers the adapter seam and advertises the capability.
        const fakeProbe = definePlugin({
          id: 'zz-fixture-probe',
          version: '1.0.0',
          setup: Effect.succeed([
            contribute(computeAdapterProbe).impl({
              name: 'fixture',
              match: { keys: ['local'] },
              run: () =>
                Effect.flatMap(Ref.get(answers), ok =>
                  ok ? Effect.succeed({}) : Effect.fail(new ComputeFailure({ message: 'the machine did not answer', hint: 'retry the probe' })),
                ),
            }),
            contribute(computeProviders).finalize({
              name: 'probe-capable',
              before: ['compute-in-process/provider-local'],
              map: providers =>
                Effect.succeed(
                  providers.map(provider =>
                    provider.provider === 'local' ? { ...provider, capabilities: [...(provider.capabilities ?? []), 'probe' as const] } : provider,
                  ),
                ),
            }),
          ]),
        })
        const kernel = yield* boot({
          dir,
          coordinator: yield* coordinator,
          compute: { healthCheckMs: 10_000, healthMisses: 2 },
          extra: [fakeProbe],
        })
        const machine = yield* kernel.invoke(computeProvision, { provider: 'local', machineId: 'm7', spec: { labels: ['gpu'], idleTtlMs: 3_600_000 } })
        assert.strictEqual(machine.state, 'ready')

        // One missed probe: still ready, still handed work.
        yield* Ref.set(answers, false)
        yield* TestClock.adjust('10 seconds')
        assert.strictEqual((yield* kernel.invoke(computeGet, { machineId: 'm7' })).state, 'ready')

        // N misses: unhealthy, and its fleet host paused so placement offers it no new work.
        yield* TestClock.adjust('10 seconds')
        const unhealthy = yield* kernel.invoke(computeGet, { machineId: 'm7' })
        assert.deepStrictEqual([unhealthy.state, unhealthy.reason], ['unhealthy', 'health probe missed 2 times in a row'])
        assert.isTrue((yield* kernel.invoke(fleetHosts, {})).hosts.find(host => host.id === 'm7')?.paused, 'the unhealthy worker is paused')
        const refused = yield* Effect.flip(kernel.invoke(fleetRun, { command: 'true', labels: ['gpu'] }))
        assert.strictEqual(refused._tag, 'PlacementFailed')

        // An answer brings it back to ready and resumes its host.
        yield* Ref.set(answers, true)
        yield* TestClock.adjust('10 seconds')
        const healthy = yield* kernel.invoke(computeGet, { machineId: 'm7' })
        assert.deepStrictEqual([healthy.state, healthy.reason], ['ready', null])
        assert.isFalse((yield* kernel.invoke(fleetHosts, {})).hosts.find(host => host.id === 'm7')?.paused ?? true)
        const ran = yield* kernel.invoke(fleetRun, { command: readHello, labels: ['gpu'], workspace: dir.workspace })
        assert.deepStrictEqual([ran.placement.reason, ran.placement.workerId], ['auto-picked-worker', 'm7'])
        yield* kernel.invoke(computeRelease, { machineId: 'm7', confirm: true })
      }),
    ),
  )
})
