import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Path, Redacted } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { unstable_startWorker } from 'wrangler'
import { bundleWorker, ensureWorker } from '../src/build-worker.ts'
import { proofOrigin, runWorkerProof, WorkerProofFailed } from '../src/worker-proof.ts'

/** The secret the fixture binds, so a local run authenticates like a deployed secret binding would. */
const token = Redacted.make('worker-proof-test-token')

type DevWorker = Awaited<ReturnType<typeof unstable_startWorker>>

/** Starts a built bundle in local workerd (Miniflare) with Durable Object SQLite persisted to `persist`. */
const start = (options: { readonly config: string; readonly persist: string }) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const worker = await unstable_startWorker({
        config: options.config,
        dev: { server: { port: 0 }, inspector: false, persist: options.persist, logLevel: 'warn', watch: false, enableContainers: false, generateTypes: false },
      })
      await worker.ready
      return worker
    }),
    (worker: DevWorker) => Effect.promise(() => worker.dispose()),
  )

/**
 * A Worker that answers everything a smoke asks about the edge and nothing about storage. Its `/health`, its bearer check
 * and its missing `/probe` are real; `threads.create` answers a fresh id and forgets it, `threads.list` is always empty.
 * In `open` mode the bearer check is skipped, which is what an empty secret binding does on a real deployment.
 */
const fixture = `
const json = (body, status) =>
  new Response(JSON.stringify(body), { status: status ?? 200, headers: { 'content-type': 'application/json' } })

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (request.method === 'GET' && url.pathname === '/health') return json({ status: 'ok' })
    if (request.method === 'GET' && url.pathname === '/probe') return json({ _tag: 'NotFound' }, 404)
    if (request.method !== 'POST' || !url.pathname.startsWith('/invoke/')) return json({ _tag: 'NotFound' }, 404)
    const operation = url.pathname.slice('/invoke/'.length)
    if (env.PROOF_MODE !== 'open' && request.headers.get('authorization') !== 'Bearer ' + env.PROOF_TOKEN)
      return json({ _tag: 'Unauthenticated', reason: 'send Authorization: Bearer <token>' }, 401)
    if (operation === 'threads.create') return json({ id: crypto.randomUUID(), title: 'cloudflare-proof', project: 'cloudflare-proof' })
    if (operation === 'threads.list') return json({ threads: [], next: null })
    return json({ _tag: 'OperationFailed', operationId: operation, error: { _tag: 'ThreadNotFound' } }, 422)
  },
}
`

/** The fixture, bundled for workerd, served on its own loopback origin; its state is a temp directory nothing reuses. */
const withFakeWorker = <A, E, R>(mode: 'forgetful' | 'open', use: (origin: string) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: `notrecode-proof-${mode}-` })
    const entry = path.join(directory, 'fixture.js')
    yield* fs.writeFileString(entry, fixture)
    yield* bundleWorker({ entry, file: path.join(directory, 'worker.js'), minify: true })
    const config = path.join(directory, 'wrangler.json')
    yield* fs.writeFileString(
      config,
      JSON.stringify({
        name: `notrecode-proof-${mode}`,
        main: 'worker.js',
        compatibility_date: '2026-11-01',
        no_bundle: true,
        vars: { PROOF_TOKEN: Redacted.value(token), PROOF_MODE: mode },
      }),
    )
    const worker = yield* start({ config, persist: path.join(directory, 'state') })
    return yield* use((yield* Effect.promise(() => worker.url)).origin)
  }).pipe(Effect.scoped)

const said = (failure: WorkerProofFailed) => `${failure.phase}: ${failure.observed}`
const phases = (failure: WorkerProofFailed) => failure.checks.map(check => `${check.phase}:${check.status}`)

describe('Cloudflare smoke: authenticated Durable Object writes and per-installation isolation', () => {
  it.layer(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer), { excludeTestServices: true })(it => {
    it.effect(
      'a healthy worker without real SQLite is not a pass: health, auth and probe pass, the marker does not',
      () =>
        withFakeWorker('forgetful', origin =>
          Effect.gen(function* () {
            const failure = yield* Effect.flip(runWorkerProof({ origin, token, seed: true }))
            assert.instanceOf(failure, WorkerProofFailed, 'a worker that stores nothing must not pass the smoke')
            assert.strictEqual(failure.phase, 'seed', said(failure))
            assert.deepStrictEqual(
              phases(failure),
              ['health:passed', 'auth:passed', 'probe:passed', 'seed:failed'],
              'every edge check passes on this worker, so health-only green is what a skipped write check would report',
            )
          }),
        ),
      // Justified: one fixture bundle plus one workerd boot, then one smoke run of four requests.
      20_000,
    )

    it.effect(
      'a worker whose secret binding is empty is not a pass: health passes, the unauthenticated write does not',
      () =>
        withFakeWorker('open', origin =>
          Effect.gen(function* () {
            const failure = yield* Effect.flip(runWorkerProof({ origin, token, seed: true }))
            assert.instanceOf(failure, WorkerProofFailed, 'a worker that answers every write must not pass the smoke')
            assert.strictEqual(failure.phase, 'auth', said(failure))
            assert.deepStrictEqual(phases(failure), ['health:passed', 'auth:failed'])
          }),
        ),
      // Justified: one fixture bundle plus one workerd boot, then two requests before the smoke stops.
      20_000,
    )

    it.effect(
      'proves authenticated Durable Object writes, the marker round trip and isolation with one seed and one periodic run',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const bundle = yield* ensureWorker({ minify: true })
          const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-worker-proof-' })
          yield* fs.copyFile(bundle.path, path.join(directory, 'worker.js'))
          // The real Worker and its real `ThreadsObject`, with no `NOTRECODE_PROBE`: the smoke asserts the probe is absent.
          const config = path.join(directory, 'wrangler.json')
          yield* fs.writeFileString(
            config,
            JSON.stringify({
              name: 'notrecode-worker-proof-test',
              main: 'worker.js',
              compatibility_date: '2026-11-01',
              no_bundle: true,
              durable_objects: {
                bindings: [
                  { name: 'THREADS', class_name: 'ThreadsObject' },
                  { name: 'RELAY', class_name: 'RelayRoom' },
                ],
              },
              migrations: [
                { tag: 'v1', new_sqlite_classes: ['ThreadsObject'] },
                { tag: 'v2', new_sqlite_classes: ['RelayRoom'] },
              ],
              vars: {
                NOTRECODE_TOKEN: Redacted.value(token),
                NOTRECODE_PARTICIPANT: 'proof-runner',
                NOTRECODE_INSTALLATIONS: 'default,proof-primary,proof-isolation',
              },
            }),
          )
          const worker = yield* start({ config, persist: path.join(directory, 'state') })
          const origin = (yield* Effect.promise(() => worker.url)).origin

          // Plain HTTP only for a literal loopback origin; a deployment origin must be https.
          const insecure = yield* Effect.flip(proofOrigin('http://notrecode.example'))
          assert.strictEqual(insecure.phase, 'setup', said(insecure))
          assert.strictEqual((yield* proofOrigin(origin)).origin, origin, 'the local workerd origin is literal loopback')
          assert.strictEqual((yield* proofOrigin('https://notrecode-threads.example.workers.dev')).protocol, 'https:')

          // A periodic run reads; it never seeds, so without the owner's id it stops before the first request.
          const unseeded = yield* Effect.flip(runWorkerProof({ origin, token }))
          assert.strictEqual(unseeded.phase, 'setup', said(unseeded))
          assert.include(unseeded.hint, '--seed')

          const seeded = yield* runWorkerProof({ origin, token, seed: true })
          assert.isTrue(seeded.ok, JSON.stringify(seeded.checks))
          if (seeded.thread === null) assert.fail('the seed run returns the marker id it found or created')
          const thread = seeded.thread

          // The seed is idempotent: a second owner run finds the one marker instead of adding a second.
          const again = yield* runWorkerProof({ origin, token, seed: true })
          assert.isTrue(again.ok, JSON.stringify(again.checks))
          assert.strictEqual(again.thread, thread, 'a second seed run reuses the marker')

          const periodic = yield* runWorkerProof({ origin, token, thread })
          assert.isTrue(periodic.ok, JSON.stringify(periodic.checks))
          assert.deepStrictEqual(
            periodic.checks.map(check => `${check.phase}:${check.status}`),
            ['health:passed', 'auth:passed', 'probe:passed', 'marker:passed', 'isolation:passed'],
            'a periodic run checks everything and seeds nothing',
          )
          assert.strictEqual(periodic.checks.find(check => check.phase === 'marker')?.count, 1, 'the marker is the only one')
          assert.strictEqual(periodic.checks.find(check => check.phase === 'isolation')?.count, 0, 'the second installation lists none')
          assert.strictEqual(periodic.thread, thread)
        }).pipe(Effect.scoped),
      // Justified: one workerd boot (and a bundle rebuild when the checkout changed), then four smoke runs of five to six
      // requests each, the first of which initialises two Durable Objects and their SQLite databases.
      30_000,
    )
  })
})
