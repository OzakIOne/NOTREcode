// @vitest-environment happy-dom
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { uiOperations } from '@notrecode/runtime-contracts/ui'
import { uiHostPlugin } from '@notrecode/runtime-contracts/ui-host'
import { type Authenticated, layerStaticTokens, serve } from '@notrecode/transport'
import { connect } from '@notrecode/transport/client'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Deferred, Effect, Exit, Fiber, Queue, Ref, Schema } from 'effect'
import { kernelClientLayer, ReadQueriesById } from '../src/web/kernel-client.ts'

/**
 * A call by id for an operation the server's `ui.operations` lists as a query is a read: it shares a call in flight and
 * leaves the page's other answers fresh. A mutation and an id the answer does not name are still writes.
 */

const alice: Authenticated = { participant: { id: 'alice', kind: 'human' }, scope: {} }

const count = defineOperation({
  id: 'by-id.count',
  kind: 'query',
  exposure: ['ui'],
  description: 'Test-only query: counts its runs, and holds `slow` until the test releases it.',
  input: Schema.Struct({ key: Schema.String }),
  output: Schema.Number,
})
const bump = defineOperation({
  id: 'by-id.bump',
  kind: 'mutation',
  exposure: ['ui'],
  description: 'Test-only mutation: marks the page’s answers stale.',
  input: Schema.Struct({ key: Schema.String }),
  output: Schema.Number,
})

const start = Effect.gen(function* () {
  const reads = yield* Ref.make(0)
  const started = yield* Queue.unbounded<string>()
  const release = yield* Deferred.make<void>()
  const plugin = definePlugin({
    id: 'by-id-reader-fixture',
    version: '1.0.0',
    operations: [count, bump],
    setup: Effect.succeed([
      contribute(count).impl({
        name: 'count',
        run: input =>
          Effect.gen(function* () {
            const read = yield* Ref.updateAndGet(reads, value => value + 1)
            if (input.key === 'slow') {
              yield* Queue.offer(started, input.key)
              yield* Deferred.await(release)
            }

            return read
          }),
      }),
      contribute(bump).impl({ name: 'bump', run: () => Ref.updateAndGet(reads, value => value + 1) }),
    ]),
  })
  const kernel = yield* makeKernel([uiHostPlugin(), plugin])
  const server = yield* serve({ expose: [count.id, bump.id, uiOperations.id], port: 0 }).pipe(
    Effect.provideService(Kernel, kernel),
    Effect.provide(layerStaticTokens(new Map([['alice-token', alice]]))),
  )
  const client = ReadQueriesById.of(yield* connect(server.wsUrl, { token: 'alice-token' }))
  // The page reads the catalog when it connects: its held answer says which ids are queries.
  yield* client.invoke(uiOperations, {})

  return { client, server, reads, started, release }
})

describe('the page’s calls by id, read or write from the server’s answer', () => {
  it.layer(NodeSocket.layerWebSocketConstructor, { excludeTestServices: true })(it => {
    it.effect('a by-id query leaves the page’s other answers fresh', () =>
      Effect.gen(function* () {
        const t = yield* start
        assert.strictEqual(yield* t.client.invoke(count, { key: 'a' }, { maxAge: 60_000 }), 1)
        assert.strictEqual(yield* t.client.invokeById('by-id.count', { key: 'b' }), 2)
        assert.strictEqual(yield* t.client.invoke(count, { key: 'a' }, { maxAge: 60_000 }), 1, 'the by-id query must not mark answers stale')
        assert.strictEqual(yield* Ref.get(t.reads), 2, 'the other answer was kept, not read again')
      }),
    )

    it.effect('a by-id query without the option shares a call in flight', () =>
      Effect.gen(function* () {
        const t = yield* start
        const both = yield* Effect.forkScoped(
          Effect.all([t.client.invokeById('by-id.count', { key: 'slow' }), t.client.invokeById('by-id.count', { key: 'slow' })], {
            concurrency: 'unbounded',
          }),
        )
        yield* Queue.take(t.started)
        yield* Effect.yieldNow
        yield* Deferred.succeed(t.release, undefined)
        assert.deepStrictEqual(yield* Fiber.join(both), [1, 1])
        assert.strictEqual(yield* Ref.get(t.reads), 1, 'one Invoke reached the server for both calls')
      }),
    )

    it.effect('a by-id mutation marks the page’s answers stale', () =>
      Effect.gen(function* () {
        const t = yield* start
        assert.strictEqual(yield* t.client.invoke(count, { key: 'a' }, { maxAge: 60_000 }), 1)
        assert.strictEqual(yield* t.client.invokeById('by-id.bump', { key: 'a' }), 2)
        assert.strictEqual(yield* t.client.invoke(count, { key: 'a' }, { maxAge: 60_000 }), 3, 'the write asked the server again')
      }),
    )

    it.effect('an unknown id is still a write', () =>
      Effect.gen(function* () {
        const t = yield* start
        assert.strictEqual(yield* t.client.invoke(count, { key: 'a' }, { maxAge: 60_000 }), 1)
        const refused = yield* Effect.exit(t.client.invokeById('by-id.none', {}))
        assert.isTrue(Exit.hasFails(refused), 'the server refused an operation it does not serve')
        assert.strictEqual(yield* t.client.invoke(count, { key: 'a' }, { maxAge: 60_000 }), 2, 'a refused unknown id still marks answers stale')
      }),
    )

    it.effect('the page’s connection layer builds its client with the catalog wrapper', () =>
      Effect.gen(function* () {
        const t = yield* start
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* Effect.gen(function* () {
              const client = yield* KernelClient
              yield* client.invoke(uiOperations, {})
              assert.strictEqual(yield* client.invoke(count, { key: 'a' }, { maxAge: 60_000 }), 1)
              assert.strictEqual(yield* client.invokeById('by-id.count', { key: 'b' }), 2)
              assert.strictEqual(yield* client.invoke(count, { key: 'a' }, { maxAge: 60_000 }), 1)
              assert.strictEqual(yield* Ref.get(t.reads), 2)
            }).pipe(Effect.provide(kernelClientLayer({ url: t.server.wsUrl, token: 'alice-token' })))
          }),
        )
      }),
    )
  })
})
