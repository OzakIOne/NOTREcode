import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { KeyIdentities, type KeyIdentity } from '@notrecode/runtime-contracts/key-identity'
import { makeKernel } from '@notrecode/kernel/kernel'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Deferred, Effect, FileSystem, Layer, Option, Path, Stream } from 'effect'
import { Socket } from 'effect/socket'
import { Bytes, ChannelMessages, ClientAuth, HostAuth, relayCryptoLayer } from '../src/channel.ts'
import { dialRelayCarrier, openChannel, PairingLinks, pairDevice } from '../src/client.ts'
import { makeRelayPortals, PortalChannelRefused, portalRecordBytes, RelayPortals, type RelayPortalServer } from '@notrecode/runtime-contracts/relay-portals'
import { devicesList, devicesPair, devicesRevoke, relayServe } from '../src/contracts.ts'
import { serveRelay } from '../src/node.ts'
import { relayPlugin } from '../src/plugin.ts'

/**
 * A portal channel is the relay carrying one portal's raw records for a paired device: `Resume { channel: 'portal', portal }`
 * opens it, the portals plugin's registered server serves it, and the installation's relay socket must keep carrying every
 * device while a page load goes by (no 4108).
 */

const recordCount = 300
/** One request as the mux would frame it; the echo server sends the same bytes back. */
const requestOf = (index: number) => Bytes.fromText(JSON.stringify({ request: index }))

/** The echo portal the portals plugin will register: it admits the open portal and echoes every record it receives. */
const echoPortal = (admit: (portal: string) => boolean): RelayPortalServer => ({
  admit: ({ portal }) =>
    admit(portal)
      ? Effect.void
      : Effect.fail(
          new PortalChannelRefused({
            reason: `no open portal ${portal} on this installation`,
            hint: 'Open the portal from the thread (notre portals open) and use the link it prints.',
          }),
        ),
  serve: channel =>
    channel.receive.pipe(
      Effect.flatMap(record => channel.send(record)),
      Effect.forever,
      Effect.ignore,
    ),
})

const database = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path

    return SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'relay.db') })
  }).pipe(Effect.provide(NodeServices.layer)),
)

const environment = Layer.mergeAll(database, NodeServices.layer, Socket.layerWebSocketConstructorGlobal, relayCryptoLayer)

const provided = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.scoped, Effect.provide(environment))

/** One installation serving through a loopback relay, its portal registry holding `portals` when given. */
const serving = (options: { readonly relay: { readonly wsUrl: string }; readonly portals?: RelayPortalServer | undefined }) =>
  Effect.gen(function* () {
    const kernel = yield* makeKernel([relayPlugin({ url: options.relay.wsUrl })])
    const connected = yield* Deferred.make<void>()
    yield* kernel.stream(relayServe, {}).pipe(
      Stream.runForEach(event => (event._tag === 'Connected' ? Deferred.succeed(connected, undefined) : Effect.void)),
      Effect.forkScoped,
    )
    yield* Deferred.await(connected)

    return kernel
  })

/** A fresh device, paired through a peer pairing link (no app URL needed), and the pairing it can open portals with. */
const pairedDevice = (kernel: Effect.Success<ReturnType<typeof serving>>, name: string) =>
  Effect.gen(function* () {
    const identities = yield* KeyIdentities
    const device = yield* identities.generate
    const pairing = yield* kernel.invoke(devicesPair, { peer: true })
    const link = Option.getOrThrowWith(PairingLinks.parse(pairing.link), () => new Error('devices.pair returned an unparseable link'))
    yield* pairDevice({ link, name, device })

    return { device, pairing }
  })

/** Starts the installation with the registry in its context, then pairs a device and opens a portal channel as it. */
const installationWithPortal = (options: {
  readonly relay: { readonly wsUrl: string }
  readonly portals?: RelayPortalServer | undefined
  readonly name?: string | undefined
}) =>
  Effect.gen(function* () {
    const registry = yield* makeRelayPortals
    if (options.portals !== undefined) yield* registry.register(options.portals)
    const kernel =
      options.portals === undefined
        ? yield* serving({ relay: options.relay })
        : yield* serving({ relay: options.relay }).pipe(Effect.provideService(RelayPortals, registry))
    const { device, pairing } = yield* pairedDevice(kernel, options.name ?? 'viewer')

    return { kernel, device, pairing }
  })

/** Opens a portal channel as `device` and reads the installation's answer. */
const openPortal = (options: {
  readonly pairing: { readonly relay: string; readonly rendezvous: string; readonly installation: string }
  readonly device: KeyIdentity
  readonly portal: string
}) =>
  Effect.gen(function* () {
    const channel = yield* openChannel({
      carrier: yield* dialRelayCarrier({
        socketUrl: `${options.pairing.relay.replace(/\/+$/, '')}/v1/rendezvous/${options.pairing.rendezvous}?role=client`,
        via: options.pairing.relay,
      }),
      rendezvous: options.pairing.rendezvous,
      installation: options.pairing.installation,
      mode: 'resume',
    })
    yield* channel.send(
      ChannelMessages.encode(ClientAuth, {
        _tag: 'Resume',
        device: options.device.did,
        sig: yield* options.device.sign(ChannelMessages.devicePayload(channel.session.transcriptHash)),
        channel: 'portal',
        portal: options.portal,
      }),
    )
    const answer = yield* Effect.flatMap(channel.next, ChannelMessages.decode(HostAuth))

    return { channel, answer }
  })

/** Reads whole records until `count` arrived. */
const readRecords = <E>(channel: { readonly next: Effect.Effect<Uint8Array, E> }, count: number) =>
  Effect.gen(function* () {
    const records: Array<Uint8Array> = []
    while (records.length < count) records.push(yield* channel.next)

    return records
  })

describe('relay portal channel', () => {
  // A loopback relay, a real installation, its encrypted channel, a registered portal server and 300 request/response
  // records: the pages a browser loads through `notre portals attach`, at the size one muxed record carries.
  it.live(
    'carries 300 portal records through the relay and keeps the installation connected',
    () =>
      provided(
        Effect.gen(function* () {
          const relay = yield* serveRelay({})
          const { kernel, device, pairing } = yield* installationWithPortal({
            relay,
            portals: echoPortal(portal => portal === 'ptl_live'),
          })
          const opened = yield* openPortal({ pairing, device, portal: 'ptl_live' })
          assert.strictEqual(opened.answer._tag, 'Resumed')

          for (let index = 0; index < recordCount; index += 1) yield* opened.channel.send(requestOf(index))
          const echoed = yield* readRecords(opened.channel, recordCount)
          assert.deepStrictEqual(
            echoed.map(record => Bytes.toText(record)),
            Array.from({ length: recordCount }, (_, index) => Bytes.toText(requestOf(index))),
            'every portal record arrives, in order',
          )

          // The channel and the installation's socket are still there after the burst.
          yield* opened.channel.send(Bytes.fromText('still-alive'))
          assert.strictEqual(Bytes.toText(yield* opened.channel.next), 'still-alive')
          assert.strictEqual((yield* relay.connections).host, 1, 'the installation never reconnected: its socket was not closed')

          // Revoking the device ends its open portal channel at once, not on its next handshake.
          const listed = yield* kernel.invoke(devicesList, {})
          const row = listed.devices.find(candidate => candidate.did === device.did)
          if (row === undefined) return assert.fail('the device is paired')
          yield* kernel.invoke(devicesRevoke, { id: row.id, confirm: true })
          const closed = yield* Effect.flip(opened.channel.next)
          assert.include(JSON.stringify(closed), 'revoked', 'the open portal channel ends when the device is revoked')
        }),
      ),
    20_000,
  )

  it.live(
    'refuses an unpaired device and a portal the registry does not admit',
    () =>
      provided(
        Effect.gen(function* () {
          const relay = yield* serveRelay({})
          const { device, pairing } = yield* installationWithPortal({ relay, portals: echoPortal(portal => portal === 'ptl_live') })

          // A closed (or never-opened) portal is refused before the device is told it is in.
          const closed = yield* openPortal({ pairing, device, portal: 'ptl_closed' })
          assert.strictEqual(closed.answer._tag, 'Refused')
          assert.include(closed.answer._tag === 'Refused' ? closed.answer.reason : '', 'no open portal')

          // A record over the 16 KiB cap ends the channel instead of reaching the portal: the iroh carrier could not carry it.
          const oversized = yield* openPortal({ pairing, device, portal: 'ptl_live' })
          assert.strictEqual(oversized.answer._tag, 'Resumed')
          yield* oversized.channel.send(new Uint8Array(portalRecordBytes + 1))
          const ended = yield* Effect.flip(oversized.channel.next)
          assert.include(JSON.stringify(ended), 'portal channel closed')

          // A device that never paired cannot borrow a portal channel: the host refuses the handshake.
          const identities = yield* KeyIdentities
          const stranger = yield* identities.generate
          const refused = yield* Effect.flip(openPortal({ pairing, device: stranger, portal: 'ptl_live' }))
          assert.include(JSON.stringify(refused), 'not paired')
        }),
      ),
    20_000,
  )

  it.live(
    'refuses portal channels when no portals plugin is registered',
    () =>
      provided(
        Effect.gen(function* () {
          const relay = yield* serveRelay({})
          const { device, pairing } = yield* installationWithPortal({ relay })
          const refused = yield* openPortal({ pairing, device, portal: 'ptl_live' })
          assert.strictEqual(refused.answer._tag, 'Refused')
          assert.include(refused.answer._tag === 'Refused' ? refused.answer.reason : '', 'notre plugins enable portals')
        }),
      ),
    20_000,
  )
})
