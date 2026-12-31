import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { EventBus, EventBuses } from '@notrecode/events-bus'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { human } from '@notrecode/kernel-test/invocation'
import { makeMembersPlugin } from '@notrecode/members'
import { orgsCreate, threadsShare } from '@notrecode/members/contracts'
import { relayPlugin } from '@notrecode/relay'
import { makeRelayPortals, RelayPortals, type RelayPortalsShape } from '@notrecode/runtime-contracts/relay-portals'
import { devicesPair, relayPair, relayServe, relayStatus } from '@notrecode/relay/contracts'
import { serveRelay } from '@notrecode/relay/node'
import { SqlitePlatform } from '@notrecode/storage-test/database'
import { threadsPlugin } from '@notrecode/threads'
import { threadsCreate } from '@notrecode/threads/contracts'
import { makeNodeHttpServer } from '@notrecode/transport'
import { type Browser, type Page, chromium } from '@playwright/test'
import { Context, Deferred, Effect, Exit, Fiber, FileSystem, Layer, Path, Queue, Stream } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { Socket } from 'effect/socket'
import { writeScreenshotReported } from '@notrecode/web-testing'
import { type PortalAttachEvent, portalsAttach, portalsClose, portalsConnect, portalsLink, portalsOpen, portalsPlugin } from '../src/index.ts'

/**
 * A portal through two installations, in a real browser: the owner installation opens a portal on a dev server's port,
 * the viewer installation — a paired device with the thread's read grant — attaches the `notre-portal:` link and serves it
 * on its own loopback listener, and Chromium opens that listener. The page arrives through the relay, its hot-reload
 * WebSocket connects through the relay and the greeting the dev server sends on connect reaches the page unmangled.
 * Closing the portal on the owner ends the open socket in the viewer's browser with the portal's own close message, and
 * the next navigation gets the refusal page instead of the dev server. A third paired installation the thread was never
 * shared with is refused before its first byte: the owner's thread-reader check, proven against a real relay channel.
 * `NOTRECODE_SCREENSHOTS=1` writes `plugins/portals/artifacts/two-installations-*.png`.
 */

const alice = human('alice', { correlationId: 'portal-two-installations' })

const screenshots = globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1'

const viewports = [
  { name: 'desktop', width: 1280, height: 800, touch: false },
  { name: 'phone', width: 390, height: 844, touch: true },
] as const

/**
 * The viewer's dev server page: it opens the app's hot-reload socket and writes whatever arrives into the document, so the
 * test reads the greeting the way a person reads it. Vite's HMR client is the shape being carried: one socket, one
 * greeting on connect, a close when the app goes away.
 */
const devServerPage = [
  '<!doctype html><html><head><meta charset="utf-8"><title>Dev server</title></head>',
  '<body><h1>Portal fixture dev server</h1>',
  '<p id="hmr-status" data-state="waiting">waiting for the hot-reload socket</p>',
  '<script>',
  'const status = document.getElementById("hmr-status")',
  'const socket = new WebSocket("ws://" + location.host + "/hmr")',
  'socket.addEventListener("message", event => {',
  '  status.dataset.state = "message"',
  '  status.dataset.message = String(event.data)',
  '  status.textContent = "hot reload: " + String(event.data)',
  '})',
  'socket.addEventListener("close", event => {',
  '  status.dataset.state = "closed"',
  '  status.dataset.closed = String(event.code) + " " + String(event.reason)',
  '  status.textContent = "hot reload closed: " + String(event.code) + " " + String(event.reason)',
  '})',
  '</script></body></html>',
].join('\n')

/** One hot-reload socket: the greeting on connect, then echo, which is what a dev server's socket does. */
const hmrSocket = (socket: Socket.Socket) =>
  Effect.scoped(
    Effect.gen(function* () {
      const reader = yield* socket.reader
      const writer = yield* socket.writer
      yield* writer.write(JSON.stringify({ type: 'connected' }))
      for (;;) {
        const frames = yield* reader.pull
        for (const frame of frames) yield* writer.write(frame)
      }
    }).pipe(
      Effect.catchTag('SocketError', () => Effect.void),
      Effect.as(HttpServerResponse.empty()),
    ),
  )

/** The owner's dev server on a free loopback port: the page the viewer reads, and the socket that greets on connect. */
const devServerPort = Effect.gen(function* () {
  const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
  yield* server.serve(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      if (request.headers.upgrade?.toLowerCase() === 'websocket') return yield* hmrSocket(yield* request.upgrade)

      return HttpServerResponse.html(devServerPage)
    }),
  )

  return Number(new URL(HttpServer.formatAddress(server.address)).port)
})

/**
 * One installation: its own database file and key, as a second machine has. The database is built once and provided to
 * every call the installation serves, so the connection its plugins read on setup is the one their operations use.
 */
interface Installation {
  readonly kernel: KernelShape
  /** The services the installation's operations resolve: its database, plus the owner's relay portal registry. */
  readonly context: Context.Context<never>
}

const install = (options: {
  readonly plugins: Parameters<typeof makeKernel>[0]
  readonly filename: string
  /** The relay's portal registry, on the installation that serves portals: its plugin registers there on setup. */
  readonly registry?: RelayPortalsShape | undefined
}) =>
  Effect.gen(function* () {
    const database = yield* Layer.build(SqlitePlatform.node({ filename: options.filename }))
    const withBus = Context.add(database, EventBus, yield* EventBuses.inProcess())
    const context = options.registry === undefined ? withBus : Context.add(withBus, RelayPortals, options.registry)
    const kernel = yield* makeKernel(options.plugins).pipe(Effect.provide(context))

    return { kernel, context } satisfies Installation
  })

/** The owner installation: threads, membership, the relay it holds, and the portals it serves over that relay. */
const ownerInstallation = (options: { readonly relay: { readonly wsUrl: string }; readonly filename: string }) =>
  Effect.gen(function* () {
    const registry = yield* makeRelayPortals
    const installation = yield* install({
      filename: options.filename,
      registry,
      plugins: [
        threadsPlugin,
        relayPlugin({ url: options.relay.wsUrl }),
        makeMembersPlugin({ owners: [alice.participant.id] }),
        portalsPlugin({ owner: alice.participant, gateway: false }),
      ],
    })
    const context = installation.context
    const connected = yield* Deferred.make<void>()
    // The relay host reads the registry from its serving context, so the same instance rides this stream too.
    yield* installation.kernel.stream(relayServe, {}).pipe(
      Stream.runForEach(event => (event._tag === 'Connected' ? Deferred.succeed(connected, undefined) : Effect.void)),
      Effect.provide(context),
      Effect.forkScoped,
    )
    yield* Deferred.await(connected)
    assert.strictEqual((yield* registry.current).length, 1, 'the portals plugin registered its relay server')
    yield* installation.kernel.invoke(orgsCreate, { id: 'acme', name: 'Acme' }).pipe(withInvocation(alice), Effect.provide(context))

    return installation
  })

/** A second installation: its own key in its own database, the relay it pairs through, and the portals it attaches. */
const viewerInstallation = (options: {
  readonly relay: { readonly wsUrl: string }
  readonly filename: string
  readonly socket: Socket.WebSocketConstructor['Service']
}) =>
  install({
    filename: options.filename,
    plugins: [relayPlugin({ url: options.relay.wsUrl }), portalsPlugin({ owner: { id: 'viewer', kind: 'human' }, gateway: false, socket: options.socket })],
  })

/**
 * Pairs `viewer` with the owner the way two machines pair: the owner mints a peer link, the second installation proves
 * its own installation key with `relay.pair`, and the did the owner then lists as a device is that key.
 */
const pairInstallation = (options: { readonly owner: Installation; readonly peer: Installation }) =>
  Effect.gen(function* () {
    const pairing = yield* options.owner.kernel.invoke(devicesPair, { peer: true }).pipe(withInvocation(alice), Effect.provide(options.owner.context))
    assert.isAbove(pairing.link.length, 0, 'devices.pair prints the link the other installation pairs with')
    yield* options.peer.kernel.invoke(relayPair, { link: pairing.link }).pipe(Effect.provide(options.peer.context))
    const status = yield* options.peer.kernel.invoke(relayStatus, {}).pipe(Effect.provide(options.peer.context))

    return status.installation
  })

/** What one `notre portals attach` answered: the listener it serves, or the refusal that ended its stream first. */
type AttachOutcome = { readonly _tag: 'Served'; readonly event: PortalAttachEvent } | { readonly _tag: 'Refused'; readonly reason: string }

/**
 * `notre portals attach`, read to its first outcome: the local origin the browser opens, or the owner's refusal — never a
 * wait on a stream that will not print one. The fiber keeps serving after a `Served`, which is what the portal does.
 */
const attachOutcome = (viewer: Installation, link: string) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<PortalAttachEvent>()
    const fiber = yield* viewer.kernel.stream(portalsAttach, { link }).pipe(
      Stream.runForEach(event => Queue.offer(events, event)),
      Effect.provide(viewer.context),
      Effect.forkScoped,
    )
    return yield* Effect.raceFirst(
      Queue.take(events).pipe(Effect.map(event => ({ _tag: 'Served', event }) satisfies AttachOutcome)),
      Effect.flatMap(Fiber.await(fiber), exit => Effect.succeed({ _tag: 'Refused', reason: JSON.stringify(exit) } satisfies AttachOutcome)),
    ).pipe(Effect.timeout('60 seconds'))
  })

/** Chromium, closed with the test's scope. */
const launchBrowser = Effect.acquireRelease(
  Effect.promise(() => chromium.launch()),
  (browser: Browser) => Effect.promise(() => browser.close()),
)

/** One page on a portal listener: page errors are collected for the test's final assertion. */
const openPortalPage = (options: {
  readonly browser: Browser
  readonly errors: Array<string>
  readonly viewport: (typeof viewports)[number]
  readonly address: string
}) =>
  Effect.promise(async () => {
    const page = await options.browser.newPage({
      viewport: { width: options.viewport.width, height: options.viewport.height },
      reducedMotion: 'reduce',
      hasTouch: options.viewport.touch,
      isMobile: options.viewport.touch,
    })
    page.on('pageerror', error => options.errors.push(error.message))
    page.on('console', message => {
      if (message.type() === 'error') options.errors.push(message.text())
    })
    await page.goto(`${options.address}/`)
    return page
  })

/** Waits on a DOM signal; the test's own deadline bounds a hung run, so this wait has no timeout of its own. */
const seeState = (page: Page, state: 'message' | 'closed') => Effect.promise(() => page.locator(`#hmr-status[data-state="${state}"]`).waitFor({ timeout: 0 }))

const attributeOf = (page: Page, name: string) => Effect.promise(() => page.locator('#hmr-status').getAttribute(name))

const shot = (page: Page, name: string) =>
  Effect.gen(function* () {
    if (!screenshots) return
    const path = yield* Path.Path
    const directory = path.resolve(import.meta.dirname, '..', 'artifacts')
    const fs = yield* FileSystem.FileSystem
    yield* fs.makeDirectory(directory, { recursive: true })
    const bytes = yield* Effect.promise(() => page.screenshot({ fullPage: true, animations: 'disabled' }))
    yield* writeScreenshotReported({ file: path.join(directory, name), bytes })
  })

describe('web: a portal through two installations', () => {
  it.live(
    'loads the owner’s dev server in the viewer’s Chromium, carries its hot-reload greeting, ends on close and refuses a non-reader',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-portal-two-' })
        const socket = yield* Socket.WebSocketConstructor
        const relay = yield* serveRelay({})
        const owner = yield* ownerInstallation({ relay, filename: path.join(scratch, 'owner.sqlite') })
        const viewer = yield* viewerInstallation({ relay, filename: path.join(scratch, 'viewer.sqlite'), socket })
        const stranger = yield* viewerInstallation({ relay, filename: path.join(scratch, 'stranger.sqlite'), socket })
        const viewerDid = yield* pairInstallation({ owner, peer: viewer })
        const strangerDid = yield* pairInstallation({ owner, peer: stranger })
        assert.notStrictEqual(viewerDid, strangerDid, 'each installation proves its own key')

        const port = yield* devServerPort
        const thread = yield* owner.kernel.invoke(threadsCreate, { title: 'Two installations' }).pipe(withInvocation(alice), Effect.provide(owner.context))
        yield* owner.kernel
          .invoke(threadsShare, { thread: thread.id, with: viewerDid, rights: ['read'] })
          .pipe(withInvocation(alice), Effect.provide(owner.context))
        const portal = yield* owner.kernel
          .invoke(portalsOpen, { thread: thread.id, port, title: 'Dev server' })
          .pipe(withInvocation(alice), Effect.provide(owner.context))
        const { link } = yield* owner.kernel.invoke(portalsLink, { id: portal.id }).pipe(withInvocation(alice), Effect.provide(owner.context))

        // The viewer's installation serves the portal; the browser opens that listener, not the owner's machine.
        const served = yield* attachOutcome(viewer, link)
        assert.strictEqual(served._tag, 'Served', 'the paired reader attaches the portal it may read')
        if (served._tag === 'Refused') return assert.fail(served.reason)
        const listening = served.event
        assert.match(listening.address, /^http:\/\/127\.0\.0\.1:\d+$/)

        // A paired installation the thread was never shared with: the owner's one access check — the same one every
        // carrier runs before its first record — refuses it, so no browser could load the portal through it at all.
        const connectAsStranger = yield* Effect.exit(
          owner.kernel.invoke(portalsConnect, { id: portal.id }).pipe(withInvocation(human(strangerDid)), Effect.provide(owner.context)),
        )
        assert.isTrue(Exit.isFailure(connectAsStranger), 'a non-reader cannot connect to the portal')
        assert.include(JSON.stringify(connectAsStranger), 'threads.access', 'the thread-reader check is what refuses it')

        // And its own attach ends before a listener exists, so there is no origin for a browser to open.
        const refused = yield* attachOutcome(stranger, link)
        assert.strictEqual(refused._tag, 'Refused', 'a non-reader gets no portal listener')
        assert.include(refused._tag === 'Refused' ? refused.reason : '', 'threads.access', 'the relay path refuses it too')

        const browser = yield* launchBrowser
        const errors: Array<string> = []
        const desktop = yield* openPortalPage({ browser, errors, viewport: viewports[0], address: listening.address })
        yield* seeState(desktop, 'message')
        assert.include(yield* attributeOf(desktop, 'data-message'), 'connected', 'the dev server’s greeting reached the viewer’s page')
        assert.include(yield* Effect.promise(() => desktop.locator('body').innerText()), 'hot reload: ', 'the page reads the carried socket')
        yield* shot(desktop, 'two-installations-desktop-01-viewer.png')

        const phone = yield* openPortalPage({ browser, errors, viewport: viewports[1], address: listening.address })
        yield* seeState(phone, 'message')
        yield* shot(phone, 'two-installations-phone-01-viewer.png')

        // Closing the portal on the owner ends the viewer's open socket with the portal's own close message, in the page.
        yield* owner.kernel.invoke(portalsClose, { id: portal.id, confirm: true }).pipe(withInvocation(alice), Effect.provide(owner.context))
        yield* seeState(desktop, 'closed')
        assert.include(yield* attributeOf(desktop, 'data-closed'), 'portal closed', 'the viewer reads the portal’s close message')
        yield* seeState(phone, 'closed')
        yield* shot(desktop, 'two-installations-desktop-02-closed.png')
        // The pages themselves ran clean: the last navigation's 502 is the closed portal answering, asserted below.
        assert.deepStrictEqual(errors, [], 'no page errors while the portal was open and closing')

        // And the closed portal is gone for the next navigation: the refusal page, never the dev server.
        yield* Effect.promise(() => desktop.goto(`${listening.address}/`))
        const afterClose = yield* Effect.promise(() => desktop.locator('body').innerText())
        assert.include(afterClose, 'not reachable', 'a closed portal answers its own refusal page')
        yield* shot(desktop, 'two-installations-desktop-03-refused.png')
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, Socket.layerWebSocketConstructorGlobal))),
    // A loopback relay, three installations with their own databases and keys, a dev server with a WebSocket, and
    // Chromium on two viewports: cross-process speed, measured ~30 s on the 16-core Linux box.
    120_000,
  )
})
