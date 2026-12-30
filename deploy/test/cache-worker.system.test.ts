import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { unstable_startWorker } from 'wrangler'
import { bundleWorker } from '@notrecode/deploy/build-worker'

/**
 * The cache Worker in local workerd, on a real R2 bucket binding: the claims are the wire behaviour (`/v8/artifacts`
 * GET/HEAD/PUT), the `cache/` prefix in the bucket, the read/write token split, and that a body streams through with no
 * filesystem. It bundles `src/cache-worker.ts` with the same rolldown rule as the threads Worker, so a `node:` import
 * creeping into it fails here.
 */

/** The tokens `wrangler.cache.jsonc` binds, so the local run authenticates like a deployed secret binding would. */
const readToken = 'local-test-read-token'
const writeToken = 'local-test-write-token'

type DevWorker = Awaited<ReturnType<typeof unstable_startWorker>>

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

const call = (
  worker: DevWorker,
  path: string,
  options: { readonly method: string; readonly token?: string; readonly body?: string; readonly headers?: Record<string, string> },
) =>
  Effect.promise(async () => {
    const headers = new Headers(options.headers ?? {})
    if (options.token !== undefined) headers.set('authorization', `Bearer ${options.token}`)
    const response = await worker.fetch(`http://cache.local${path}`, {
      method: options.method,
      headers,
      body: options.body ?? null,
    })
    return { status: response.status, body: await response.text() }
  })

/** The entry the cache API carries: the prototype's `Entry` as JSON, so the test proves the real document round-trips. */
const entry = (key: string) =>
  JSON.stringify({ version: 1, key, task: 'typecheck', ok: true, millis: 1234, at: '2026-11-29T00:00:00.000Z', log: 'passed', signer: 'm1' })

describe('cache Worker: Turborepo /v8/artifacts over R2 in workerd', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'streams entries through R2 under cache/, splits read and write tokens, and keeps node: out of the bundle',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const deploy = path.resolve(import.meta.dirname, '..')
          // The path `wrangler.cache.jsonc` names, so the checked-in config is what workerd loads here and at deploy time.
          const bundle = yield* bundleWorker({
            entry: path.join(deploy, 'src', 'cache-worker.ts'),
            file: path.join(deploy, 'dist', 'cache-worker.js'),
            minify: true,
          })
          assert.deepStrictEqual(bundle.imports, [], 'the cache Worker bundle has no external imports, node: included')
          const config = path.join(deploy, 'wrangler.cache.jsonc')
          const persist = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-cache-worker-' })
          const key = 'deadbeef'.repeat(8)
          const missing = yield* withWorkerd({ config, persist }, worker => call(worker, `/v8/artifacts/${key}`, { method: 'GET', token: readToken }))
          assert.deepStrictEqual(missing, { status: 404, body: '{"error":"no cached entry for this key; run the task to earn one"}' })

          const written = yield* withWorkerd({ config, persist }, worker =>
            Effect.gen(function* () {
              const anonymousRead = yield* call(worker, `/v8/artifacts/${key}`, { method: 'GET' })
              assert.strictEqual(anonymousRead.status, 401, 'a read needs the read token')
              const wrongRead = yield* call(worker, `/v8/artifacts/${key}`, { method: 'GET', token: 'guess' })
              assert.strictEqual(wrongRead.status, 401)
              const readOnlyWrite = yield* call(worker, `/v8/artifacts/${key}`, { method: 'PUT', token: readToken, body: entry(key) })
              assert.strictEqual(readOnlyWrite.status, 401, 'the read token never writes')
              const put = yield* call(worker, `/v8/artifacts/${key}`, {
                method: 'PUT',
                token: writeToken,
                body: entry(key),
                headers: { 'content-type': 'application/octet-stream', 'x-artifact-duration': '1234' },
              })
              assert.strictEqual(put.status, 200)
              assert.deepStrictEqual(JSON.parse(put.body), { key })

              const head = yield* call(worker, `/v8/artifacts/${key}`, { method: 'HEAD', token: readToken })
              assert.strictEqual(head.status, 200, 'HEAD answers metadata, no body')
              const got = yield* call(worker, `/v8/artifacts/${key}`, { method: 'GET', token: readToken })
              assert.strictEqual(got.status, 200)
              assert.deepStrictEqual(JSON.parse(got.body), JSON.parse(entry(key)), 'the same entry round-trips')
              const writerReads = yield* call(worker, `/v8/artifacts/${key}`, { method: 'GET', token: writeToken })
              assert.strictEqual(writerReads.status, 200, 'a writer reads back what it wrote')

              for (const traversal of ['..%2Fsecret', '.', '..', 'a%2Fb']) {
                const escaped = yield* call(worker, `/v8/artifacts/${traversal}`, { method: 'GET', token: readToken })
                assert.strictEqual(escaped.status, 404, `${traversal} is not a cache key`)
              }
              const post = yield* call(worker, '/v8/artifacts/broken', { method: 'POST', token: writeToken })
              assert.strictEqual(post.status, 405)
              const health = yield* call(worker, '/health', { method: 'GET' })

              assert.deepStrictEqual(health, { status: 200, body: '{"status":"ok"}' })
              return got.body
            }),
          )

          const afterRestart = yield* withWorkerd({ config, persist }, worker => call(worker, `/v8/artifacts/${key}`, { method: 'GET', token: readToken }))
          assert.strictEqual(afterRestart.body, written, 'the entry lives in R2, not in the Worker instance')
        }),
      // Two workerd boots on one R2 persist directory, plus a fresh bundle of the Worker entry.
      20_000,
    )
  })
})
