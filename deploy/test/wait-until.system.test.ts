import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { unstable_startWorker } from 'wrangler'
import { bundleWorker } from '../src/build-worker.ts'
import { Marker, waitUntilLookup } from './fixtures/wait-until/contracts.ts'

const MarkerBody = Schema.Struct({ marker: Schema.NullOr(Marker) })
const decodeMarker = Schema.decodeUnknownEffect(MarkerBody)
const decodeLookup = Schema.decodeUnknownEffect(waitUntilLookup.output)

/** The bearer token this fixture's `wrangler.json` binds, so the local workerd run authenticates like a deployed one. */
const token = 'local-test-token'

type DevWorker = Awaited<ReturnType<typeof unstable_startWorker>>

/** Starts the prebuilt bundle in local workerd (Miniflare) with Durable Object SQLite persisted to `persist`. */
const withWorkerd = <A, E>(options: { readonly config: string; readonly persist: string }, use: (worker: DevWorker) => Effect.Effect<A, E>) =>
  Effect.acquireUseRelease(
    Effect.promise(async () => {
      const worker = await unstable_startWorker({
        config: options.config,
        dev: { server: { port: 0 }, inspector: false, persist: options.persist, logLevel: 'warn', watch: false, enableContainers: false, generateTypes: false },
      })
      await worker.ready
      return worker
    }),
    use,
    worker => Effect.promise(() => worker.dispose()),
  )

/** Calls one operation through the transport's authenticated HTTP surface, as a deployed client would. */
const invoke = (worker: DevWorker, id: string, body: Schema.Json) =>
  Effect.promise(async () => {
    const response = await worker.fetch(`http://maocode.local/invoke/${id}`, {
      method: 'POST',
      headers: new Headers({ 'content-type': 'application/json', authorization: `Bearer ${token}` }),
      body: JSON.stringify(body),
    })
    return { status: response.status, json: await response.json() }
  })

/** A separate request that only reads the Durable Object's storage, made after the operation returned. */
const marker = (worker: DevWorker) =>
  Effect.promise(async () => {
    const response = await worker.fetch('http://maocode.local/marker')
    return response.json()
  }).pipe(Effect.flatMap(decodeMarker))

/**
 * Reads the marker until the tap's write has landed, up to `attempts` reads. The write is scheduled inside workerd, so
 * nothing in this process is told when it happens; the bound turns a write that never lands into a failed assertion
 * rather than a hang.
 */
const markerOnceWritten = (worker: DevWorker, attempts = 100) =>
  Effect.gen(function* () {
    let body = yield* marker(worker)
    for (let attempt = 1; attempt < attempts && body.marker === null; attempt++) {
      // oxlint-disable-next-line maocode/no-wall-clock-in-tests -- workerd runs the tap on its own timer; no signal reaches this process
      yield* Effect.sleep('25 millis')
      body = yield* marker(worker)
    }
    return body
  })

describe('Cloudflare profile: a detached observe tap outlives its response', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'answers first, then lets the tap write its marker into Durable Object storage through ctx.waitUntil',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-wait-until-' })
          const entry = yield* path.fromFileUrl(new URL('./fixtures/wait-until/worker.ts', import.meta.url))
          const file = path.join(directory, 'worker.js')
          yield* bundleWorker({ entry, file, minify: true })
          const config = path.join(directory, 'wrangler.json')
          yield* fs.writeFileString(
            config,
            JSON.stringify({
              name: 'maocode-wait-until-test',
              main: 'worker.js',
              compatibility_date: '2026-11-01',
              no_bundle: true,
              durable_objects: { bindings: [{ name: 'THREADS', class_name: 'WaitUntilObject' }] },
              migrations: [{ tag: 'v1', new_sqlite_classes: ['WaitUntilObject'] }],
              vars: { NOTRECODE_TOKEN: token },
            }),
          )

          yield* withWorkerd({ config, persist: path.join(directory, 'state') }, worker =>
            Effect.gen(function* () {
              const label = 'written-after-the-response'
              const response = yield* invoke(worker, waitUntilLookup.id, { label })
              assert.strictEqual(response.status, 200)
              assert.deepStrictEqual(yield* decodeLookup(response.json), { label })

              // The tap only writes 150 ms after it starts, so `afterResponse` is true only if the write outlived the
              // response that triggered it. Local workerd does not cut the tap when this handoff is removed, so this
              // proves the host pattern works end to end, not that waitUntil is what saved it (deploy/README.md Open 4).
              const settled = yield* markerOnceWritten(worker)
              assert.deepStrictEqual(settled.marker, { label, afterResponse: true }, 'the detached tap wrote its own output after the response returned')

              const reread = yield* marker(worker)
              assert.deepStrictEqual(reread.marker, settled.marker, 'the marker is in the Durable Object database, not in the request')
            }),
          )
        }),
      // One workerd boot with a fresh database, one bundle, and the bounded wait for the tap's write.
      20_000,
    )
  })
})
