import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { KeyIdentities, type KeyIdentity } from '@notrecode/runtime-contracts/key-identity'
import { withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { human } from '@notrecode/kernel-test/invocation'
import { makeMembersPlugin } from '@notrecode/members'
import { orgsCreate, threadsShare } from '@notrecode/members/contracts'
import { relayPlugin } from '@notrecode/relay'
import { relayCryptoLayer } from '@notrecode/relay/channel'
import { PairingLinks, pairDevice } from '@notrecode/relay/client'
import { makeRelayPortals, RelayPortals } from '@notrecode/runtime-contracts/relay-portals'
import { devicesList, devicesPair, devicesRevoke, relayServe } from '@notrecode/relay/contracts'
import { serveRelay } from '@notrecode/relay/node'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { threadsCreate } from '@notrecode/threads/contracts'
import { makeNodeHttpServer } from '@notrecode/transport'
import { Deferred, Effect, Exit, Fiber, FileSystem, Layer, Option, Path, Queue, Stream } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { Socket } from 'effect/socket'
import { type PortalAttachEvent, portalsAttach, portalsClose, portalsLink, portalsOpen, portalsPlugin } from '../src/index.ts'

/**
 * `notre portals attach` over the relay: the viewer's installation serves one portal on a loopback listener, and a browser
 * opening it drives the owner's real local app through an end-to-end encrypted portal channel. A real loopback relay, a
 * real paired installation, a real HTTP app: the record framing, the pairing check, close and revoke all count here.
 */

const alice = human('alice')

const database = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path

    return SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'portals.db') })
  }).pipe(Effect.provide(NodeServices.layer)),
)

const environment = Layer.mergeAll(database, NodeServices.layer, Socket.layerWebSocketConstructorGlobal, relayCryptoLayer)

const provided = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.scoped, Effect.provide(environment))

/** The owner's real app: the text a browser reads through the portal. */
const fixturePort = Effect.gen(function* () {
  const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
  yield* server.serve(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest

      if ((request.url.split('?')[0] ?? '') === '/hello') return HttpServerResponse.text('hello through the portal')
      return HttpServerResponse.text('missing', { status: 404 })
    }),
  )

  return Number(new URL(HttpServer.formatAddress(server.address)).port)
})

/** The owner installation: relay + portals + threads, holding the relay's portal registry, serving until the test ends. */
const ownerInstallation = (relay: { readonly wsUrl: string }) =>
  Effect.gen(function* () {
    const registry = yield* makeRelayPortals
    const kernel = yield* makeKernelWithBus([
      threadsPlugin,
      relayPlugin({ url: relay.wsUrl }),
      makeMembersPlugin({ owners: [alice.participant.id] }),
      portalsPlugin({ owner: alice.participant, gateway: false }),
    ]).pipe(Effect.provideService(RelayPortals, registry))
    const connected = yield* Deferred.make<void>()
    // The relay host reads the registry from its serving context, so the same instance rides this stream too.
    yield* kernel.stream(relayServe, {}).pipe(
      Stream.runForEach(event => (event._tag === 'Connected' ? Deferred.succeed(connected, undefined) : Effect.void)),
      Effect.forkScoped,
      Effect.provideService(RelayPortals, registry),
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

const viewerInstallation = (identity: KeyIdentity) =>
  Effect.gen(function* () {
    const webSocket = yield* Socket.WebSocketConstructor
    return yield* makeKernelWithBus([portalsPlugin({ owner: { id: 'viewer', kind: 'human' }, identity, gateway: false, socket: webSocket })])
  })

const createThread = (kernel: KernelShape) => kernel.invoke(threadsCreate, { title: 'Attach fixture' }).pipe(withInvocation(alice))

/** Starts `notre portals attach`, then takes its first event or the failure that ended it, whichever comes first. */
const startAttach = (kernel: KernelShape, link: string) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<PortalAttachEvent>()
    const fiber = yield* kernel.stream(portalsAttach, { link }).pipe(
      Stream.runForEach(event => Queue.offer(events, event)),
      Effect.forkScoped,
    )

    return { events, fiber }
  })

const firstEvent = (started: Effect.Success<ReturnType<typeof startAttach>>) =>
  Effect.raceFirst(
    Queue.take(started.events).pipe(Effect.timeout('10 seconds')),
    Effect.flatMap(Fiber.await(started.fiber), exit => (Exit.isSuccess(exit) ? Effect.never : Effect.die(exit))),
  )

/** `notre portals attach` until its first event: the local URL it serves. */
const attach = (kernel: KernelShape, link: string) => Effect.flatMap(startAttach(kernel, link), firstEvent)

/** The refusal that ends an attach, never a hang: a closed portal or a revoked pairing fails before the first event. */
const attachRefusal = (kernel: KernelShape, link: string) =>
  Effect.flatMap(startAttach(kernel, link), started =>
    Effect.raceFirst(
      Queue.take(started.events).pipe(Effect.andThen(Effect.fail('attach started where it should have been refused'))),
      Effect.flatMap(Fiber.await(started.fiber), exit => (Exit.isSuccess(exit) ? Effect.never : Effect.succeed(exit))),
    ),
  )

describe('portals attach', () => {
  // Item 2 of the owner's round 36: the refusal names the plugin it waits on as data, so the panel offers Enable.
  it.live('a link without the relay plugin is refused with the relay and relay.url as its needs', () =>
    provided(
      Effect.gen(function* () {
        const kernel = yield* makeKernelWithBus([
          threadsPlugin,
          makeMembersPlugin({ owners: [alice.participant.id] }),
          portalsPlugin({ owner: alice.participant, gateway: false }),
        ])
        yield* kernel.invoke(orgsCreate, { id: 'acme', name: 'Acme' }).pipe(withInvocation(alice))
        const port = yield* fixturePort
        const thread = yield* createThread(kernel)
        const portal = yield* kernel.invoke(portalsOpen, { thread: thread.id, port }).pipe(withInvocation(alice))
        const refusal = yield* Effect.flip(kernel.invoke(portalsLink, { id: portal.id }).pipe(withInvocation(alice)))
        assert.strictEqual(refusal._tag, 'PortalRefused')
        assert.deepStrictEqual(refusal._tag === 'PortalRefused' ? refusal.needs : undefined, [{ plugin: 'relay', setting: 'relay.url' }])
      }),
    ),
  )

  it.live(
    'serves the owner’s local app over the relay, then stops when the portal closes',
    () =>
      provided(
        Effect.gen(function* () {
          const relay = yield* serveRelay({})
          const { kernel: owner, registry } = yield* ownerInstallation(relay)
          assert.strictEqual((yield* registry.current).length, 1, 'the portals plugin registered its relay server')
          const viewerIdentity = yield* pairViewer(owner)
          const viewer = yield* viewerInstallation(viewerIdentity)
          const port = yield* fixturePort
          const thread = yield* createThread(owner)
          yield* owner.invoke(threadsShare, { thread: thread.id, with: viewerIdentity.did, rights: ['read'] }).pipe(withInvocation(alice))
          const portal = yield* owner.invoke(portalsOpen, { thread: thread.id, port }).pipe(withInvocation(alice))
          const { link } = yield* owner.invoke(portalsLink, { id: portal.id }).pipe(withInvocation(alice))
          assert.isTrue(link.startsWith('notre-portal:'), 'the link another installation attaches with')

          const listening = yield* attach(viewer, link)
          assert.isDefined(listening, 'attach prints where it serves the portal')
          if (listening === undefined) return
          assert.match(listening.url, /^http:\/\/ptl_[a-z2-7]{12}\.portal\.localhost:\d+$/, 'one distinct origin per portal')
          assert.match(listening.address, /^http:\/\/127\.0\.0\.1:\d+$/, 'the loopback form, for curl and Safari')

          const page = yield* Effect.promise(() => fetch(`${listening.address}/hello`))
          assert.strictEqual(page.status, 200)
          assert.strictEqual(yield* Effect.promise(() => page.text()), 'hello through the portal')

          // Closing the portal ends the open channel: the next request is refused, not forwarded to a dead portal.
          yield* owner.invoke(portalsClose, { id: portal.id, confirm: true }).pipe(withInvocation(alice))
          const afterClose = yield* Effect.promise(() => fetch(`${listening.address}/hello`))
          assert.strictEqual(afterClose.status, 502)
          const closedPage = yield* Effect.promise(() => afterClose.text())
          assert.include(closedPage, 'not reachable')

          // A fresh attach on the closed portal is refused by the owner's own access check.
          const refused = yield* attachRefusal(viewer, link)
          assert.include(JSON.stringify(refused), 'closed')
        }),
      ),
    30_000, // a loopback relay, two installations, a real HTTP app and a paired device: cross-process speed, not a unit test
  )

  it.live(
    'ends the viewer’s channel when the owner revokes it, and refuses a new attach',
    () =>
      provided(
        Effect.gen(function* () {
          const relay = yield* serveRelay({})
          const { kernel: owner, registry } = yield* ownerInstallation(relay)
          assert.strictEqual((yield* registry.current).length, 1, 'the portals plugin registered its relay server')
          const viewerIdentity = yield* pairViewer(owner)
          const viewer = yield* viewerInstallation(viewerIdentity)
          const port = yield* fixturePort
          const thread = yield* createThread(owner)
          yield* owner.invoke(threadsShare, { thread: thread.id, with: viewerIdentity.did, rights: ['read'] }).pipe(withInvocation(alice))
          const portal = yield* owner.invoke(portalsOpen, { thread: thread.id, port }).pipe(withInvocation(alice))
          const { link } = yield* owner.invoke(portalsLink, { id: portal.id }).pipe(withInvocation(alice))
          const listening = yield* attach(viewer, link)
          if (listening === undefined) return assert.fail('attach prints where it serves the portal')
          assert.strictEqual((yield* Effect.promise(() => fetch(`${listening.address}/hello`))).status, 200)

          const listed = yield* owner.invoke(devicesList, {}).pipe(withInvocation(alice))
          const row = listed.devices.find(device => device.did === viewerIdentity.did)
          if (row === undefined) return assert.fail('the viewer installation is paired')
          yield* owner.invoke(devicesRevoke, { id: row.id, confirm: true }).pipe(withInvocation(alice))

          const afterRevoke = yield* Effect.promise(() => fetch(`${listening.address}/hello`))
          assert.strictEqual(afterRevoke.status, 502, 'the open channel ended with the device')
          assert.include(yield* Effect.promise(() => afterRevoke.text()), 'not reachable')

          const refused = yield* attachRefusal(viewer, link)
          assert.include(JSON.stringify(refused), 'revoked')
        }),
      ),
    30_000, // a loopback relay, two installations, a real HTTP app and a revoked paired device: cross-process speed
  )
})
