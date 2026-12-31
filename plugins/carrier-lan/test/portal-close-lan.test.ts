import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { KeyIdentities, type KeyIdentity } from '@notrecode/runtime-contracts/key-identity'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { makeMembersPlugin } from '@notrecode/members'
import { orgsCreate, threadsShare } from '@notrecode/members/contracts'
import { portalsAttach, type PortalAttachEvent, portalsAudit, portalsClose, portalsLink, portalsOpen, portalsPlugin } from '@notrecode/portals'
import { relayPlugin } from '@notrecode/relay'
import { makeRelayCarriers, RelayCarriers } from '@notrecode/runtime-contracts/relay-carrier'
import { relayCryptoLayer } from '@notrecode/relay/channel'
import { PairingLinks, pairDevice } from '@notrecode/relay/client'
import { makeRelayPortals, RelayPortals } from '@notrecode/runtime-contracts/relay-portals'
import { devicesPair, relayServe } from '@notrecode/relay/contracts'
import { serveRelay } from '@notrecode/relay/node'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { threadsCreate } from '@notrecode/threads/contracts'
import { makeNodeHttpServer } from '@notrecode/transport'
import { Deferred, Effect, Exit, Fiber, FileSystem, Layer, Option, Path, Queue, Stream } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { Socket } from 'effect/socket'
import { carrierLanPlugin } from '../src/plugin.ts'

/**
 * A portal closed from the owner's installation, while a viewer holds a LAN channel to it and waits on a request: the
 * viewer must read the portal's closed answer at once. The channel is asserted to be the LAN one (the audit names the
 * carrier), so the answer has to cross the LAN socket; the relay's WebSocket is not in this path, and a fix that only
 * closes the socket leaves the request to a connection reset rather than to the portal's own reason.
 */

const alice: Invocation = { participant: { id: 'alice', kind: 'human' }, scope: {}, correlationId: 'corr-alice' }

const database = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path

    return SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'portal-close-lan.db') })
  }).pipe(Effect.provide(NodeServices.layer)),
)

const environment = Layer.mergeAll(database, NodeServices.layer, Socket.layerWebSocketConstructorGlobal, relayCryptoLayer)

const provided = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.scoped, Effect.provide(environment))

/** The owner's local app: `/slow` answers only when the test releases it, so a request stays in flight across the portal. */
const fixturePort = () =>
  Effect.gen(function* () {
    const release = yield* Deferred.make<void>()
    const asked = yield* Deferred.make<void>()
    const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
    yield* server.serve(
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const path = request.url.split('?')[0] ?? ''
        if (path === '/slow') {
          yield* Deferred.succeed(asked, undefined)
          yield* Deferred.await(release)
          return HttpServerResponse.text('hello slowly')
        }

        return HttpServerResponse.text('hello through the LAN')
      }),
    )

    return { port: Number(new URL(HttpServer.formatAddress(server.address)).port), asked, release }
  })

const ownerInstallation = (relay: { readonly wsUrl: string }) =>
  Effect.gen(function* () {
    const carriers = yield* makeRelayCarriers
    const registry = yield* makeRelayPortals
    const kernel = yield* makeKernelWithBus([
      threadsPlugin,
      relayPlugin({ url: relay.wsUrl }),
      makeMembersPlugin({ owners: [alice.participant.id] }),
      portalsPlugin({ owner: alice.participant, gateway: false }),
      carrierLanPlugin({ bindAddr: '127.0.0.1:0' }),
    ]).pipe(Effect.provideService(RelayPortals, registry), Effect.provideService(RelayCarriers, carriers))
    const connected = yield* Deferred.make<void>()
    yield* kernel.stream(relayServe, {}).pipe(
      Stream.runForEach(event => (event._tag === 'Connected' ? Deferred.succeed(connected, undefined) : Effect.void)),
      Effect.forkScoped,
      Effect.provideService(RelayPortals, registry),
      Effect.provideService(RelayCarriers, carriers),
    )
    yield* Deferred.await(connected)
    yield* kernel.invoke(orgsCreate, { id: 'acme', name: 'Acme' }).pipe(withInvocation(alice))

    return { kernel, registry }
  })

const pairViewer = (kernel: KernelShape) =>
  Effect.gen(function* () {
    const identities = yield* KeyIdentities
    const device: KeyIdentity = yield* identities.generate
    const pairing = yield* kernel.invoke(devicesPair, { peer: true }).pipe(withInvocation(alice))
    const link = Option.getOrThrowWith(PairingLinks.parse(pairing.link), () => new Error('devices.pair returned an unparseable link'))
    yield* pairDevice({ link, name: 'viewer', device })

    return device
  })

const viewerInstallation = (identity: KeyIdentity) =>
  Effect.gen(function* () {
    const webSocket = yield* Socket.WebSocketConstructor
    const carriers = yield* makeRelayCarriers
    return yield* makeKernelWithBus([
      portalsPlugin({ owner: { id: 'viewer', kind: 'human' }, identity, gateway: false, socket: webSocket }),
      carrierLanPlugin({ bindAddr: '127.0.0.1:0' }),
    ]).pipe(Effect.provideService(RelayCarriers, carriers))
  })

const attach = (kernel: KernelShape, link: string) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<PortalAttachEvent>()
    const fiber = yield* kernel.stream(portalsAttach, { link }).pipe(
      Stream.runForEach(event => Queue.offer(events, event)),
      Effect.forkScoped,
    )
    return yield* Effect.raceFirst(
      Queue.take(events).pipe(Effect.timeout('15 seconds')),
      Effect.flatMap(Fiber.await(fiber), exit => (Exit.isSuccess(exit) ? Effect.never : Effect.die(exit))),
    )
  })

/** The owner and a paired viewer, the portal open over `port`, the viewer attached: all three handles the test needs. */
const portalAcrossLan = (port: number) =>
  Effect.gen(function* () {
    const relay = yield* serveRelay({})
    const { kernel: owner } = yield* ownerInstallation(relay)
    const viewerIdentity = yield* pairViewer(owner)
    const viewer = yield* viewerInstallation(viewerIdentity)
    const thread = yield* owner.invoke(threadsCreate, { title: 'Portal close over the LAN' }).pipe(withInvocation(alice))
    yield* owner.invoke(threadsShare, { thread: thread.id, with: viewerIdentity.did, rights: ['read'] }).pipe(withInvocation(alice))
    const portal = yield* owner.invoke(portalsOpen, { thread: thread.id, port }).pipe(withInvocation(alice))
    const { link } = yield* owner.invoke(portalsLink, { id: portal.id }).pipe(withInvocation(alice))
    const listening = yield* attach(viewer, link)
    if (listening === undefined) return yield* Effect.die(new Error('attach printed nowhere to serve the portal'))

    return { owner, viewerIdentity, thread, portal, listening }
  })

describe('a portal closed while a viewer holds a LAN channel', () => {
  it.live(
    'answers the request the viewer had in flight on that channel',
    () =>
      provided(
        Effect.gen(function* () {
          const app = yield* fixturePort()
          const { owner, viewerIdentity, thread, portal, listening } = yield* portalAcrossLan(app.port)

          const audit = yield* owner.invoke(portalsAudit, { thread: thread.id }).pipe(withInvocation(alice))
          assert.deepStrictEqual(
            audit.filter(event => event.kind === 'connected' && event.participant === viewerIdentity.did).map(event => event.carrier),
            ['lan'],
            'the viewer holds the portal over the LAN carrier, so the close has to end that socket',
          )

          // A request the owner's local app holds open: the viewer waits on the answer across the LAN channel.
          const settled = yield* Deferred.make<Response>()
          yield* Effect.forkChild(
            Effect.promise(() => fetch(`${listening.address}/slow`, { signal: AbortSignal.timeout(20_000) })).pipe(
              Effect.flatMap(page => Deferred.succeed(settled, page)),
            ),
          )
          yield* Deferred.await(app.asked)

          yield* owner.invoke(portalsClose, { id: portal.id, confirm: true }).pipe(withInvocation(alice), Effect.timeout('5 seconds'))

          const answered = yield* Deferred.await(settled).pipe(Effect.timeoutOption('8 seconds'), Effect.ensuring(Deferred.succeed(app.release, undefined)))
          if (Option.isNone(answered))
            return assert.fail('a request in flight on the LAN channel answers when the portal closes, not when its browser gives up')
          const page = answered.value
          const body = yield* Effect.promise(() => page.text())
          assert.strictEqual(page.status, 502, 'the viewer reads a refusal page for the request it had in flight')
          assert.include(body, 'the portal closed', 'the refusal names the closed portal, so the viewer knows to ask for a new link')
        }),
      ),
    30_000,
  )
})
