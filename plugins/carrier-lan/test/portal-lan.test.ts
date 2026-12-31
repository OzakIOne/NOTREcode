import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { KeyIdentities, type KeyIdentity } from '@notrecode/runtime-contracts/key-identity'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { makeMembersPlugin } from '@notrecode/members'
import { orgsCreate, threadsShare } from '@notrecode/members/contracts'
import { portalsAttach, type PortalAttachEvent, portalsAudit, portalsClose, portalsLink, portalsOpen, portalsPlugin } from '@notrecode/portals'
import { PortalLinks } from '@notrecode/portals/attach'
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
 * A portal over the LAN: the owner's `notre portals link` lists the addresses it answers on, and `notre portals attach`
 * races them in front of the relay, so two installations on one network forward the page directly. Both sides run the
 * same portal channel, the same end-to-end handshake and the same access check; only the carrier differs, and the audit
 * says which one carried the connection.
 */

/** Only a reach that works can win: the relay's rung would win past this test's budget, not the race. */
const alice: Invocation = { participant: { id: 'alice', kind: 'human' }, scope: {}, correlationId: 'corr-alice' }

const database = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path

    return SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'portal-lan.db') })
  }).pipe(Effect.provide(NodeServices.layer)),
)

const environment = Layer.mergeAll(database, NodeServices.layer, Socket.layerWebSocketConstructorGlobal, relayCryptoLayer)

const provided = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.scoped, Effect.provide(environment))

/**
 * The owner's real app: the text a browser reads through the portal. `/slow` answers only when the test releases it, so a
 * request can be held open across the portal while the owner does something else.
 */
const fixturePort = (options: { readonly release?: Deferred.Deferred<void> | undefined } = {}) =>
  Effect.gen(function* () {
    const release = options.release ?? (yield* Deferred.make<void>())
    const asked = yield* Deferred.make<void>()
    const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
    yield* server.serve(
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const path = request.url.split('?')[0] ?? ''
        if (path === '/hello') return HttpServerResponse.text('hello through the LAN')
        if (path === '/slow') {
          yield* Deferred.succeed(asked, undefined)
          yield* Deferred.await(release)
          return HttpServerResponse.text('hello slowly')
        }

        return HttpServerResponse.text('missing', { status: 404 })
      }),
    )

    return { port: Number(new URL(HttpServer.formatAddress(server.address)).port), asked }
  })

/** The owner installation: relay, portals, members, threads and the LAN carrier, listening beside the relay. */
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
    // The LAN listener and the portal registry arrive in the serving context, so the same instances serve this stream.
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

/** A fresh installation key for the viewer, paired with the owner as a peer; its device row is what the owner checks. */
const pairViewer = (kernel: KernelShape) =>
  Effect.gen(function* () {
    const identities = yield* KeyIdentities
    const device: KeyIdentity = yield* identities.generate
    const pairing = yield* kernel.invoke(devicesPair, { peer: true }).pipe(withInvocation(alice))
    const link = Option.getOrThrowWith(PairingLinks.parse(pairing.link), () => new Error('devices.pair returned an unparseable link'))
    yield* pairDevice({ link, name: 'viewer', device })

    return device
  })

/** The viewer's installation: its own relay client, the portals plugin, and the LAN carrier it dials the owner with. */
const viewerInstallation = (identity: KeyIdentity) =>
  Effect.gen(function* () {
    const webSocket = yield* Socket.WebSocketConstructor
    const carriers = yield* makeRelayCarriers
    return yield* makeKernelWithBus([
      portalsPlugin({ owner: { id: 'viewer', kind: 'human' }, identity, gateway: false, socket: webSocket }),
      carrierLanPlugin({ bindAddr: '127.0.0.1:0' }),
    ]).pipe(Effect.provideService(RelayCarriers, carriers))
  })

const createThread = (kernel: KernelShape) => kernel.invoke(threadsCreate, { title: 'Portal over the LAN' }).pipe(withInvocation(alice))

/** Starts `notre portals attach`, then takes its first event or the failure that ended it, whichever comes first. */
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

/** The whole path at once: the owner opens a portal, links it, and the viewer attaches and serves it. */
const portalAcrossLan = (port: number) =>
  Effect.gen(function* () {
    const relay = yield* serveRelay({})
    const { kernel: owner } = yield* ownerInstallation(relay)
    const viewerIdentity = yield* pairViewer(owner)
    const viewer = yield* viewerInstallation(viewerIdentity)
    const thread = yield* createThread(owner)
    yield* owner.invoke(threadsShare, { thread: thread.id, with: viewerIdentity.did, rights: ['read'] }).pipe(withInvocation(alice))
    const portal = yield* owner.invoke(portalsOpen, { thread: thread.id, port }).pipe(withInvocation(alice))
    const { link } = yield* owner.invoke(portalsLink, { id: portal.id }).pipe(withInvocation(alice))
    const listening = yield* attach(viewer, link)
    if (listening === undefined) return yield* Effect.die(new Error('attach printed nowhere to serve the portal'))

    return { owner, viewerIdentity, thread, portal, listening }
  })

describe('a portal over the LAN carrier', () => {
  it.live(
    'attaches on the reach the link lists, and the audit names that carrier',
    () =>
      provided(
        Effect.gen(function* () {
          const relay = yield* serveRelay({})
          const { kernel: owner, registry } = yield* ownerInstallation(relay)
          assert.strictEqual((yield* registry.current).length, 1, 'the portals plugin registered its relay server')
          const viewerIdentity = yield* pairViewer(owner)
          const viewer = yield* viewerInstallation(viewerIdentity)
          const app = yield* fixturePort()
          const thread = yield* createThread(owner)
          yield* owner.invoke(threadsShare, { thread: thread.id, with: viewerIdentity.did, rights: ['read'] }).pipe(withInvocation(alice))
          const portal = yield* owner.invoke(portalsOpen, { thread: thread.id, port: app.port }).pipe(withInvocation(alice))
          const { link } = yield* owner.invoke(portalsLink, { id: portal.id }).pipe(withInvocation(alice))

          const parsed = Option.getOrThrowWith(PortalLinks.parse(link), () => new Error('portals.link printed an unparseable link'))
          assert.deepStrictEqual(
            parsed.reaches.map(reach => reach.kind),
            ['lan'],
            'the link lists the LAN reach the owner listens on, so the viewer can race it',
          )

          const listening = yield* attach(viewer, link)
          if (listening === undefined) return assert.fail('attach prints where it serves the portal')
          const page = yield* Effect.promise(() => fetch(`${listening.address}/hello`))
          assert.strictEqual(page.status, 200)
          assert.strictEqual(yield* Effect.promise(() => page.text()), 'hello through the LAN', 'the page crossed the portal channel')

          yield* owner.invoke(portalsClose, { id: portal.id, confirm: true }).pipe(withInvocation(alice), Effect.timeout('5 seconds'))
          const closedPage = yield* Effect.promise(() => fetch(`${listening.address}/after-close`, { signal: AbortSignal.timeout(2000) }))
          assert.strictEqual(closedPage.status, 502)
          const events = yield* owner.invoke(portalsAudit, { thread: thread.id }).pipe(withInvocation(alice))
          const connected = events.filter(event => event.kind === 'connected' && event.participant === viewerIdentity.did)
          assert.deepStrictEqual(
            connected.map(event => event.carrier),
            ['lan'],
            'the audit names the carrier the portal channel actually took',
          )
        }),
      ),
    30_000, // a loopback relay, two installations, a real HTTP app and a paired device: cross-process speed
  )

  it.live(
    'answers a request waiting on the channel when the owner closes the portal',
    () =>
      provided(
        Effect.gen(function* () {
          const release = yield* Deferred.make<void>()
          const app = yield* fixturePort({ release })
          const { owner, portal, listening } = yield* portalAcrossLan(app.port)
          // A request the local app holds open: its head has not crossed the channel yet, so the viewer is waiting on it.
          const waiting = yield* Effect.forkChild(Effect.promise(() => fetch(`${listening.address}/slow`, { signal: AbortSignal.timeout(8_000) })))
          yield* Deferred.await(app.asked)
          yield* owner.invoke(portalsClose, { id: portal.id, confirm: true }).pipe(withInvocation(alice), Effect.timeout('5 seconds'))
          const answered = yield* Fiber.await(waiting).pipe(Effect.timeoutOption('4 seconds'), Effect.ensuring(Deferred.succeed(release, undefined)))
          if (Option.isNone(answered)) return assert.fail('the waiting request fails when the portal closes, instead of hanging until its browser gives up')
          const page = yield* Exit.isSuccess(answered.value) ? Effect.succeed(answered.value.value) : Effect.die(answered.value)
          const body = yield* Effect.promise(() => page.text())
          assert.strictEqual(page.status, 502, 'the viewer reads a refusal page for the request it had in flight')
          assert.include(body, 'the portal closed', 'the refusal names the closed portal, so the viewer knows to ask for a new link')
        }),
      ),
    30_000,
  )
})
