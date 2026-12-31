import type { DurableObjectStorage } from '@cloudflare/workers-types'
import type { Plugin } from '@notrecode/kernel/plugin'
import { type EventBus, EventBuses } from '@notrecode/events-bus'
import { hostedKernel } from '@notrecode/runtime/hosted'
import { durableObject } from '@notrecode/storage/durable-object'
import { makePortableThreadsPlugin } from '@notrecode/threads/portable'
import { type Authenticated, makeTransportApp } from '@notrecode/transport/server'
import { Effect, Layer } from 'effect'
import { Digest } from 'effect/crypto'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'
import type { SqlClient } from 'effect/sql'
import { WorkerAuth } from './device-auth.ts'
import { runKernelProbe } from './kernel-probe.ts'
import { makeUploadsHandler, type UploadsOptions, uploadsCryptoLayer } from './uploads.ts'
import { serveWorkerSocket } from './worker-socket.ts'

/**
 * The operations this profile serves over HTTP. `makeTransportApp` reaches every registered operation, so the list is
 * the allow-list: a Cloudflare deployment serves threads, nothing else. Add an id here to expose it.
 */
export const workerExposedOperations: ReadonlyArray<string> = [
  'threads.create',
  'threads.get',
  'threads.list',
  'threads.rename',
  'threads.archive',
  'threads.unarchive',
  // What a paired machine's link reads for its live list (`plugins/paired-servers/src/server-threads.ts`).
  'threads.watch',
  'threads.facts',
  'threads.counts',
  'threads.countsWatch',
  'threads.markAllRead',
]

export interface WorkerAppOptions {
  /** The Durable Object storage that backs the kernel (its SQLite database; transactions need the full handle). */
  readonly storage: DurableObjectStorage
  /** The secret binding value. Empty refuses every request, so a missing secret fails closed instead of open. */
  readonly token: string
  /** Participant id reported as `createdBy` on writes. Default `cloudflare-worker`. */
  readonly participantId?: string
  /** Registers extra built-ins that need the object's database and event bus, nothing else. Their operations stay private unless explicitly exposed. */
  readonly additionalPlugins?: ReadonlyArray<Plugin<SqlClient.SqlClient | EventBus>>
  /** Overrides {@link workerExposedOperations}. */
  readonly expose?: ReadonlyArray<string>
  /** The commit id the deployment was built from, answered on `GET /health` as `build`. */
  readonly build?: string | undefined
  /** Mounts the kernel probe at `GET /probe`. Off by default: a deployment should not expose kernel internals. */
  readonly probe?: boolean
  /**
   * Mounts the upload routes: `POST /uploads` answers a short-lived presigned R2 PUT, and
   * `POST /uploads/<participant>/<id>/complete` records the artifact. Omitted: no route, and no URL is ever signed —
   * the token and the participant come from this app's own options, so a key can only name the caller.
   */
  readonly uploads?: Omit<UploadsOptions, 'token' | 'participant'> | undefined
  /**
   * Admits the devices the relay store paired besides the owner's token, each capped at `exposure`. Only for a profile
   * whose plugins migrate that store (`./pairing-profile.ts`); omitted, the token table is the owner's token alone.
   */
  readonly devices?: { readonly exposure: ReadonlyArray<string> } | undefined
}

const participantOf = (id: string): Authenticated['participant'] => ({ id, kind: 'service' })
const threadsPlugin = makePortableThreadsPlugin()

/**
 * The transport's Fetch app for this Durable Object: its HTTP surface on the catch-all route (auth, `POST /invoke/:id`),
 * plus an unauthenticated `GET /health` for deploys and probes. The kernel and the token table are built once per
 * instance by the layer, so every request reuses one SQLite connection and one kernel generation.
 */
export const makeWorkerApp = (options: WorkerAppOptions) => {
  const token = options.token
  const expose = options.expose ?? workerExposedOperations
  const tokens = new Map<string, Authenticated>(
    token.length === 0 ? [] : [[token, { participant: participantOf(options.participantId ?? 'cloudflare-worker'), scope: {} }]],
  )
  const storage = durableObject(options.storage)
  const kernel = hostedKernel({
    plugins: [threadsPlugin, ...(options.additionalPlugins ?? [])],
    storage,
    bus: EventBuses.layerInProcess(),
  })
  // Built after the kernel, so the plugins have migrated the device store before the first lookup reads it.
  const authenticate =
    options.devices === undefined
      ? WorkerAuth.ownerToken(tokens)
      : WorkerAuth.deviceTokens({ owner: tokens, exposure: options.devices.exposure }).pipe(Layer.provide(Layer.merge(storage, Digest.layerWebCrypto)))
  // The transport app is built per request from the services in the route's context; building it costs two lookups.
  // `GET /health` is the transport's own (`health: true`), so the Worker and the VPS answer it identically.
  // A WebSocket upgrade is answered by the object itself (`./worker-socket.ts`): workerd has no HTTP-server upgrade.
  const transportRoute = HttpRouter.add('*', '/*', () =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      if (request.headers.upgrade?.toLowerCase() === 'websocket') return yield* serveWorkerSocket(expose)
      return yield* yield* makeTransportApp({ expose, health: true, build: options.build })
    }),
  )
  // Uploads sign their own URLs and never touch the kernel: two routes, registered before the catch-all. The signing
  // services are provided per request, which is how `HttpRouter.add` hands a handler what only it needs.
  const uploads = options.uploads
  const uploadRoutes =
    uploads === undefined
      ? Layer.empty
      : (() => {
          const handler = makeUploadsHandler({ ...uploads, token, participant: options.participantId ?? 'cloudflare-worker' })
          const served = (request: HttpServerRequest.HttpServerRequest) => handler(request).pipe(Effect.provide(uploadsCryptoLayer))
          return Layer.mergeAll(HttpRouter.add('*', '/uploads', served), HttpRouter.add('*', '/uploads/*', served))
        })()
  // The kernel probe is opt-in; registered before the catch-all so its path always wins.
  const routes =
    options.probe === true
      ? Layer.mergeAll(
          HttpRouter.add(
            'GET',
            '/probe',
            Effect.map(runKernelProbe, results => HttpServerResponse.jsonUnsafe(results)),
          ),
          uploadRoutes,
          transportRoute,
        )
      : Layer.mergeAll(uploadRoutes, transportRoute)
  return HttpRouter.toWebHandler(routes.pipe(Layer.provideMerge(Layer.provideMerge(authenticate, kernel))), { disableLogger: true })
}
