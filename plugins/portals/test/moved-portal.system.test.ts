import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeHttpClient from '@effect/platform-node/NodeHttpClient'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { human } from '@notrecode/kernel-test/invocation'
import { makeMembersPlugin } from '@notrecode/members'
import { orgsCreate, threadsShare } from '@notrecode/members/contracts'
import {
  processesList,
  processesScratchDeclare,
  processesScratchList,
  processesScratchPark,
  processesScratchRestore,
  processesShutdown,
  processesStart,
} from '@notrecode/processes/contracts'
import { processesPlugin, processesSupervisorPlugin } from '@notrecode/processes'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { threadsCreate } from '@notrecode/threads/contracts'
import { makeNodeHttpServer } from '@notrecode/transport'
import { Duration, Effect, FileSystem, Layer, Path, Schedule, Schema, type Scope } from 'effect'
import { HttpClient, HttpServer } from 'effect/http'
import { Socket } from 'effect/socket'
import { type PortalsPluginOptions, portalsConnect, portalsList, portalsOpen, portalsPlugin, portalsRoute, portalsTicket } from '../src/index.ts'

/**
 * A service on one port, its portal, and the same service restored on another port with the portal following it. The
 * app is a real HTTP server under the real supervisor: its counter is a file in the directory a move declares, so the
 * number a viewer reads after the move proves the state came from the checkpoint and not from a fresh start. Everything
 * else here is real too — a real SQLite database, a real gateway listener, real `fetch` calls — because the claim is
 * that a portal keeps its address and its access while the thing behind it is replaced.
 */

const alice = human('alice')
const guest = human('guest:inv_a:1', { correlationId: 'corr-guest' })
const outsider = human('outsider:inv_a:1', { correlationId: 'corr-outsider' })

const databaseFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  return path.join(yield* fs.makeTempDirectoryScoped(), 'portals.db')
})

/**
 * The app a portal carries. It answers with a counter it keeps in `data/counter` beside its cwd — the declared data of a
 * move — and, once it is started for a move epoch (`NOTRE_SCRATCH_EPOCH`), it refuses any request that carries another
 * epoch: that is what makes a stale route a refusal instead of a wrong answer.
 */
const appSource = `
import * as NodeServices from '@effect/platform-node/NodeServices'
import { makeNodeHttpServer } from '@notrecode/transport'
import { Effect, FileSystem, Path } from 'effect'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const port = Number(process.env['NOTRECODE_PORT_HTTP'])
  // Only a service started for a move is fenced; the one that ran before the move answers any epoch.
  const epoch = process.env['NOTRE_SCRATCH_EPOCH'] ?? ''
  const counter = path.join(process.cwd(), 'data', 'counter')
  const server = yield* makeNodeHttpServer({ port, host: '127.0.0.1' })
  yield* server.serve(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const saw = request.headers['x-notre-portal-epoch'] ?? null
      if (epoch !== '' && saw !== epoch) return HttpServerResponse.text(JSON.stringify({ refused: 'stale epoch', saw, epoch }), { status: 403 })
      const previous = Number((yield* fs.readFileString(counter).pipe(Effect.orElseSucceed(() => '0'))).trim()) || 0
      const count = previous + 1
      yield* fs.makeDirectory(path.dirname(counter), { recursive: true })
      yield* fs.writeFileString(counter, count + '\\n')
      return HttpServerResponse.text(JSON.stringify({ count, saw, port }))
    }),
  )
  console.log('listening on ' + port)
  // The scope owns the listener: holding it open is what keeps the app serving until the supervisor stops it.
  yield* Effect.never
})

program.pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.runPromise).catch(error => {
  console.error(error)
  throw error
})
`

/**
 * The script lives under the plugin's own `node_modules/.cache`, so the child resolves `effect` and
 * `@notrecode/transport` the way the plugin does. It is one file per test and removed with the test's scope.
 */
const appScript = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const cache = path.resolve(yield* path.fromFileUrl(new URL('..', import.meta.url)), 'node_modules', '.cache')
  yield* fs.makeDirectory(cache, { recursive: true })
  const directory = yield* fs.makeTempDirectory({ directory: cache, prefix: 'moved-portal-' })
  yield* Effect.addFinalizer(() => fs.remove(directory, { recursive: true }).pipe(Effect.ignore))
  const file = path.join(directory, 'app.mjs')
  yield* fs.writeFileString(file, appSource)

  return { file, command: `'${globalThis.process.execPath}' '${file}'` }
})

/** A real listener on a free port, closed again: the app binds the number a test hands it. */
const freePort = Effect.scoped(
  Effect.map(makeNodeHttpServer({ port: 0, host: '127.0.0.1' }), server => Number(new URL(HttpServer.formatAddress(server.address)).port)),
)

/** Waits for a condition by asking again, so nothing here depends on a fixed sleep. */
const until = <A, E, R>(effect: Effect.Effect<A, E, R>, ready: (value: A) => boolean, timeoutMs = 20_000): Effect.Effect<A, E, R> =>
  effect.pipe(
    Effect.repeat({
      until: ready,
      schedule: Schedule.spaced(Duration.millis(50)),
      times: Math.ceil(timeoutMs / 50),
    }),
  )

/** A refusal from any lane, decoded rather than asserted: the tag, the reason and the hint a person reads. */
const Refusal = Schema.Struct({
  _tag: Schema.String,
  message: Schema.optionalKey(Schema.String),
  hint: Schema.optionalKey(Schema.String),
})

/** What the app answers: its counter, the epoch it saw, and why it refused when it did. */
const AppAnswer = Schema.Struct({
  count: Schema.optionalKey(Schema.Int),
  saw: Schema.optionalKey(Schema.NullOr(Schema.String)),
  refused: Schema.optionalKey(Schema.String),
})
const decodeAnswer = Schema.decodeUnknownSync(AppAnswer)

const cookieOf = (response: Response) => {
  const header = response.headers.getSetCookie().find(value => value.startsWith('notre_portal_'))
  assert.isDefined(header, 'the ticket exchange sets the portal cookie')
  return header.split(';')[0] ?? ''
}

/** One browser navigation through a portal: the ticket, then the same cookie on a page request. */
const browse = async (url: string) => {
  const entered = await fetch(url, { redirect: 'manual' })
  const cookie = cookieOf(entered)
  const origin = new URL(url).origin
  const page = await fetch(`${origin}/`, { headers: { cookie } })
  return { entered, cookie, origin, page, body: decodeAnswer(await page.json()) }
}

const createThread = (kernel: KernelShape) => kernel.invoke(threadsCreate, { title: 'Moved portal' }).pipe(withInvocation(alice))

const share = (kernel: KernelShape, thread: string, who: string) =>
  kernel.invoke(threadsShare, { thread, with: who, rights: ['read'] }).pipe(withInvocation(alice))

const startApp = (kernel: KernelShape, name: string, command: string, cwd: string, port: number) =>
  kernel.invoke(processesStart, { name, command, cwd, ports: { http: port } }).pipe(withInvocation(alice))

/** Whether the app answers on its port: the signal a test waits on, never a fixed sleep. */
const portAnswers = (port: number) =>
  Effect.scoped(
    Effect.gen(function* () {
      const socket = yield* NodeSocket.makeNet({ host: '127.0.0.1', port, openTimeout: 500 })
      yield* socket.reader
    }),
  ).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  )

/** Starts the app and waits until it serves: the supervisor reporting it running is not the same as it listening. */
const startServing = (kernel: KernelShape, name: string, command: string, cwd: string, port: number) =>
  Effect.gen(function* () {
    yield* startApp(kernel, name, command, cwd, port)
    assert.isTrue(yield* until(portAnswers(port), answered => answered), `${name} answers on ${port}`)
    return yield* statusOf(kernel, name)
  })

const statusOf = (kernel: KernelShape, name: string) =>
  Effect.map(kernel.invoke(processesList, {}).pipe(withInvocation(alice)), records => records.find(record => record.name === name)?.status)

/** What a viewer's next request reaches: the route the plugin answers for this portal, as the owner reads it. */
const routeNow = (kernel: KernelShape, id: string) => kernel.invoke(portalsConnect, { id }).pipe(withInvocation(alice))

/** A refusal from any lane: the portal family's own, or the scratch family's, each with its recovery hint. */
const refused = (error: unknown) => {
  const tagged = Schema.decodeUnknownSync(Refusal)(error)
  assert.isTrue(tagged._tag === 'PortalRefused' || tagged._tag === 'ScratchBlocked' || tagged._tag === 'ScratchStale', `expected a refusal, got ${tagged._tag}`)
  assert.isTrue((tagged.hint ?? '').length > 0, 'every refusal carries a recovery path')
  return tagged
}

interface ScenarioOptions {
  readonly portals?: PortalsPluginOptions
}

const scenario = (
  title: string,
  body: (context: {
    readonly kernel: KernelShape
    readonly home: string
    readonly command: string
  }) => Effect.Effect<void, unknown, Scope.Scope | FileSystem.FileSystem>,
  options: ScenarioOptions = {},
) =>
  it.live(
    title,
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const filename = yield* databaseFile
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'moved-home-' })
        const app = yield* appScript
        yield* Effect.gen(function* () {
          const httpClient = yield* HttpClient.HttpClient
          const webSocket = yield* Socket.WebSocketConstructor
          const kernel = yield* makeKernelWithBus([
            threadsPlugin,
            makeMembersPlugin({ owners: [alice.participant.id] }),
            processesPlugin({ home }),
            processesSupervisorPlugin({ home }),
            portalsPlugin({
              owner: alice.participant,
              gateway: { bindHost: '127.0.0.1', urlHost: '127.0.0.1' },
              httpClient,
              socket: webSocket,
              ...options.portals,
            }),
          ])
          yield* kernel.invoke(orgsCreate, { id: 'acme', name: 'Acme' }).pipe(withInvocation(alice))
          yield* Effect.ensuring(
            body({ kernel, home, command: app.command }),
            kernel.invoke(processesShutdown, { confirm: true }).pipe(withInvocation(alice), Effect.ignore),
          )
        }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeHttpClient.layerUndici, Socket.layerWebSocketConstructorGlobal))),
    60_000, // a real supervisor, two real child servers, two real listeners and real fetch calls on a loaded machine
  )

describe('a portal follows the service it carries', () => {
  scenario('a declared service is parked, restored on another port, and its portal forwards there unchanged', ({ kernel, command }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const appA = yield* fs.makeTempDirectoryScoped({ prefix: 'moved-a-' })
      const appB = yield* fs.makeTempDirectoryScoped({ prefix: 'moved-b-' })
      const portA = yield* freePort
      const portB = yield* freePort
      const thread = yield* createThread(kernel)
      yield* share(kernel, thread.id, 'guest:inv_a:*')
      assert.strictEqual(yield* startServing(kernel, 'counter', command, appA, portA), 'running')
      const portal = yield* kernel.invoke(portalsOpen, { thread: thread.id, process: 'counter', portName: 'http' }).pipe(withInvocation(alice))
      assert.strictEqual(portal.port, portA, 'the portal carries the port the process exported')

      const entry = yield* kernel.invoke(portalsTicket, { id: portal.id }).pipe(withInvocation(guest))
      const first = yield* Effect.promise(() => browse(entry.url))
      assert.strictEqual(first.page.status, 200)
      assert.strictEqual(first.body.count, 1, 'the app counts the request it answered')

      // The service declares what its own state is, then parks: the group stops before anything is copied.
      yield* kernel.invoke(processesScratchDeclare, {
        name: 'counter',
        kind: 'restartable',
        data: ['data'],
        recipe: { command, env: { NOTRE_SCRATCH_EPOCH: 'move-1' }, readiness: { port: 'http', withinMs: 20_000 } },
      })
      const parked = yield* kernel.invoke(processesScratchPark, { name: 'counter', epoch: 'move-1' })
      assert.isTrue(parked.stopped, 'a park leaves nothing of the process group running')
      assert.isAbove(parked.files, 0, 'the declared counter went with the checkpoint')
      assert.strictEqual(yield* statusOf(kernel, 'counter'), 'stopped')

      // The interval between the two ports: the portal keeps its address and says the service is not answering yet.
      const between = yield* Effect.promise(() => fetch(`${first.origin}/`, { headers: { cookie: first.cookie } }))
      assert.isTrue(between.status === 502 || between.status === 503, `a viewer reads an unavailable portal, got ${between.status}`)
      assert.include(yield* Effect.promise(() => between.text()), 'not reachable')

      // Restored on another port: the data is verified against the manifest and the recipe answers on its port.
      const restored = yield* kernel.invoke(processesScratchRestore, { name: 'counter', epoch: 'move-1', root: appB, ports: { http: portB } })
      assert.strictEqual(restored.port, portB)
      assert.isAbove(restored.readyAt, 0, 'a restore answers only once the readiness port answered')
      assert.strictEqual(restored.files, parked.files)
      assert.strictEqual(yield* statusOf(kernel, 'counter'), 'running', 'the restored service runs again')

      const moved = yield* kernel.invoke(portalsRoute, { id: portal.id, receipt: { epoch: 'move-1', port: portB }, confirm: true }).pipe(withInvocation(alice))
      assert.strictEqual(moved.portal, portal.id, 'the portal keeps its id')
      assert.strictEqual(moved.port, portB)
      assert.strictEqual(moved.epoch, 'move-1')
      assert.strictEqual(moved.generation, 1)

      // Its identity and its lifetime are untouched; only the route moved.
      const listed = yield* kernel.invoke(portalsList, { thread: thread.id }).pipe(withInvocation(alice))
      assert.strictEqual(listed[0]?.port, portB)
      assert.strictEqual(listed[0]?.expiresAt, portal.expiresAt)
      assert.strictEqual(listed[0]?.createdAt, portal.createdAt)
      assert.strictEqual(listed[0]?.status, 'open')

      // The browser that was already connected reconnects on the same origin and reaches the restored service: the
      // counter it reads is the one the park saved, so the state moved and the app did not start over.
      const reconnected = yield* Effect.promise(() => fetch(`${first.origin}/`, { headers: { cookie: first.cookie } }))
      assert.strictEqual(reconnected.status, 200)
      const body = decodeAnswer(yield* Effect.promise(() => reconnected.json()))
      assert.strictEqual(body.count, 2, 'the counter continued across the move')
      assert.strictEqual(body.saw, 'move-1', 'the gateway names the move epoch it forwarded under')

      // The worker there is fenced to its own epoch: a request that still names the earlier route is refused.
      const stale = yield* Effect.promise(() => fetch(`http://127.0.0.1:${portB}/`, { headers: { 'x-notre-portal-epoch': '' } }))
      assert.strictEqual(stale.status, 403)
      assert.strictEqual(decodeAnswer(yield* Effect.promise(() => stale.json())).refused, 'stale epoch')

      // A viewer who never had the thread is still refused, and the route reads as the one that moved: the move changed
      // where the portal forwards, not who may follow it.
      const outsiderTicket = yield* Effect.flip(kernel.invoke(portalsTicket, { id: portal.id }).pipe(withInvocation(outsider)))
      assert.include(String(refused(outsiderTicket).message), 'outsider:inv_a:1')
      const viewed = yield* routeNow(kernel, portal.id)
      assert.strictEqual(viewed.port, portB)
      assert.strictEqual(viewed.generation, 1)

      // A receipt from the move that already cut over is stale: the route does not move a second time.
      const twice = yield* Effect.flip(
        kernel.invoke(portalsRoute, { id: portal.id, receipt: { epoch: 'move-1', port: portA }, confirm: true }).pipe(withInvocation(alice)),
      )
      refused(twice)
      assert.strictEqual((yield* routeNow(kernel, portal.id)).generation, 1)
    }),
  )

  scenario('an undeclared or unready service never moves its portal', ({ kernel, command }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const appA = yield* fs.makeTempDirectoryScoped({ prefix: 'opaque-a-' })
      const appB = yield* fs.makeTempDirectoryScoped({ prefix: 'opaque-b-' })
      const portA = yield* freePort
      const portB = yield* freePort
      const thread = yield* createThread(kernel)
      yield* share(kernel, thread.id, 'guest:inv_a:*')
      assert.strictEqual(yield* startServing(kernel, 'opaque', command, appA, portA), 'running')
      const portal = yield* kernel.invoke(portalsOpen, { thread: thread.id, port: portA }).pipe(withInvocation(alice))

      // Undeclared: nothing is known about what it holds, so nothing is copied and nothing stops.
      const undeclared = yield* Effect.flip(kernel.invoke(processesScratchPark, { name: 'opaque', epoch: 'move-2' }))
      assert.strictEqual(refused(undeclared)._tag, 'ScratchBlocked')
      assert.strictEqual(yield* statusOf(kernel, 'opaque'), 'running', 'a park refuses before it stops anything')

      // Declared `blocking`: it must finish or supply an adapter; a move never stops it to claim progress.
      yield* kernel.invoke(processesScratchDeclare, { name: 'opaque', kind: 'blocking' })
      const blocking = yield* Effect.flip(kernel.invoke(processesScratchPark, { name: 'opaque', epoch: 'move-2' }))
      assert.include(String(refused(blocking).message), 'blocking')
      assert.strictEqual(yield* statusOf(kernel, 'opaque'), 'running')

      // Declared restartable, but its recipe never answers on the readiness port: the restore stops it again and the
      // route stays where it is, so no viewer is ever sent to a port nobody proved.
      yield* kernel.invoke(processesScratchDeclare, {
        name: 'opaque',
        kind: 'restartable',
        data: ['data'],
        // A recipe that starts and never listens: the restore must stop it and report the blocker, not a move.
        recipe: {
          command: `'${globalThis.process.execPath}' -e "setTimeout(() => {}, 60000)"`,
          env: { NOTRE_SCRATCH_EPOCH: 'move-2' },
          readiness: { port: 'http', withinMs: 1_000 },
        },
      })
      const parked = yield* kernel.invoke(processesScratchPark, { name: 'opaque', epoch: 'move-2' })
      assert.isTrue(parked.stopped)
      const unready = yield* Effect.flip(kernel.invoke(processesScratchRestore, { name: 'opaque', epoch: 'move-2', root: appB, ports: { http: portB } }))
      const unreadyRefusal = refused(unready)
      assert.strictEqual(unreadyRefusal._tag, 'ScratchBlocked')
      assert.include(String(unreadyRefusal.message), `${portB}`)
      const entry = (yield* kernel.invoke(processesScratchList, {})).find(each => each.descriptor.name === 'opaque')
      assert.isNull(entry?.restore ?? null, 'a blocked restore writes no receipt, so nothing claims the service moved')
      assert.strictEqual(yield* statusOf(kernel, 'opaque'), 'stopped', 'the half-started service is stopped, not left running')

      const noReceipt = yield* Effect.flip(
        kernel.invoke(portalsRoute, { id: portal.id, receipt: { epoch: 'move-2', port: portB }, confirm: true }).pipe(withInvocation(alice)),
      )
      assert.strictEqual(refused(noReceipt)._tag, 'PortalRefused')
      assert.strictEqual((yield* routeNow(kernel, portal.id)).port, portA, 'the portal still forwards where it did')
      assert.strictEqual((yield* routeNow(kernel, portal.id)).generation, 0)

      // Its own recipe on the target port: the restore answers, then one move; a second restore of the same epoch does not.
      yield* kernel.invoke(processesScratchDeclare, {
        name: 'opaque',
        kind: 'restartable',
        data: ['data'],
        recipe: { command, env: { NOTRE_SCRATCH_EPOCH: 'move-2' }, readiness: { port: 'http', withinMs: 20_000 } },
      })
      const ready = yield* kernel.invoke(processesScratchRestore, { name: 'opaque', epoch: 'move-2', root: appA, ports: { http: portB } })
      assert.strictEqual(ready.port, portB)
      const again = yield* Effect.flip(kernel.invoke(processesScratchRestore, { name: 'opaque', epoch: 'move-2', root: appA, ports: { http: portA } }))
      assert.strictEqual(refused(again)._tag, 'ScratchStale')
      const done = yield* kernel.invoke(portalsRoute, { id: portal.id, receipt: { epoch: 'move-2', port: portB }, confirm: true }).pipe(withInvocation(alice))
      assert.strictEqual(done.generation, 1)
      assert.strictEqual((yield* routeNow(kernel, portal.id)).epoch, 'move-2')
    }),
  )
})
