import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'

import { pairingPlugin } from '@notrecode/pairing'
import { pairingDecide, pairingOffer, pairingRequests } from '@notrecode/pairing/contracts'
import { PairingDoors, relayPlugin } from '@notrecode/relay'
import { type Carrier, makeRelayCarriers, RelayCarriers } from '@notrecode/runtime-contracts/relay-carrier'
import { relayCryptoLayer } from '@notrecode/relay/channel'
import { type HeadStarts, pairByCode, RelaySocket } from '@notrecode/relay/client'
import { makeRelayPortals, RelayPortals } from '@notrecode/runtime-contracts/relay-portals'
import { relayServe, relayStatus } from '@notrecode/relay/contracts'
import { serveRelay } from '@notrecode/relay/node'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { threadsList } from '@notrecode/threads/contracts'
import { connect } from '@notrecode/transport/client'
import { Deferred, Duration, Effect, Fiber, FileSystem, Layer, Option, Path, Schedule, Stream } from 'effect'
import { Socket } from 'effect/socket'
import { type LanCarriers, makeLanCarrier } from '../src/carrier.ts'
import type { LanOptions } from '../src/config.ts'
import { lanDirectCarrier } from '../src/direct.ts'
import { carrierLanPlugin } from '../src/plugin.ts'

/**
 * A drop on the LAN comes back on the LAN: an established channel closes while both installations are still on the same
 * network, the transport client reconnects, and the next request races the direct reach the credentials kept again
 * instead of falling back to the relay. The installation's own `devicePaths` row names the carrier that won, so a person
 * reading the path badge sees `lan` before and after the drop.
 */

/** Only a reach that works can win: the relay starts 30 s behind here, so a connection that comes back inside the test's budget came back over the LAN. */
const lanFirst: HeadStarts = { lan: Duration.zero, iroh: Duration.zero, relay: Duration.seconds(30) }

const expandExposure = (options: { readonly expose: ReadonlyArray<string> }) =>
  options.expose.flatMap(entry => (entry === '@default' ? ['threads.list', 'devices.self'] : [entry]))

const database = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path

    return SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'reconnect.db') })
  }).pipe(Effect.provide(NodeServices.layer)),
)

const environment = Layer.mergeAll(NodeServices.layer, Socket.layerWebSocketConstructorGlobal, relayCryptoLayer)

/**
 * The LAN carriers the installation listens with, with every connection it accepts kept, so the test can drop one the way
 * a network does: the accepted socket is destroyed and the peer's channel ends without a goodbye.
 */
const droppable = (options: LanOptions) => {
  const inner = makeLanCarrier(options)
  const peers: Array<Carrier> = []
  const carriers: LanCarriers = {
    settings: inner.settings,
    dial: inner.dial,
    listen: input =>
      Effect.map(inner.listen(input), listening => ({
        reach: listening.reach,
        accept: Effect.map(listening.accept, peer => {
          peers.push(peer)
          return peer
        }),
      })),
  }
  return { carriers, peers }
}

/** The serving installation: a kernel with the relay, pairing and the LAN carrier, serving until the scope closes. */
const installation = (options: { readonly relayUrl: string; readonly headStarts: HeadStarts }) =>
  Effect.gen(function* () {
    const carriers = yield* makeRelayCarriers
    const registry = yield* makeRelayPortals
    const storage = yield* Layer.build(Layer.fresh(database))
    const lan = droppable({ bindAddr: '127.0.0.1:0' })
    const kernel = yield* makeKernelWithBus([
      threadsPlugin,
      relayPlugin({
        url: options.relayUrl,
        appUrl: 'https://app.notrecode.test/',
        expandExposure,
        headStarts: options.headStarts,
        requestDecisionCheck: Duration.millis(20),
      }),
      pairingPlugin(),
      carrierLanPlugin({ bindAddr: '127.0.0.1:0', carriers: lan.carriers }),
    ]).pipe(Effect.provide(storage), Effect.provideService(RelayCarriers, carriers), Effect.provideService(RelayPortals, registry))
    const connected = yield* Deferred.make<void>()
    yield* kernel.stream(relayServe, {}).pipe(
      Stream.runForEach(event => (event._tag === 'Connected' ? Deferred.succeed(connected, undefined) : Effect.void)),
      Effect.forkScoped,
    )
    yield* Deferred.await(connected)

    return { kernel, peers: lan.peers }
  })

type Kernel = Effect.Success<ReturnType<typeof installation>>['kernel']

/** A `code` offer exposing the read-only threads surface, and the code a joiner pastes. */
const offerOn = (kernel: Kernel) =>
  Effect.gen(function* () {
    const offer = yield* kernel.invoke(pairingOffer, { method: 'code', grant: { expose: ['@default'] }, ttlSeconds: 600 })

    return { offer, code: offer.present.find(present => present.kind === 'code')?.value ?? '' }
  })

/** The owner's side of a `code` join: wait for the request, then let it in, as `notre get-help` does after comparing codes. */
const approveNext = (kernel: Kernel, offer: string) =>
  Effect.gen(function* () {
    const requests = yield* kernel
      .invoke(pairingRequests, { method: 'code', offer })
      .pipe(Effect.repeat({ until: rows => rows.length > 0, schedule: Schedule.spaced(Duration.millis(10)) }))
    const request = requests[0]
    if (request === undefined) return yield* Effect.die(new Error('no pairing request arrived'))
    return yield* kernel.invoke(pairingDecide, { method: 'code', request: request.id, allow: true, confirm: true })
  })

/** A device whose join wins on the LAN: the credentials a device keeps, its device row, and the carrier it dials with. */
const pairOverLan = (serving: Kernel) =>
  Effect.gen(function* () {
    const { offer, code } = yield* offerOn(serving)
    const door = Option.getOrThrowWith(PairingDoors.parse(code), () => new Error('the offer carried no door'))
    // The dialing side needs a carrier to dial with, not a listener: an ephemeral loopback bind it never uses.
    const dialer = makeLanCarrier({ bindAddr: '127.0.0.1:0' })
    const joining = yield* Effect.forkChild(pairByCode({ door, name: 'phone', carriers: [lanDirectCarrier(dialer)], headStarts: lanFirst }))
    const decided = yield* approveNext(serving, offer.id)
    const paired = yield* Fiber.join(joining)
    if (decided.deviceId === null) return yield* Effect.die(new Error('the approval registered no device'))

    return { paired, deviceId: decided.deviceId, dialer }
  })

const statusOf = (kernel: Kernel) => kernel.invoke(relayStatus, {})

const pathOf = (kernel: Kernel, deviceId: string) =>
  statusOf(kernel).pipe(Effect.map(status => status.devicePaths.find(each => each.deviceId === deviceId)?.path.kind))

/** The budget one reconnect gets: the LAN dials at once and the relay's rung starts 30 s behind, so this is the LAN's own. */
const lanBudget = Duration.seconds(5)

/** Waits on a signal, never on a fixed sleep: the status row a person reads changes when the installation serves a session. */
const until = <E, R>(label: string, poll: Effect.Effect<boolean, E, R>) =>
  poll.pipe(
    Effect.repeat({ until: settled => settled, schedule: Schedule.spaced(Duration.millis(10)) }),
    Effect.timeoutOrElse({ duration: Duration.seconds(10), orElse: () => Effect.die(new Error(`timed out waiting for ${label}`)) }),
  )

describe('a LAN channel that drops', () => {
  it.live(
    'reconnects on the LAN instead of falling back to the relay',
    () =>
      Effect.gen(function* () {
        const relay = yield* serveRelay({})
        const { kernel: serving, peers } = yield* installation({ relayUrl: relay.wsUrl, headStarts: lanFirst })
        const { paired, deviceId, dialer } = yield* pairOverLan(serving)
        assert.strictEqual(paired.path.kind, 'lan', 'the join raced the LAN reach and won on it')

        const credentials = { ...paired }
        const underlying = yield* Socket.WebSocketConstructor
        const resumed = yield* connect(RelaySocket.url(credentials), { token: credentials.token }).pipe(
          Effect.provideService(
            Socket.WebSocketConstructor,
            RelaySocket.make({ credentials, underlying, carriers: [lanDirectCarrier(dialer)], headStarts: lanFirst }),
          ),
        )
        assert.deepStrictEqual((yield* resumed.invoke(threadsList, {})).threads, [], 'the first request answers over the carrier')
        assert.strictEqual(yield* pathOf(serving, deviceId), 'lan', 'the installation serves that request over the LAN')
        assert.strictEqual((yield* statusOf(serving)).sessions, 1, 'exactly one device session is open')

        assert.strictEqual(peers.length, 2, 'the join and the resume each arrived on the LAN listener')
        // The client's own signal that it noticed the drop, so the request after it never rides the dying connection.
        const reconnectStatus = () =>
          Effect.gen(function* () {
            const noticed = yield* Deferred.make<void>()
            yield* resumed.status.pipe(
              Stream.runForEach(status => (status === 'reconnecting' ? Deferred.succeed(noticed, undefined) : Effect.void)),
              Effect.forkChild,
            )

            return noticed
          })
        for (const attempt of [1, 2, 3]) {
          const accepted = peers.length
          const noticed = yield* reconnectStatus()
          // The drop: the installation's side of the established LAN channel is destroyed, as a network that goes away does,
          // while both installations stay up and keep the addresses they were reached on.
          const established = peers[peers.length - 1]
          if (established?.close === undefined) return yield* Effect.die(new Error('the LAN channel the request came over is not closable'))
          yield* established.close
          const sawDrop = yield* Deferred.await(noticed).pipe(
            Effect.map(() => true),
            Effect.timeoutOrElse({ duration: lanBudget, orElse: () => Effect.succeed(false) }),
          )
          // The next request waits for the reconnect the transport client makes on its own, then names the carrier it took.
          const answered = yield* resumed.invoke(threadsList, {}).pipe(Effect.timeoutOption(lanBudget))
          assert.strictEqual(
            sawDrop && Option.isSome(answered),
            true,
            `request ${attempt} after the drop is answered inside the LAN's budget, so the reconnect did not wait out the relay's head start`,
          )
          assert.deepStrictEqual(Option.isSome(answered) ? answered.value.threads : [], [], `request ${attempt} after the drop returns the thread list`)
          yield* until(
            `reconnect ${attempt} to be served`,
            Effect.map(statusOf(serving), status => status.sessions === 1),
          )
          assert.strictEqual(peers.length, accepted + 1, `reconnect ${attempt} arrived on the LAN listener again`)
          assert.strictEqual(
            yield* pathOf(serving, deviceId),
            'lan',
            `the path badge still reads the LAN after drop ${attempt}: the reconnect re-races the reach the credentials kept`,
          )
        }
      }).pipe(Effect.scoped, Effect.provide(environment)),
    { timeout: 30_000 },
  )
})
