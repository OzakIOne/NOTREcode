import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'

import { pairingPlugin } from '@notrecode/pairing'
import { pairingDecide, pairingOffer, pairingRequests } from '@notrecode/pairing/contracts'
import { PairingDoors, relayPlugin } from '@notrecode/relay'
import { makeRelayCarriers, RelayCarriers } from '@notrecode/runtime-contracts/relay-carrier'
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
import { makeLanCarrier } from '../src/carrier.ts'
import { lanDirectCarrier } from '../src/direct.ts'
import { carrierLanPlugin } from '../src/plugin.ts'

/**
 * A resumed thread prefers the LAN: the credentials a join keeps carry the address that won, and the device-side socket
 * races that address before the relay. The relay starts 30 s behind here, so a resume that comes back inside the test's
 * budget came back over the LAN, and the installation's own `devicePaths` row names the path both sides ended up on.
 */

/** Only a reach that works can win: the relay would win past this test's budget, not the race. */
const lanFirst: HeadStarts = { lan: Duration.zero, iroh: Duration.zero, relay: Duration.seconds(30) }

const expandExposure = (options: { readonly expose: ReadonlyArray<string> }) =>
  options.expose.flatMap(entry => (entry === '@default' ? ['threads.list', 'devices.self'] : [entry]))

const database = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path

    return SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'resume.db') })
  }).pipe(Effect.provide(NodeServices.layer)),
)

const environment = Layer.mergeAll(NodeServices.layer, Socket.layerWebSocketConstructorGlobal, relayCryptoLayer)

/** The serving installation: a kernel with the relay, pairing and the LAN carrier, serving until the scope closes. */
const installation = (options: { readonly relayUrl: string; readonly headStarts: HeadStarts }) =>
  Effect.gen(function* () {
    const carriers = yield* makeRelayCarriers
    const registry = yield* makeRelayPortals
    const storage = yield* Layer.build(Layer.fresh(database))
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
      carrierLanPlugin({ bindAddr: '127.0.0.1:0' }),
    ]).pipe(Effect.provide(storage), Effect.provideService(RelayCarriers, carriers), Effect.provideService(RelayPortals, registry))
    const connected = yield* Deferred.make<void>()
    yield* kernel.stream(relayServe, {}).pipe(
      Stream.runForEach(event => (event._tag === 'Connected' ? Deferred.succeed(connected, undefined) : Effect.void)),
      Effect.forkScoped,
    )
    yield* Deferred.await(connected)

    return kernel
  })

type Kernel = Effect.Success<ReturnType<typeof installation>>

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

/** A device whose join wins on the LAN, as a person at the same desk: the credentials a device keeps, and its device row. */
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

/** The path the installation itself recorded for a device, once it has one. */
const pathOf = (kernel: Kernel, deviceId: string) =>
  kernel.invoke(relayStatus, {}).pipe(
    Effect.map(status => status.devicePaths.find(each => each.deviceId === deviceId)?.path.kind),
    Effect.repeat({ until: kind => kind !== undefined, schedule: Schedule.spaced(Duration.millis(10)) }),
  )

describe('a resumed thread over the LAN carrier', () => {
  it.live(
    'keeps the reach that won and resumes on it instead of the relay',
    () =>
      Effect.gen(function* () {
        const relay = yield* serveRelay({})
        const serving = yield* installation({ relayUrl: relay.wsUrl, headStarts: lanFirst })
        assert.deepStrictEqual(
          (yield* serving.invoke(relayStatus, {})).direct.map(reach => reach.kind),
          ['lan'],
          'the serving installation listens on the LAN beside the relay',
        )
        const { paired, deviceId, dialer } = yield* pairOverLan(serving)
        assert.strictEqual(paired.path.kind, 'lan', 'the join raced the LAN reach and won on it')
        assert.deepStrictEqual(
          paired.reaches,
          [{ kind: 'lan', addresses: [paired.path.via] }],
          'the credentials keep the address that won, so a resume can dial it again',
        )

        // The resume a device-side socket makes, on the reach its own credentials carry.
        const credentials = { ...paired }
        const underlying = yield* Socket.WebSocketConstructor
        const socket = RelaySocket.make({ credentials, underlying, carriers: [lanDirectCarrier(dialer)], headStarts: lanFirst })
        const resumed = yield* connect(RelaySocket.url(credentials), { token: credentials.token }).pipe(
          Effect.provideService(Socket.WebSocketConstructor, socket),
        )
        assert.deepStrictEqual((yield* resumed.invoke(threadsList, {})).threads, [], 'the resumed thread answers over the carrier')
        assert.strictEqual(yield* pathOf(serving, deviceId), 'lan', 'the installation serves that resume over the LAN')
      }).pipe(Effect.scoped, Effect.provide(environment)),
    { timeout: 20_000 },
  )

  it.live(
    'takes the relay when the credentials kept no reach, exactly as before',
    () =>
      Effect.gen(function* () {
        const relay = yield* serveRelay({})
        const serving = yield* installation({ relayUrl: relay.wsUrl, headStarts: lanFirst })
        const { paired, deviceId, dialer } = yield* pairOverLan(serving)
        // Credentials stored before the direct carriers existed: no `reaches`, so nothing is raced.
        const credentials = { ...paired, reaches: [] }
        const resumed = yield* connect(RelaySocket.url(credentials), { token: credentials.token }).pipe(
          Effect.provide(RelaySocket.layer(credentials, { carriers: [lanDirectCarrier(dialer)], headStarts: lanFirst })),
        )
        assert.deepStrictEqual((yield* resumed.invoke(threadsList, {})).threads, [])
        assert.strictEqual(yield* pathOf(serving, deviceId), 'relay', 'without a reach the resume takes the relay')
      }).pipe(Effect.scoped, Effect.provide(environment)),
    { timeout: 20_000 },
  )
})
