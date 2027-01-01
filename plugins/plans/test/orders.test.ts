import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { CallerGrant } from '@notrecode/kernel/invocation'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { runsList } from '@notrecode/runs'
import { Effect, FileSystem, Path, type Scope } from 'effect'
import { SqlClient } from 'effect/sql'
import { type OrdersRequest, plansList, plansPreviewOrders } from '../src/index.ts'
import { session } from './harness.ts'

const databaseFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  return path.join(yield* fs.makeTempDirectoryScoped(), 'plans.db')
})

/** One executor order: the fields a planner hands over, with the ones a scenario does not vary filled in. */
const order = (key: string, own: ReadonlyArray<string>, itemId = `it${key}`): OrdersRequest['orders'][number] => ({
  key,
  itemId,
  title: `Order ${key}`,
  own,
  instructions: `Do the work of order ${key}, and prove it with the focused checks the order names.`,
  agent: 'vibe-linux',
})

/** A request onto the same landing a planner writes: the base is a full commit, the orders are what varies. */
const request = (orders: OrdersRequest['orders']): OrdersRequest => ({
  version: 1,
  title: 'Batch R12 executor orders',
  landing: 'gr9-12-typed-executor-orders',
  base: '8d728f5c65590965891c071f3d399f440282c0ee',
  orders,
})

/** Two disjoint orders: one plugin each, no shared directory. */
const disjoint: OrdersRequest['orders'] = [
  order('plans', ['plugins/plans/src/orders.ts', 'plugins/plans/src/contracts.ts']),
  { ...order('fleet', ['plugins/fleet/src/worker.ts'], 'itfx'), model: 'deepseek-v4.1-flash', hostHint: 'linux-x64' },
]

/**
 * Each scenario boots one runtime on its own temporary home, like `plans.test.ts`: the preview reads no store, but the
 * plugin it is contributed by boots for real, so "nothing started and nothing written" is a claim about a real kernel.
 */
const scenario = (title: string, body: (kernel: KernelShape) => Effect.Effect<void, unknown, Kernel | SqlClient.SqlClient | Scope.Scope>) =>
  it.effect(
    title,
    () =>
      Effect.gen(function* () {
        const filename = yield* databaseFile
        yield* session({
          home: filename,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* body(kernel)
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    20_000,
  )

describe('plans.previewOrders', () => {
  scenario('refuses a preview to a route whose grant does not name plans.previewOrders', kernel =>
    Effect.gen(function* () {
      const denied = yield* Effect.flip(kernel.invoke(plansPreviewOrders, request(disjoint)).pipe(Effect.provideService(CallerGrant, new Set(['plans.list']))))
      assert.strictEqual(denied._tag, 'OperationDenied')
      if (denied._tag !== 'OperationDenied') return
      assert.strictEqual(denied.operationId, plansPreviewOrders.id)
      assert.include(denied.reason, plansPreviewOrders.id, 'the refusal names the operation the route would need')

      const granted = yield* kernel.invoke(plansPreviewOrders, request(disjoint)).pipe(Effect.provideService(CallerGrant, new Set([plansPreviewOrders.id])))
      assert.strictEqual(granted.count, 2, 'the granted route gets the same packet the owner at the keyboard gets')
    }),
  )

  scenario('returns the canonical packet: sorted ownership per order, the caller’s order kept, one stable digest', kernel =>
    Effect.gen(function* () {
      const first = yield* kernel.invoke(plansPreviewOrders, request(disjoint))
      assert.deepStrictEqual(
        first.orders.map(entry => entry.key),
        ['plans', 'fleet'],
        'the packet never reorders the planner’s orders',
      )
      assert.deepStrictEqual(
        first.orders[0]?.own,
        ['plugins/plans/src/contracts.ts', 'plugins/plans/src/orders.ts'],
        'per-order ownership comes back sorted, so a digest does not depend on how the planner typed it',
      )
      assert.deepInclude(first, { version: 1, landing: 'gr9-12-typed-executor-orders', count: 2 })
      assert.match(first.digest, /^[0-9a-f]{64}$/u)
      assert.deepInclude(first.orders[1], { model: 'deepseek-v4.1-flash', hostHint: 'linux-x64' })
      assert.isNull(first.orders[0]?.model ?? null, 'an order that names no model says so instead of leaving the field out')

      const again = yield* kernel.invoke(plansPreviewOrders, request(disjoint))
      assert.strictEqual(again.digest, first.digest, 'the same packet digests the same')

      const reordered: OrdersRequest['orders'] = [
        { ...order('plans', ['plugins/plans/src/orders.ts', 'plugins/plans/src/contracts.ts']) },
        { ...order('fleet', ['plugins/fleet/src/worker.ts'], 'itfx'), model: 'deepseek-v4.1-flash', hostHint: 'linux-x64' },
      ]
      const typedInAnotherOrder = yield* kernel.invoke(
        plansPreviewOrders,
        request([{ ...reordered[0]!, own: [...reordered[0]!.own].reverse() }, reordered[1]!]),
      )
      assert.strictEqual(typedInAnotherOrder.digest, first.digest, 'ownership is a set: its spelling order never changes the packet')

      const swapped = yield* kernel.invoke(plansPreviewOrders, request([disjoint[1]!, disjoint[0]!]))
      assert.notStrictEqual(swapped.digest, first.digest, 'orders keep their positions, so the same set in another order is another packet')

      assert.deepStrictEqual(yield* kernel.invoke(runsList, {}), [], 'a preview starts no run')
      assert.deepStrictEqual(yield* kernel.invoke(plansList, {}), [], 'a preview writes no plan row')
    }),
  )

  scenario('refuses ownership that is not exact, disjoint and canonical, before anything is dispatched', kernel =>
    Effect.gen(function* () {
      const refusals: ReadonlyArray<{ readonly name: string; readonly orders: OrdersRequest['orders']; readonly says: string }> = [
        { name: 'an order that owns no file', orders: [order('empty', [])], says: 'owns no file' },
        { name: 'two orders on one directory', orders: [order('dir', ['plugins/plans/src']), order('file', ['plugins/plans/src/orders.ts'])], says: 'overlap' },
        { name: 'one order nesting a file inside another', orders: [order('deep', ['plugins/plans/src/orders.ts', 'plugins/plans/src'])], says: 'owns both' },
        {
          name: 'two orders on one file',
          orders: [order('a', ['plugins/plans/src/orders.ts']), order('b', ['plugins/plans/src/orders.ts'])],
          says: 'both own',
        },
        { name: 'a Windows path', orders: [order('win', ['C:/plugins/plans/src/orders.ts'])], says: 'Windows' },
        { name: 'a backslash path', orders: [order('win', ['plugins\\plans\\src\\orders.ts'])], says: 'Windows' },
        { name: 'an absolute path', orders: [order('abs', ['/etc/passwd'])], says: 'absolute' },
        { name: 'a path that walks up', orders: [order('up', ['../elsewhere/orders.ts'])], says: 'traversal' },
        { name: 'a dot segment', orders: [order('dot', ['./plugins/plans/src/orders.ts'])], says: 'traversal' },
        { name: 'a glob', orders: [order('glob', ['plugins/plans/src/*.ts'])], says: 'glob' },
        { name: 'a directory', orders: [order('slash', ['plugins/plans/src/'])], says: 'folder' },
        { name: 'a decomposed path', orders: [order('nfc', ['plugins/plans/src/cafe\u0301.ts'])], says: 'NFC' },
        { name: 'a control character', orders: [order('ctl', ['plugins/plans/src/orders\u0000.ts'])], says: 'control' },
        { name: 'a reserved segment', orders: [order('git', ['plugins/plans/.git/config'])], says: '.git' },
        { name: 'a reserved store', orders: [order('notre', ['plugins/plans/.notrecode/state.db'])], says: '.notrecode' },
        {
          name: 'two orders on one key',
          orders: [order('same', ['plugins/plans/src/orders.ts']), order('same', ['plugins/fleet/src/worker.ts'])],
          says: 'share the key',
        },
        {
          name: 'two orders on one backlog item',
          orders: [order('one', ['plugins/plans/src/orders.ts'], 'itdup'), order('two', ['plugins/fleet/src/worker.ts'], 'itdup')],
          says: 'backlog item',
        },
        {
          name: 'two paths that differ only by case',
          orders: [order('upper', ['plugins/Plans/src/orders.ts']), order('lower', ['plugins/plans/src/orders.ts'])],
          says: 'only by case',
        },
      ]
      for (const entry of refusals) {
        const refused = yield* Effect.flip(kernel.invoke(plansPreviewOrders, request(entry.orders)))
        assert.strictEqual(refused._tag, 'PlansRefused', entry.name)
        if (refused._tag !== 'PlansRefused') continue
        assert.include(refused.message, entry.says, entry.name)
        assert.isAbove(refused.hint.length, 0, `${entry.name}: the refusal names the recovery`)
      }
      assert.deepStrictEqual(yield* kernel.invoke(runsList, {}), [], 'a refused preview dispatches nothing')
      assert.deepStrictEqual(yield* kernel.invoke(plansList, {}), [], 'a refused preview writes no plan row')
    }),
  )
})
