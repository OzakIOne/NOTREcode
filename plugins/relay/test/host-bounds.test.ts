import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'

import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { Deferred, Duration, Effect, Exit, Fiber, FileSystem, Layer, Path, Schedule, Scope, Stream } from 'effect'
import { Socket } from 'effect/socket'
import { SqlClient } from 'effect/sql'
import { type PairingDoor, relayPlugin } from '@notrecode/relay'
import { relayCryptoLayer } from '@notrecode/relay/channel'
import { pairByCode } from '@notrecode/relay/client'
import { relayServe, relayStatus } from '@notrecode/relay/contracts'
import { serveRelay } from '@notrecode/relay/node'
import { makeDeviceStore } from '@notrecode/relay/store'

/**
 * The installation's bounds on what it holds for a device. A raw client floods its mailbox before it authenticates
 * (the frame is closed, not parked), a joiner that hangs up while the owner decides frees its place, and one device
 * holds one place at a door. These run the real host, the real joiner and a loopback relay, as `pairing-code.test.ts`.
 */

/** `@default` reads threads; the runtime passes its real `exposureOf`. */
const expandExposure = (options: { readonly expose: ReadonlyArray<string> }) =>
  options.expose.flatMap(entry => (entry === '@default' ? ['threads.list', 'threads.get', 'devices.self'] : [entry]))

const database = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path

    return SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'relay.db') })
  }).pipe(Effect.provide(NodeServices.layer)),
)

const environment = Layer.mergeAll(database, Socket.layerWebSocketConstructorGlobal, relayCryptoLayer)

const provided = <A, E, R extends Layer.Success<typeof environment> | Scope.Scope>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(environment))

const installation = Effect.gen(function* () {
  const relay = yield* serveRelay({})
  const kernel = yield* makeKernelWithBus([
    threadsPlugin,
    relayPlugin({
      url: relay.wsUrl,
      appUrl: 'https://app.notrecode.test/',
      expandExposure,
      requestDecisionCheck: Duration.millis(20),
    }),
  ])
  const connected = yield* Deferred.make<void>()
  yield* kernel.stream(relayServe, {}).pipe(
    Stream.runForEach(event => (event._tag === 'Connected' ? Deferred.succeed(connected, undefined) : Effect.void)),
    Effect.forkScoped,
  )
  yield* Deferred.await(connected)
  const store = makeDeviceStore(yield* SqlClient.SqlClient)
  const status = yield* kernel.invoke(relayStatus, {})

  /** A minted door, as the `code` method's offer prints it. */
  const doorOf = () =>
    Effect.gen(function* () {
      const created = yield* store.createDoor({
        expose: ['@default'],
        ttlMs: Duration.toMillis(Duration.minutes(10)),
        deviceTtlMs: Duration.toMillis(Duration.hours(1)),
        approve: false,
      })
      const door: PairingDoor = {
        relay: relay.wsUrl,
        rendezvous: status.rendezvous,
        installation: status.installation,
        door: created.id,
        expiresAt: created.expiresAt,
      }

      return { created, door }
    })
  /** A joiner waiting for the owner, and the code it showed once its handshake fixed it. */
  const join = (door: PairingDoor, name: string) =>
    Effect.gen(function* () {
      const code = yield* Deferred.make<string>()
      const fiber = yield* Effect.forkChild(pairByCode({ door, name, onCode: sas => Deferred.succeed(code, sas) }))

      return { fiber, code: yield* Deferred.await(code).pipe(Effect.timeout(Duration.seconds(2))) }
    })
  /** Waits until the host parked the joiner at its door. */
  const parked = (options: { readonly door?: string } = {}) =>
    store
      .pendingRequests(options)
      .pipe(Effect.repeat({ until: rows => rows.length > 0, schedule: Schedule.spaced(Duration.millis(5)) }), Effect.timeout(Duration.seconds(2)))
  return { relay, store, status, doorOf, join, parked }
})

describe('what the installation holds for a device', () => {
  it.live(
    'a device that floods its mailbox before it authenticates is closed, with the frame-queue refusal',
    () =>
      provided(
        Effect.gen(function* () {
          const { relay, status } = yield* installation
          // One frame larger than the unauthenticated byte limit: the host refuses it before any handshake reads it.
          const closed = yield* Deferred.make<{ readonly code: number; readonly reason: string }>()
          const makeWebSocket = yield* Socket.WebSocketConstructor
          const raw = makeWebSocket(`${relay.wsUrl}/v1/rendezvous/${status.rendezvous}?role=client`)
          raw.addEventListener('close', event => Deferred.doneUnsafe(closed, Exit.succeed({ code: event.code ?? 0, reason: event.reason ?? '' })))
          raw.addEventListener('open', () => raw.send('A'.repeat(70 * 1024)))
          const outcome = yield* Deferred.await(closed).pipe(Effect.timeout(Duration.seconds(5)))
          assert.deepStrictEqual(outcome, { code: 4403, reason: 'too many frames queued' })
        }),
      ),
    10_000,
  )

  it.live(
    'a joiner that hangs up while the owner decides frees its place, and no refusal is counted',
    () =>
      provided(
        Effect.gen(function* () {
          const { store, doorOf, join, parked } = yield* installation
          const { door } = yield* doorOf()
          const leaver = yield* join(door, 'leaver')
          const [request] = yield* parked()
          if (request === undefined) throw new Error('no request was parked')

          yield* Fiber.interrupt(leaver.fiber)
          const ended = yield* store
            .request(request.id)
            .pipe(
              Effect.repeat({ until: row => row?.status !== 'pending', schedule: Schedule.spaced(Duration.millis(10)) }),
              Effect.timeout(Duration.seconds(3)),
            )
          assert.strictEqual(ended?.status, 'gone', 'the request stops waiting as gone, not refused')
          assert.deepStrictEqual(yield* store.pendingRequests({}), [], 'nothing waits for the owner any more')

          // The door still takes its full set of joiners: the one that left neither took a place nor burned the door.
          for (let index = 0; index < 5; index += 1) {
            const next = yield* store.createRequest({ door: door.door, did: `did:key:zAfter${index}`, name: 'after', sas: '0000-0000' })
            assert.isDefined(next, `joiner ${index} after the leaver still parks`)
          }
        }),
      ),
    15_000,
  )

  it.live(
    'one device holds one place at a door: its second request replaces the first',
    () =>
      provided(
        Effect.gen(function* () {
          const { store, doorOf } = yield* installation
          const { door } = yield* doorOf()
          const first = yield* store.createRequest({ door: door.door, did: 'did:key:zSame', name: 'first', sas: '0000-0000' })
          const second = yield* store.createRequest({ door: door.door, did: 'did:key:zSame', name: 'second', sas: '1111-1111' })
          if (first === undefined || second === undefined) throw new Error('the requests were refused')

          assert.strictEqual((yield* store.request(first.id))?.status, 'gone', 'the earlier request ends')
          assert.deepStrictEqual(
            (yield* store.pendingRequests({ door: door.door })).map(row => row.id),
            [second.id],
            'only the second request waits, in one place',
          )
        }),
      ),
    10_000,
  )
})
