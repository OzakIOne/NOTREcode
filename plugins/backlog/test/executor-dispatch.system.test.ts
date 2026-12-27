import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation, type Invocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { type OrdersPreview, plansPreviewOrders } from '@notrecode/plans/contracts'
import { runsPlugin } from '@notrecode/runs'
import { runsGet } from '@notrecode/runs/contracts'
import { fleetWorkers, type WorkerSummary } from '@notrecode/fleet/contracts'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Deferred, Effect, Fiber, FileSystem, Layer, Path, Ref, type Scope } from 'effect'
import { type Item, type Link, type Readiness, BacklogFailure, backlogGet, backlogReady, backlogStart, type StartResult } from '../src/contracts.ts'
import { backlogDispatchOrder, type DispatchLane, type DispatchReport, executorDispatchContributions } from '../src/executor-dispatch.ts'

/**
 * One reviewed packet, one bounded tick. A timer and a person race the same first order; the dispatch dies between its
 * journaled intent and its receipt; the live evidence (readiness, disk, slots, drain, base) moves under the lane. In
 * every case the tick starts nothing it was not admitted for, and the intent stays auditable in its own durable run.
 *
 * The collaborators are fixtures at the seams the order names (`plans.previewOrders`, `backlog.ready/get/start`,
 * `fleet.workers`); the code under test — the packet checks, the fence, the journal, the reconciliation — is the real
 * implementation, on a real runs plugin and a real database.
 */

const owner: Invocation = { participant: { id: 'local', kind: 'human' }, scope: {}, correlationId: 'test' }
const peer: Invocation = { participant: { id: 'agent:alice', kind: 'agent' }, scope: {}, correlationId: 'test' }
const timer = (lane: string): Invocation => ({
  participant: { id: `automation:backlog-dispatch:${lane}`, kind: 'automation' },
  scope: {},
  correlationId: 'timer',
})

const base = '0f5a8c2b1d4e6f708192a3b4c5d6e7f8091a2b3c'
const digest = 'a'.repeat(64)

interface OrderInput {
  readonly key: string
  readonly itemId: string
}

/** The packet `plans.previewOrders` answers, as data the lane was approved against. */
const previewOf = (orders: ReadonlyArray<OrderInput>, overrides: { readonly base?: string; readonly digest?: string } = {}): OrdersPreview => ({
  version: 1,
  title: 'Batch M12 reviewed orders',
  landing: 'gm12-17-reviewed-dispatch-tick',
  base: overrides.base ?? base,
  count: orders.length,
  orders: orders.map(order => ({
    key: order.key,
    itemId: order.itemId,
    title: `Order ${order.key}`,
    own: [`plugins/${order.key}/src/file.ts`],
    instructions: `Do the work of ${order.key} and prove it with the focused checks it names.`,
    agent: 'vibe-linux',
    model: null,
    hostHint: null,
  })),
  digest: overrides.digest ?? digest,
})

/** The lane an owner approves: the same request, digest and base, and one binding per order. */
const laneOf = (orders: ReadonlyArray<OrderInput>, overrides: { readonly base?: string; readonly digest?: string } = {}): DispatchLane => {
  const requestOrders = orders.map(order => ({
    key: order.key,
    itemId: order.itemId,
    title: `Order ${order.key}`,
    own: [`plugins/${order.key}/src/file.ts`],
    instructions: `Do the work of ${order.key} and prove it with the focused checks it names.`,
    agent: 'vibe-linux',
  }))
  const [first, ...rest] = requestOrders
  if (first === undefined) throw new Error('a lane needs at least one order')
  return {
    lane: 'm12',
    request: {
      version: 1,
      title: 'Batch M12 reviewed orders',
      landing: 'gm12-17-reviewed-dispatch-tick',
      base: overrides.base ?? base,
      orders: [first, ...rest],
    },
    digest: overrides.digest ?? digest,
    base: overrides.base ?? base,
    project: '/work/notrecode',
    orders: orders.map(order => ({ key: order.key, execution: { workerId: 'w1', account: 'vibe-w1', model: 'deepseek-v4.1-flash' } })),
  }
}

const itemOf = (id: string, links: ReadonlyArray<Link> = []): Item => ({
  id,
  title: `Item ${id}`,
  body: '',
  status: 'todo',
  priority: 'none',
  tags: [],
  assignee: null,
  parent: null,
  project: null,
  attention: 'none',
  attentionNote: null,
  links: [...links],
  claim: null,
  external: null,
  budgetMicros: null,
  estimate: null,
  dueOn: null,
  rank: 0,
  revision: 1,
  createdBy: { id: 'local', kind: 'human' },
  createdAt: 1,
  updatedAt: 1,
})

const worker = (overrides: Partial<WorkerSummary> = {}): WorkerSummary => ({
  id: 'w1',
  cpus: 8,
  slots: 2,
  tools: ['node'],
  platform: 'linux',
  arch: 'x64',
  cachedBlobs: 0,
  labels: [],
  outstanding: 0,
  draining: false,
  freeDiskBytes: 50 * 1024 ** 3,
  freeMemoryBytes: 8 * 1024 ** 3,
  ...overrides,
})

/** What the seams answer, as state a case moves: the packet, readiness, the fleet, the links, and the start calls. */
interface Fixtures {
  readonly preview: Ref.Ref<OrdersPreview>
  readonly ready: Ref.Ref<ReadonlyArray<string>>
  readonly workers: Ref.Ref<ReadonlyArray<WorkerSummary>>
  readonly links: Ref.Ref<ReadonlyArray<Link>>
  readonly calls: Ref.Ref<ReadonlyArray<string>>
  readonly refusal: Ref.Ref<string | undefined>
  /** Set to hold every start until the case releases it: the intent is committed, the start is in flight. */
  readonly gate: Deferred.Deferred<void> | undefined
  /** Completes on the first start invocation, so a case can interrupt the dispatch after the start was called. */
  readonly startCalled: Deferred.Deferred<void>
}

const fixturePlugin = (fixtures: Fixtures) =>
  definePlugin({
    id: 'backlog-dispatch-fixtures',
    version: '0.0.0',
    operations: [plansPreviewOrders, backlogReady, backlogGet, backlogStart, fleetWorkers],
    setup: Effect.succeed([
      contribute(plansPreviewOrders).impl({ name: 'fixture', run: () => Ref.get(fixtures.preview) }),
      contribute(backlogReady).impl({
        name: 'fixture',
        run: request =>
          Ref.get(fixtures.ready).pipe(
            // The board answers every open item: a ready one carries no reason, an unready one names the rule.
            Effect.map(ids => {
              const reported = request.id === undefined ? ids : [request.id]
              return reported.map((id): Readiness => {
                const ready = ids.includes(id)
                return {
                  id,
                  title: id,
                  status: ready ? 'todo' : 'doing',
                  priority: 'none',
                  ready,
                  reasons: ready ? [] : [{ _tag: 'InProgress', status: 'doing' }],
                  dependsOn: [],
                  children: [],
                }
              })
            }),
          ),
      }),
      contribute(backlogGet).impl({
        name: 'fixture',
        run: request =>
          Ref.get(fixtures.links).pipe(
            Effect.map(links => ({
              item: itemOf(request.id, links),
              comments: [],
              activity: [],
              receipts: [],
              spent: { calls: 0, tokens: 0, costMicros: 0 },
              children: [],
            })),
          ),
      }),
      contribute(fleetWorkers).impl({ name: 'fixture', run: () => Ref.get(fixtures.workers) }),
      contribute(backlogStart).impl({
        name: 'fixture',
        run: request =>
          Effect.gen(function* () {
            yield* Ref.update(fixtures.calls, calls => [...calls, request.id])
            yield* Deferred.succeed(fixtures.startCalled, undefined)
            if (fixtures.gate !== undefined) yield* Deferred.await(fixtures.gate)
            const refused = yield* Ref.get(fixtures.refusal)
            if (refused !== undefined) return yield* Effect.fail(new BacklogFailure({ message: refused, hint: 'Fix the account, then retry the dispatch.' }))

            const result: StartResult = {
              item: itemOf(request.id),
              threadId: `thread-${request.id}`,
              runId: `run-${request.id}`,
              workspace: null,
              reviewMode: 'human',
            }
            return result
          }),
      }),
    ]),
  })

const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest, NodeCrypto.layerSecureRandom)

interface Harness {
  readonly kernel: KernelShape
  readonly fixtures: Fixtures
  readonly lanes: ReadonlyArray<DispatchLane>
}

/** One kernel on one temporary database: the real runs plugin, the fixture seams, and this plugin's dispatch. */
const harness = (input: {
  readonly orders: ReadonlyArray<OrderInput>
  readonly ready: ReadonlyArray<string>
  readonly workers?: ReadonlyArray<WorkerSummary>
  readonly gate?: boolean
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const filename = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-dispatch-' }), 'dispatch.db')
    const services = yield* Layer.build(SqlitePlatform.node({ filename }))
    const fixtures: Fixtures = {
      preview: yield* Ref.make(previewOf(input.orders)),
      ready: yield* Ref.make(input.ready),
      workers: yield* Ref.make(input.workers ?? [worker()]),
      links: yield* Ref.make<ReadonlyArray<Link>>([]),
      calls: yield* Ref.make<ReadonlyArray<string>>([]),
      refusal: yield* Ref.make<string | undefined>(undefined),
      gate: input.gate === true ? yield* Deferred.make<void>() : undefined,
      startCalled: yield* Deferred.make<void>(),
    }
    const lanes = [laneOf(input.orders)]
    const underTest = definePlugin({
      id: 'backlog-dispatch-under-test',
      version: '0.0.0',
      operations: [backlogDispatchOrder],
      setup: Effect.succeed(executorDispatchContributions({ lanes })),
    })
    const kernel = yield* makeKernel([runsPlugin(), fixturePlugin(fixtures), underTest]).pipe(Effect.provideContext(services))

    return { kernel, fixtures, lanes } satisfies Harness
  })

/** The scenario shape every case uses: a scoped harness on a real database, run on the Node platform. */
const scenario = (
  name: string,
  options: {
    readonly orders: ReadonlyArray<OrderInput>
    readonly ready: ReadonlyArray<string>
    readonly workers?: ReadonlyArray<WorkerSummary>
    readonly gate?: boolean
  },
  body: (context: Harness) => Effect.Effect<void, unknown, Scope.Scope>,
) =>
  it.live(
    name,
    () =>
      Effect.provide(
        Effect.scoped(
          Effect.gen(function* () {
            const context = yield* harness(options)
            yield* body(context)
          }),
        ),
        platform,
      ),
    30_000,
  )

const invokeAs = (kernel: KernelShape, caller: Invocation, input: { readonly lane: string; readonly orderKey?: string | undefined }) =>
  kernel
    .invoke(backlogDispatchOrder, input.orderKey === undefined ? { lane: input.lane } : { lane: input.lane, orderKey: input.orderKey })
    .pipe(Effect.provideService(CurrentInvocation, caller))

const startsIn = (reports: ReadonlyArray<DispatchReport>) => reports.reduce((total, report) => total + report.starts, 0)

const one: ReadonlyArray<OrderInput> = [{ key: 'one', itemId: 'i1' }]

describe('backlog.dispatchOrder', () => {
  scenario('a timer and a person racing on the same first order start it once', { orders: one, ready: ['i1'] }, ({ kernel, fixtures }) =>
    Effect.gen(function* () {
      // Both callers race the same packet order: the person at the keyboard and the lane's own timer.
      const raced = yield* Effect.all([invokeAs(kernel, owner, { lane: 'm12' }), invokeAs(kernel, timer('m12'), { lane: 'm12' })], {
        concurrency: 'unbounded',
      })
      assert.strictEqual((yield* Ref.get(fixtures.calls)).length, 1, 'the child start ran exactly once')
      assert.strictEqual(startsIn(raced), 1, 'exactly one of the two calls owns the start')
      assert.strictEqual(raced.filter(report => report.state === 'started').length, 1, 'one call started it, the other read the same receipt')
      assert.strictEqual(raced.filter(report => report.starts === 0).length, 1, 'the loser never starts a second attempt')
      assert.isTrue((raced[0]?.intentRunId ?? '').startsWith('dispatch-m12-'), 'the intent is journaled under the lane/digest/order key')
    }),
  )

  scenario(
    'a crash between the journaled intent and its receipt parks the intent instead of starting twice',
    { orders: one, ready: ['i1'], gate: true },
    ({ kernel, fixtures }) =>
      Effect.gen(function* () {
        // Hold the start open, then kill the dispatch: the intent step is committed, the start step is not.
        const running = yield* Effect.forkChild(invokeAs(kernel, owner, { lane: 'm12' }))
        yield* Deferred.await(fixtures.startCalled)
        yield* Fiber.interrupt(running)
        // The item has no attempt link: no receipt exists, so the next tick must not replay the start.
        const retried = yield* invokeAs(kernel, owner, { lane: 'm12' })
        assert.strictEqual(retried.state, 'held', 'an intent with neither receipt nor refusal is held, not replayed')
        assert.include(retried.reason ?? '', 'person must check the item')
        assert.strictEqual(retried.starts, 0, 'the reconciliation starts nothing')
        assert.strictEqual((yield* Ref.get(fixtures.calls)).length, 1, 'the start ran once, before the crash')
      }),
  )

  scenario('a linked attempt reconciles the crash as already started', { orders: one, ready: ['i1'], gate: true }, ({ kernel, fixtures }) =>
    Effect.gen(function* () {
      const running = yield* Effect.forkChild(invokeAs(kernel, owner, { lane: 'm12' }))
      yield* Deferred.await(fixtures.startCalled)
      yield* Fiber.interrupt(running)
      // The item now carries the attempt `backlog.start` created before the process died.
      const linkAt = 4_102_444_800_000
      yield* Ref.set(fixtures.links, [
        { type: 'thread', target: 'thread-i1', relation: 'attempt', at: linkAt },
        { type: 'run', target: 'run-i1', relation: 'attempt', at: linkAt },
      ])
      const retried = yield* invokeAs(kernel, owner, { lane: 'm12', orderKey: 'one' })
      assert.strictEqual(retried.state, 'already-started', 'the item’s own attempt link is the receipt the intent lacked')
      assert.strictEqual(retried.threadId, 'thread-i1')
      assert.strictEqual(retried.attemptRunId, 'run-i1')
      assert.strictEqual(retried.starts, 0, 'the reconciliation starts nothing')
      assert.strictEqual((yield* Ref.get(fixtures.calls)).length, 1, 'no second start')
    }),
  )

  scenario(
    'an unready item waits its turn and the next ready order is the one started',
    {
      orders: [
        { key: 'one', itemId: 'i1' },
        { key: 'two', itemId: 'i2' },
      ],
      ready: ['i2'],
    },
    ({ kernel, fixtures }) =>
      Effect.gen(function* () {
        const started = yield* invokeAs(kernel, owner, { lane: 'm12' })
        assert.strictEqual(started.state, 'started', 'one tick starts one order')
        assert.strictEqual(started.orderKey, 'two', 'the first ready order in packet order is chosen, not the unready first')
        assert.strictEqual(started.starts, 1)
        assert.deepStrictEqual(yield* Ref.get(fixtures.calls), ['i2'], 'the unready order started nothing')
        // The unready order is reconsidered once it is ready, on its own tick.
        yield* Ref.set(fixtures.ready, ['i1', 'i2'])
        const next = yield* invokeAs(kernel, owner, { lane: 'm12' })
        assert.strictEqual(next.orderKey, 'one', 'the unready order is reconsidered once it is ready')
        assert.strictEqual(next.starts, 1, 'one start: the already-started order is not restarted')
      }),
  )

  scenario('a manual order uses the same checks and holds one that is not ready', { orders: one, ready: [], workers: [worker()] }, ({ kernel, fixtures }) =>
    Effect.gen(function* () {
      const held = yield* invokeAs(kernel, owner, { lane: 'm12', orderKey: 'one' })
      assert.strictEqual(held.state, 'held')
      assert.include(held.reason ?? '', 'not ready')
      assert.deepStrictEqual(yield* Ref.get(fixtures.calls), [], 'a manual dispatch bypasses no readiness rule')
      // The default tick skips the unready order and has nothing else to start.
      const idle = yield* invokeAs(kernel, owner, { lane: 'm12' })
      assert.strictEqual(idle.state, 'idle')
      assert.strictEqual(idle.starts, 0)
    }),
  )

  const heldCases: ReadonlyArray<{
    readonly name: string
    readonly reason: string
    readonly setup: (fixtures: Fixtures) => Effect.Effect<void>
    readonly caller?: Invocation
    readonly orderKey?: string
  }> = [
    {
      name: 'a worker reporting under 8 GB holds',
      reason: 'free disk',
      setup: fixtures => Ref.set(fixtures.workers, [worker({ freeDiskBytes: 1 * 1024 ** 3 })]),
    },
    { name: 'a worker reporting no disk holds', reason: 'no free disk', setup: fixtures => Ref.set(fixtures.workers, [worker({ freeDiskBytes: null })]) },
    { name: 'a draining worker holds', reason: 'draining', setup: fixtures => Ref.set(fixtures.workers, [worker({ draining: true })]) },
    { name: 'a full worker holds', reason: 'slot cap', setup: fixtures => Ref.set(fixtures.workers, [worker({ outstanding: 2 })]) },
    {
      name: 'a packet whose base moved holds',
      reason: 'base moved',
      setup: fixtures => Ref.set(fixtures.preview, previewOf(one, { base: '1'.repeat(40) })),
    },
    {
      name: 'a packet whose digest changed holds',
      reason: 'changed since the owner approved',
      setup: fixtures => Ref.set(fixtures.preview, previewOf(one, { digest: 'b'.repeat(64) })),
    },
    { name: 'an unknown order key holds', reason: 'carries no order', setup: () => Effect.void, orderKey: 'missing' },
    { name: 'a peer holds', reason: 'installation owner', setup: () => Effect.void, caller: peer },
    {
      name: 'someone acting for a person holds',
      reason: 'installation owner',
      setup: () => Effect.void,
      caller: { ...owner, participant: { id: 'local', kind: 'human', onBehalfOf: { id: 'alice', kind: 'human' } } },
    },
    { name: 'another lane’s timer holds', reason: 'installation owner', setup: () => Effect.void, caller: timer('other') },
  ]

  for (const heldCase of heldCases) {
    scenario(heldCase.name, { orders: one, ready: ['i1'] }, ({ kernel, fixtures }) =>
      Effect.gen(function* () {
        yield* heldCase.setup(fixtures)
        const report = yield* invokeAs(kernel, heldCase.caller ?? owner, { lane: 'm12', orderKey: heldCase.orderKey })
        assert.strictEqual(report.state, 'held', `${heldCase.name}: held`)
        assert.include(report.reason ?? '', heldCase.reason)
        assert.strictEqual(report.starts, 0, 'a held tick starts no child')
        assert.deepStrictEqual(yield* Ref.get(fixtures.calls), [], 'no backlog.start was invoked')
      }),
    )
  }

  scenario('a spent account is a pre-launch refusal, held with no child and no replay', { orders: one, ready: ['i1'] }, ({ kernel, fixtures }) =>
    Effect.gen(function* () {
      yield* Ref.set(fixtures.refusal, "the account vibe-w1's plan is spent")
      const refused = yield* invokeAs(kernel, owner, { lane: 'm12' })
      assert.strictEqual(refused.state, 'held')
      assert.include(refused.reason ?? '', 'backlog.start refused before launching')
      assert.include(refused.reason ?? '', 'spent')
      assert.strictEqual(refused.starts, 0)
      const again = yield* invokeAs(kernel, owner, { lane: 'm12' })
      assert.strictEqual(again.state, 'held', 'a final refusal stays held for this packet')
      assert.deepStrictEqual(yield* Ref.get(fixtures.calls), ['i1'], 'the start was attempted once, never replayed')
    }),
  )

  scenario('the intent and its start are both in the run journal', { orders: one, ready: ['i1'] }, ({ kernel }) =>
    Effect.gen(function* () {
      const started = yield* invokeAs(kernel, owner, { lane: 'm12' })
      assert.strictEqual(started.state, 'started')
      assert.isString(started.intentRunId)
      const detail = yield* kernel.invoke(runsGet, { runId: started.intentRunId ?? '' })
      assert.strictEqual(detail.kind, 'backlog.dispatchOrder')
      assert.deepStrictEqual(detail.activities.map(activity => activity.name).sort(), ['intent', 'start'], 'the intent precedes its receipt in the journal')
    }),
  )

  scenario('the lane is off until it is configured', { orders: one, ready: ['i1'] }, ({ kernel }) =>
    Effect.gen(function* () {
      const held = yield* invokeAs(kernel, owner, { lane: 'unconfigured' })
      assert.strictEqual(held.state, 'held')
      assert.include(held.reason ?? '', 'no lane is configured')
    }),
  )
})
