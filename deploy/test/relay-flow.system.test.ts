import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { RelayCloseCodes, relayCryptoLayer, relayPlugin } from '@notrecode/relay'
import { pairDevice, PairingLinks, RelaySocket } from '@notrecode/relay/client'
import { devicesPair, relayServe } from '@notrecode/relay/contracts'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { connect, type StreamLag } from '@notrecode/transport/client'
import { Deferred, Duration, Effect, Fiber, FileSystem, Layer, Option, Path, Queue, Ref, Schema, Stream } from 'effect'
import { Socket } from 'effect/socket'
import { unstable_startWorker } from 'wrangler'
import { ensureWorker } from '../src/build-worker.ts'

/** A numbered feed that resumes after a `seq` cursor: a fast producer, so the consumer's credit is the only brake. */
const FlowItem = Schema.Struct({ seq: Schema.Number })

const flowFlood = defineOperation({
  id: 'flow.flood',
  kind: 'subscription',
  input: Schema.Struct({ cursor: Schema.optionalKey(Schema.Number) }),
  output: FlowItem,
  resume: {
    cursor: output => String(output.seq),
    from: (input, cursor) => ({ ...input, cursor: Number(cursor) }),
  },
})

/** The producer's side of the seam: what it emitted, and one entry each time a subscription ends (a lag or a cancel). */
const makeFlow = Effect.gen(function* () {
  const pulled = yield* Ref.make(0)
  // audit-justified unbounded-queue: test signal, one entry per ended subscription
  const ended = yield* Queue.unbounded<void>()

  const plugin = definePlugin({
    id: 'relay-flow-fixtures',
    version: '1.0.0',
    operations: [flowFlood],
    setup: Effect.succeed([
      contribute(flowFlood).impl({
        name: 'impl',
        run: input =>
          Stream.iterate((input.cursor ?? 0) + 1, seq => seq + 1).pipe(
            Stream.map(seq => ({ seq })),
            Stream.tap(() => Ref.update(pulled, count => count + 1)),
            Stream.ensuring(Queue.offer(ended, undefined)),
          ),
      }),
    ]),
  })
  return { plugin, pulled, ended }
})

/** Local workerd with the relay room, its bundle kept current, and a scratch persist directory for one test. */
const bootRelay = Effect.gen(function* () {
  const bundle = yield* ensureWorker({ minify: true })
  const fs = yield* FileSystem.FileSystem
  assert.notMatch(yield* fs.readFileString(bundle.path), /["'](node|cloudflare):/, 'the bundle with the relay room stays node-free')
  const path = yield* Path.Path
  const config = path.join(yield* path.fromFileUrl(new URL('..', import.meta.url)), 'wrangler.jsonc')
  const persist = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-workerd-flow-' })
  const worker = yield* Effect.acquireRelease(
    Effect.promise(async () => {
      const started = await unstable_startWorker({
        config,
        dev: { server: { port: 0 }, inspector: false, persist, logLevel: 'warn', watch: false, enableContainers: false, generateTypes: false },
      })
      await started.ready
      return started
    }),
    started => Effect.promise(() => started.dispose()),
  )
  const relay = (yield* Effect.promise(() => worker.url)).origin.replace(/^http/, 'ws')

  return { relay, persist, path }
})

const seqs = (count: number) => Array.from({ length: count }, (_, index) => index + 1)

describe('Cloudflare relay flow control: a slow consumer through the Durable Object', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'a slow consumer stops the sender at its credit, keeps its window, and resumes from its cursor with every element once',
      () =>
        Effect.gen(function* () {
          const { relay, persist, path } = yield* bootRelay
          const flow = yield* makeFlow
          const sqlite = yield* Layer.build(SqlitePlatform.node({ filename: path.join(persist, 'installation.sqlite') }))
          const kernel = yield* makeKernel([
            flow.plugin,
            relayPlugin({
              url: relay,
              appUrl: 'https://app.notrecode.test/',
              expandExposure: options => options.expose.flatMap(entry => (entry === '@default' ? [flowFlood.id] : [entry])),
            }),
          ]).pipe(Effect.provide(sqlite))
          const connected = yield* Deferred.make<void>()
          yield* kernel.stream(relayServe, {}).pipe(
            Stream.runForEach(event => (event._tag === 'Connected' ? Deferred.succeed(connected, undefined) : Effect.void)),
            Effect.forkScoped,
          )
          yield* Deferred.await(connected)

          const link = PairingLinks.parse((yield* kernel.invoke(devicesPair, {})).link)
          const sockets = Layer.mergeAll(Socket.layerWebSocketConstructorGlobal, relayCryptoLayer)
          const credentials = yield* pairDevice({ link: Option.getOrThrow(link), name: 'phone' }).pipe(Effect.provide(sockets))
          // Four unconsumed elements at a time: the credit the sender gets, and the client's window.
          const window = 4
          const client = yield* connect(RelaySocket.url(credentials), { token: credentials.token, streamWindow: window }).pipe(
            Effect.provide(RelaySocket.layer(credentials)),
            Effect.provide(sockets),
          )
          assert.strictEqual(yield* client.protocol, 5)

          const total = 400
          const lags = yield* Queue.unbounded<StreamLag>()
          const release = yield* Deferred.make<void>()
          const seen: Array<number> = []
          const largest = yield* Ref.make(0)
          const consumer = yield* client.stream(flowFlood, {}, { onLagged: lag => Queue.offer(lags, lag) }).pipe(
            Stream.tap(item =>
              Effect.gen(function* () {
                seen.push(item.seq)
                const backlog = yield* client.backlog
                yield* Ref.update(largest, current => Math.max(current, backlog.queued))
                if (seen.length === 3) yield* Deferred.await(release)
              }),
            ),
            Stream.take(total),
            Stream.runDrain,
            Effect.forkScoped,
          )

          // The stall ends the sender's subscription instead of letting the relay buffer: the producer stops reading ahead.
          yield* Queue.take(flow.ended)
          const pulled = yield* Ref.get(flow.pulled)
          // The read-ahead the relay serves with (`defaultStreamBuffer`, packages/transport/src/server.ts:64) sits above the
          // installation's 256-frame mailbox (plugins/relay/src/host.ts:35): the sender may fill both, never more.
          assert.isAtMost(pulled, window + 256 + 2, 'the sender stopped at its credit and the read-ahead')
          assert.isAtMost((yield* client.backlog).queued, window, 'the client holds at most its window')
          assert.isBelow(pulled, total, 'nothing near the whole feed was produced while the consumer was stalled')

          yield* Deferred.succeed(release, undefined)
          yield* Fiber.join(consumer)
          assert.deepStrictEqual(seen, seqs(total), 'every element once, in order, across the lag')
          assert.isAtMost(yield* Ref.get(largest), window)
          const first = yield* Queue.take(lags)
          assert.isAtLeast(Number(first.cursor), 3, 'the lag cursor is what the consumer has not seen yet')
        }).pipe(Effect.scoped),
      // Justified: one workerd boot (and a bundle rebuild when stale), a pairing handshake, then a paced stream through the Durable Object.
      15_000,
    )

    it.effect(
      'the relay refuses a device it cannot deliver to, at its bounded backlog, instead of buffering more',
      () =>
        Effect.gen(function* () {
          const { relay, persist, path } = yield* bootRelay
          const sqlite = yield* Layer.build(SqlitePlatform.node({ filename: path.join(persist, 'installation.sqlite') }))
          // No `relay.serve`: the installation is away, so what a device sends waits in the relay's per-client backlog.
          const kernel = yield* makeKernel([relayPlugin({ url: relay, appUrl: 'https://app.notrecode.test/' })]).pipe(Effect.provide(sqlite))
          const paired = yield* kernel.invoke(devicesPair, {})
          const makeWebSocket = yield* Socket.WebSocketConstructor
          // 64 KiB a frame, five frames: four fill the relay's 256 KiB per-client bound (plugins/relay/src/hub.ts) exactly,
          // and the fifth is the one it refuses rather than buffers.
          const frames = Array.from({ length: 5 }, () => 'a'.repeat(64 * 1024))
          const closed = yield* Effect.promise(
            () =>
              new Promise<{ readonly code: number; readonly reason: string }>(resolve => {
                const socket = makeWebSocket(`${relay}/v1/rendezvous/${paired.rendezvous}?role=client`)
                socket.addEventListener('error', () => resolve({ code: -1, reason: 'the socket failed before the relay answered' }))
                socket.addEventListener('open', () => {
                  for (const text of frames) socket.send(text)
                })
                socket.addEventListener('close', event => resolve({ code: typeof event.code === 'number' ? event.code : -1, reason: event.reason ?? '' }))
              }),
          ).pipe(Effect.timeoutOption(Duration.seconds(5)))

          const answer = Option.getOrUndefined(closed)
          assert.strictEqual(answer?.code, RelayCloseCodes.backlog, 'the relay closed the connection instead of buffering past its bound')
          assert.match(answer?.reason ?? '', /the buffer is full/, 'the reason names the bound the device crossed')
        }).pipe(Effect.provide(Socket.layerWebSocketConstructorGlobal), Effect.scoped),
      // Justified: one workerd boot, then five frames and the close the relay sends back.
      15_000,
    )
  })
})
