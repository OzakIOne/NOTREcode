import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { inboxPlugin } from '@notrecode/inbox'
import { withInvocation } from '@notrecode/kernel/invocation'
import { relayPlugin } from '@notrecode/relay'
import { runsPlugin } from '@notrecode/runs'
import { devicesList, devicesPair, relayServe } from '@notrecode/relay/contracts'
import { serveRelay } from '@notrecode/relay/node'
import type { AnyOperation, Audience } from '@notrecode/kernel/operation'
import { SqlitePlatform } from '@notrecode/storage-test/database'
import { uiHostPlugin } from '@notrecode/runtime-contracts/ui-host'
import { threadsPlugin } from '@notrecode/threads'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { human } from '@notrecode/kernel-test/invocation'
import { Deferred, Effect, FileSystem, Layer, Path, Stream } from 'effect'
import { click, fill, openSession, openThreads, platform, seeAttached, seeText, type Viewport } from '@notrecode/web-plugin/testing'

const owner = human('owner', { correlationId: 'web-relay' })

/** The server exposure groups expanded over the loaded operations, as the relay plugin takes from its host. */
const audiences = new Map<string, Audience>([
  ['@default', 'default'],
  ['@admin', 'admin'],
  ['@ui', 'ui'],
  ['@guest', 'guest'],
])
const expandExposure = (options: { readonly expose: ReadonlyArray<string>; readonly operations: ReadonlyArray<AnyOperation> }) => [
  ...new Set(
    options.expose.flatMap(entry => {
      const audience = audiences.get(entry)
      if (audience === undefined) return [entry]
      return options.operations.filter(operation => operation.exposure?.includes(audience) === true).map(operation => operation.id)
    }),
  ),
]

const phone: Viewport = { name: 'phone', width: 390, height: 844 }
const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

/**
 * A relay on loopback and an installation behind it (threads, runs, inbox, the UI host, relay), as `notre serve` with the
 * relay on would run. The UI host is the installation's, not the page's: a phone reads the panel kinds and slot items from
 * `ui.contributions` over the relay, so an installation without it renders a shell of raw kind ids (no Threads tab).
 */
const installationBehindRelay = Effect.gen(function* () {
  const relay = yield* serveRelay({})
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const sqlite = yield* Layer.build(
    SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-web-relay-' }), 'installation.sqlite') }),
  )
  const kernel = yield* makeKernelWithBus([
    threadsPlugin,
    runsPlugin(),
    inboxPlugin,
    uiHostPlugin(),
    relayPlugin({ url: relay.wsUrl, appUrl: 'http://placeholder/', expandExposure }),
  ]).pipe(Effect.provide(sqlite))
  const connected = yield* Deferred.make<void>()
  yield* kernel.stream(relayServe, {}).pipe(
    Stream.runForEach(event => (event._tag === 'Connected' ? Deferred.succeed(connected, undefined) : Effect.void)),
    Effect.forkScoped,
  )
  yield* Deferred.await(connected)

  /**
   * The fragment of a fresh pairing link, to open on the dev server's page. A phone that opens the app is a full client:
   * it reads `ui.contributions` and the layout, which `@ui` names (`notre pair --scope ui`), so `@default` alone would
   * leave it a shell with no panel kinds.
   */
  const fragment = Effect.map(kernel.invoke(devicesPair, { expose: ['@default', '@ui'] }), pairing => pairing.link.slice(pairing.link.indexOf('#')))
  return { kernel, fragment }
})

describe('pairing a phone through the relay', () => {
  it.layer(Layer.mergeAll(platform, NodeServices.layer), { excludeTestServices: true })(it => {
    it.effect(
      'the pairing page pairs in the browser (WebCrypto), then the app lists threads over relays://',
      () =>
        Effect.gen(function* () {
          const { kernel, fragment } = yield* installationBehindRelay
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Reached from the phone' }).pipe(withInvocation(owner))
          // A thread nothing was ever sent in is filed in the list's closed "Empty drafts" group: one line puts the row
          // on the page the phone lists.
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'Reached from the phone' }] }).pipe(withInvocation(owner))
          const path = yield* Path.Path
          const { paths, openAt } = yield* openSession('[]', { artifacts: path.resolve(import.meta.dirname, '..', 'artifacts') })

          const wide = yield* openAt(desktop, `/${yield* fragment}`)
          yield* seeAttached(wide, '#pair[data-phase="ready"]')
          yield* paths.shoot(wide, 'relay-desktop-01-pair.png')

          const page = yield* openAt(phone, `/${yield* fragment}`)
          yield* seeAttached(page, '#pair[data-phase="ready"]')
          yield* seeText(page, '#pair-installation', 'did:key:z6Mk')
          yield* paths.shoot(page, 'relay-phone-01-pair.png')
          yield* fill(page, '#pair-name', 'Pixel 9')
          yield* click(page, 'button', 'Pair')
          yield* seeText(page, '#pair-status', 'Paired as Pixel 9.')
          // The code both screens show: the phone's page prints it, and it is derived from the handshake rather than stored.
          const shown = yield* Effect.promise(() => page.locator('#pair-sas').innerText({ timeout: 0 }))
          assert.match(shown, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/)
          const device = (yield* kernel.invoke(devicesList, {})).devices[0]
          assert.isNull(device?.sas, 'an admitted device keeps no match code')
          assert.isNotNull(device?.confirmedAt)
          yield* paths.shoot(page, 'relay-phone-02-paired.png')
          assert.deepStrictEqual(
            (yield* kernel.invoke(devicesList, {})).devices.map(device => device.name),
            ['Pixel 9'],
          )

          // The app itself: the same transport client, now over relays:// with the stored device credentials.
          yield* click(page, 'button', 'Open NOTREcode')
          yield* seeAttached(page, '#connection[data-status="connected"]')
          yield* openThreads(page, phone)
          yield* seeText(page, '#threads', 'Reached from the phone')
          yield* paths.shoot(page, 'relay-phone-03-threads.png')
        }).pipe(Effect.scoped),
      // Justified: Vite and Chromium boot, then two pairings and an app load through a relay with WebCrypto handshakes.
      60_000,
    )
  })
})
