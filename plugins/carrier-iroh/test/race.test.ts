import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { pairingPlugin } from '@notrecode/pairing'
import { pairingAccept, pairingDecide, pairingOffer, pairingRequests } from '@notrecode/pairing/contracts'
import { PairingDoors, relayCryptoLayer, relayPlugin } from '@notrecode/relay'
import { makeRelayCarriers, RelayCarriers } from '@notrecode/runtime-contracts/relay-carrier'
import { pairByCode } from '@notrecode/relay/client'
import { relayServe, relayStatus } from '@notrecode/relay/contracts'
import { serveRelay } from '@notrecode/relay/node'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import type { Endpoint } from '@number0/iroh'
import { Deferred, Duration, Effect, Exit, Fiber, FileSystem, Layer, Option, Path, Schedule, Scope, Stream } from 'effect'
import { Socket } from 'effect/socket'
import { makeIrohCarrier } from '../src/carrier.ts'
import type { IrohOptions } from '../src/config.ts'
import { irohDirectCarrier } from '../src/direct.ts'
import { type Iroh, loadIroh } from '../src/native.ts'
import { carrierIrohPlugin } from '../src/plugin.ts'

/**
 * The relay's path ladder with the real iroh carrier: an installation that serves through a loopback relay and listens
 * on iroh beside it (relays disabled, loopback only, so no test ever reaches n0), a `code` offer that lists both, and a
 * joiner that races them. The winner runs the same handshake and match code, and both sides report the path it took.
 */

const offline: IrohOptions = { relays: [], bindAddr: '127.0.0.1:0' }

const loaded = await Effect.runPromise(Effect.exit(Effect.promise(loadIroh)))
const iroh = Exit.isSuccess(loaded) ? loaded.value : undefined
const absent = iroh === undefined ? 'this platform has no @number0/iroh prebuild (macOS Intel, plan §10.7), so the iroh race is skipped' : false

const binding = () => {
  if (iroh === undefined) throw new Error('no @number0/iroh binding on this platform')
  return iroh
}

/** The real binding, with every endpoint it binds kept for the test to check `isClosed()`: an observer, not a substitute. */
const observed = (bound: Array<Endpoint>): Iroh => {
  const real = binding()
  // The namespace and the native class's statics are read-only, so the binding is copied and `Endpoint` subclassed.
  class ObservedEndpoint extends real.Endpoint {
    static override builder = () => {
      const made = real.Endpoint.builder()
      const bind = made.bind.bind(made)
      made.bind = async () => {
        const endpoint = await bind()
        bound.push(endpoint)
        return endpoint
      }
      return made
    }
  }
  return { ...real, Endpoint: ObservedEndpoint }
}

const unavailable = async () => undefined

const expandExposure = (options: { readonly expose: ReadonlyArray<string> }) =>
  options.expose.flatMap(entry => (entry === '@default' ? ['devices.self'] : [entry]))

const database = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path

    return SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'relay.db') })
  }).pipe(Effect.provide(NodeServices.layer)),
)

const environment = Layer.mergeAll(database, Socket.layerWebSocketConstructorGlobal, relayCryptoLayer, Layer.effect(RelayCarriers, makeRelayCarriers))

const provided = <A, E, R extends Layer.Success<typeof environment> | Scope.Scope>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(environment))

/** The relay path waits long enough that only a failed iroh dial starts it: a pass never depends on timing. */
const irohFirst = { lan: Duration.zero, iroh: Duration.zero, relay: Duration.seconds(30) }

/** One installation behind a loopback relay with the carrier-iroh plugin loaded from `load`, serving until the scope ends. */
const installation = (load: () => Promise<Iroh | undefined>) =>
  Effect.gen(function* () {
    const relay = yield* serveRelay({})
    const kernel = yield* makeKernel([
      relayPlugin({
        url: relay.wsUrl,
        appUrl: 'https://app.notrecode.test/',
        expandExposure,
        requestDecisionCheck: Duration.millis(20),
        headStarts: irohFirst,
      }),
      pairingPlugin(),
      carrierIrohPlugin({ ...offline, load }),
    ])
    const connected = yield* Deferred.make<void>()
    yield* kernel.stream(relayServe, {}).pipe(
      Stream.runForEach(event => (event._tag === 'Connected' ? Deferred.succeed(connected, undefined) : Effect.void)),
      Effect.forkScoped,
    )
    yield* Deferred.await(connected)

    /** Owner side of a `code` join: wait for the request, then let it in, as `notre get-help` does after comparing codes. */
    const approveNext = (offer: string) =>
      Effect.gen(function* () {
        const requests = yield* kernel
          .invoke(pairingRequests, { method: 'code', offer })
          .pipe(Effect.repeat({ until: rows => rows.length > 0, schedule: Schedule.spaced(Duration.millis(10)) }))
        const request = requests[0]
        if (request === undefined) return yield* Effect.die(new Error('no pairing request'))
        return yield* kernel.invoke(pairingDecide, { method: 'code', request: request.id, allow: true, confirm: true })
      })
    const offerCode = Effect.gen(function* () {
      const offer = yield* kernel.invoke(pairingOffer, { method: 'code', grant: { expose: [] }, ttlSeconds: 600 })

      const code = offer.present.find(present => present.kind === 'code')?.value ?? ''
      return { offer, code, door: Option.getOrThrow(PairingDoors.parse(code)) }
    })
    return { kernel, approveNext, offerCode }
  })

describe.skipIf(absent)('the carrier race with iroh', () => {
  it.live(
    'takes iroh-direct when the offer lists it, and both sides report that path',
    () =>
      provided(
        Effect.gen(function* () {
          const { kernel, approveNext, offerCode } = yield* installation(async () => binding())
          const status = yield* kernel.invoke(relayStatus, {})
          assert.deepStrictEqual(
            status.direct.map(reach => [reach.kind, reach.relayUrl]),
            [['iroh', undefined]],
            'the serving installation listens on iroh beside the relay, with no iroh relay',
          )

          const { offer, code, door } = yield* offerCode
          assert.deepStrictEqual(
            offer.reach.map(reach => reach._tag),
            ['Iroh', 'Relay'],
            'the offer lists the direct carrier first and the relay last',
          )
          assert.deepStrictEqual(door.direct, status.direct, 'the code carries the reach the joiner races')

          // The joiner is this same kernel: `pairing.accept` reads the registered iroh carrier exactly as `notre join` does.
          const joining = yield* Effect.forkChild(kernel.invoke(pairingAccept, { method: 'code', value: code, name: 'helper' }))
          const decided = yield* approveNext(offer.id)
          const accepted = yield* Fiber.join(joining)

          assert.strictEqual(accepted.path.kind, 'iroh-direct', 'the joiner shows the direct path it won on')
          assert.match(accepted.sas, /^[0-9A-Z]{4}-[0-9A-Z]{4}$/u, 'the same match code runs on the winner')
          const seen = (yield* kernel.invoke(relayStatus, {})).devicePaths.find(each => each.deviceId === decided.deviceId)
          assert.strictEqual(seen?.path.kind, 'iroh-direct', 'the installation reports the same path for that device')
          assert.strictEqual(accepted.deviceId, decided.deviceId)
        }),
      ),
    // Two QUIC endpoints, a loopback relay, a handshake and a decision poll on a loaded machine.
    { timeout: 20_000 },
  )

  it.live(
    'falls back to the relay when iroh is unavailable on either side',
    () =>
      provided(
        Effect.gen(function* () {
          // The installation's binding is absent: nothing is registered, nothing listens, the offer lists the relay only.
          const { kernel, approveNext, offerCode } = yield* installation(unavailable)
          assert.deepStrictEqual((yield* kernel.invoke(relayStatus, {})).direct, [])
          const { offer, door } = yield* offerCode
          assert.deepStrictEqual(
            offer.reach.map(reach => reach._tag),
            ['Relay'],
          )
          assert.isUndefined(door.direct)

          // A door that does list iroh, joined from a side whose binding is absent: the dial fails as unavailable and the
          // relay starts at once instead of after its 30 s head start.
          const joining = yield* Effect.forkChild(
            pairByCode({
              door: { ...door, direct: [{ kind: 'iroh', addresses: ['127.0.0.1:9'] }] },
              name: 'intel mac',
              carriers: [irohDirectCarrier(makeIrohCarrier({ settings: offline, load: unavailable }))],
              headStarts: irohFirst,
            }),
          )
          yield* approveNext(offer.id)
          const paired = yield* Fiber.join(joining)
          assert.strictEqual(paired.path.kind, 'relay')
        }),
      ),
    { timeout: 20_000 },
  )

  it.live(
    'closes the iroh endpoint of a losing dial: nothing is left bound once the relay won',
    () =>
      provided(
        Effect.gen(function* () {
          const { approveNext, offerCode } = yield* installation(unavailable)
          const { offer, door } = yield* offerCode
          const bound: Array<Endpoint> = []
          const joining = yield* Effect.forkChild(
            pairByCode({
              // An address nothing answers QUIC on: the iroh dial binds its endpoint and never connects.
              door: { ...door, direct: [{ kind: 'iroh', addresses: ['127.0.0.1:9'] }] },
              name: 'racer',
              carriers: [irohDirectCarrier(makeIrohCarrier({ settings: offline, load: async () => observed(bound) }))],
              // The relay starts 300 ms in (or as soon as the iroh dial gives up): by then the endpoint is bound, so the loser
              // has something to release whether it was interrupted mid-connect or failed on its own.
              headStarts: { lan: Duration.zero, iroh: Duration.zero, relay: Duration.millis(300) },
            }),
          )
          yield* approveNext(offer.id)
          const paired = yield* Fiber.join(joining)
          assert.strictEqual(paired.path.kind, 'relay')
          assert.strictEqual(bound.length, 1, 'the iroh dial ran and bound one endpoint')
          assert.isTrue(
            bound.every(endpoint => endpoint.isClosed()),
            'the losing endpoint is closed',
          )
        }),
      ),
    { timeout: 20_000 },
  )
})
