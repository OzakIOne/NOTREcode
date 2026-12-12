import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@maocode/kernel'
import { Effect, Layer, Option, Schema } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { Runtime, server } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

/**
 * `GET`/`HEAD`/`PUT /v8/artifacts/:key` served by the server profile out of the installation's own cache, the way a fleet
 * machine with no R2 credentials reads a pass another machine earned: the same wire API the R2 Worker answers, so the one
 * `tooling/cache` client speaks to both. The tokens are the split the plan asks for: a read is open unless a read token is
 * configured, and a write needs a cache write token of the installation's own — never the owner credential, so a fleet
 * writer holds nothing that reaches `@ui` or `@admin`.
 */

const ownerToken = 'owner-token-8a3f'
const writeToken = 'writer-token-6d90'
const readToken = 'reader-token-2b7c'
const key = 'c'.repeat(64)

const alice = { server: { port: 0, tokens: [{ token: 'secret:ALICE', participant: { id: 'alice', kind: 'human' } }] } }

/** The entry `tooling/cache/store.ts` writes: the document a signature covers, stored and served byte for byte. */
const entry = JSON.stringify({ version: 1, key, task: 'typecheck', ok: true, millis: 1200, at: '2026-11-29T00:00:00.000Z', log: 'passed' })

const call = (options: { readonly url: string; readonly method: 'GET' | 'HEAD' | 'PUT'; readonly token?: string; readonly body?: string }) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const base = HttpClientRequest.make(options.method)(`${options.url}/v8/artifacts/${key}`)
    const withBody = options.body === undefined ? base : HttpClientRequest.bodyText(base, options.body, 'application/json')
    const request = options.token === undefined ? withBody : HttpClientRequest.setHeader(withBody, 'authorization', `Bearer ${options.token}`)
    const response = yield* client.execute(request)
    return { status: response.status, body: yield* response.text }
  }).pipe(Effect.orDie)

/** The secrets a boot resolves: the owner credential the write must not accept, and the writer's own alias. */
const secrets = {
  NOTRECODE_SECRET_ALICE: ownerToken,
  NOTRECODE_SECRET_SERVER_OWNER: ownerToken,
  NOTRECODE_SECRET_CACHE_WRITE: writeToken,
  NOTRECODE_SECRET_CACHE_READ: readToken,
}

describe('the fleet cache over the server profile', () => {
  it.layer(Layer.mergeAll(FetchHttpClient.layer, platform), { excludeTestServices: true })(it => {
    it.effect(
      'refuses every write, the owner credential included, until a cache write token is configured',
      () =>
        Effect.gen(function* () {
          const dirs = yield* scratch
          yield* dirs.writeJson(dirs.installationFile, { ...alice, plugins: { builtin: { cache: { enabled: true } } } })
          yield* Effect.gen(function* () {
            const runtime = yield* Runtime
            const running = Option.getOrThrow(runtime.server)
            assert.deepStrictEqual(yield* call({ url: running.url, method: 'GET' }), {
              status: 404,
              body: '{"error":"no cached entry for this key; run the task to earn one"}',
            })
            // The owner credential is not a cache write token: an installation with no `cache.writeToken` refuses writes
            // and names the two commands that give a writer a key of its own.
            const owner = yield* call({ url: running.url, method: 'PUT', token: ownerToken, body: entry })
            assert.strictEqual(owner.status, 500, 'the owner token does not write to the cache')
            assert.include(owner.body, 'mao secrets set CACHE_WRITE_TOKEN', 'the refusal names the command that issues a key')
            assert.include(owner.body, "mao config set cache.writeToken 'secret:CACHE_WRITE_TOKEN'", 'and the one that points the cache at it')
            const anonymous = yield* call({ url: running.url, method: 'PUT', body: entry })
            assert.strictEqual(anonymous.status, 500, 'nor does an anonymous writer')
            assert.isNull(
              yield* Effect.gen(function* () {
                const kernel = yield* Kernel
                return yield* kernel.invokeEncoded('cache.get', { key })
              }),
              'and nothing was stored by the refused writes',
            )
          }).pipe(Effect.provide(server({ project: null, pluginLoad: 'off' }).pipe(Layer.provide(environment({ NOTRECODE_HOME: dirs.home, ...secrets })))))
        }).pipe(Effect.scoped),
      60_000,
    )

    it.effect(
      'serves a PUT entry back on GET and HEAD once a writer key is configured, and 404s a miss',
      () =>
        Effect.gen(function* () {
          const dirs = yield* scratch
          yield* dirs.writeJson(dirs.installationFile, {
            ...alice,
            plugins: { builtin: { cache: { enabled: true, config: { writeToken: 'secret:CACHE_WRITE' } } } },
          })
          yield* Effect.gen(function* () {
            const runtime = yield* Runtime
            const running = Option.getOrThrow(runtime.server)
            const anonymous = yield* call({ url: running.url, method: 'PUT', body: entry })
            assert.strictEqual(anonymous.status, 401, 'a write needs the configured writer key')
            const wrong = yield* call({ url: running.url, method: 'PUT', token: readToken, body: entry })
            assert.strictEqual(wrong.status, 401)
            const owner = yield* call({ url: running.url, method: 'PUT', token: ownerToken, body: entry })
            assert.strictEqual(owner.status, 401, 'the owner credential is not the writer key')
            const written = yield* call({ url: running.url, method: 'PUT', token: writeToken, body: entry })
            assert.deepStrictEqual(written, { status: 200, body: `{"key":"${key}"}` })
            const read = yield* call({ url: running.url, method: 'GET' })
            assert.deepStrictEqual(read, { status: 200, body: entry }, 'the document is served byte for byte: a signature covers it')
            const head = yield* call({ url: running.url, method: 'HEAD' })
            assert.strictEqual(head.status, 200)
            assert.strictEqual(head.body, '', 'HEAD answers metadata only')
            // The bytes a client parses are the writer's own JSON, not a re-encoding.
            assert.deepStrictEqual(JSON.parse(read.body), JSON.parse(entry))
            const stats = yield* Schema.decodeUnknownEffect(Schema.Struct({ entries: Schema.Number }))(
              yield* Effect.flatMap(Kernel, kernel => kernel.invokeEncoded('cache.stats', {})),
            )
            assert.strictEqual(stats.entries, 1)
          }).pipe(Effect.provide(server({ project: null, pluginLoad: 'off' }).pipe(Layer.provide(environment({ NOTRECODE_HOME: dirs.home, ...secrets })))))
        }).pipe(Effect.scoped),
      60_000,
    )

    it.effect(
      'closes reads with a configured read token, lets a writer read back, and mounts no route when the entry is off',
      () =>
        Effect.gen(function* () {
          const dirs = yield* scratch
          yield* dirs.writeJson(dirs.installationFile, {
            ...alice,
            plugins: { builtin: { cache: { enabled: true, config: { readToken: 'secret:CACHE_READ', writeToken: 'secret:CACHE_WRITE' } } } },
          })
          yield* Effect.gen(function* () {
            const runtime = yield* Runtime
            const running = Option.getOrThrow(runtime.server)
            yield* call({ url: running.url, method: 'PUT', token: writeToken, body: entry })
            assert.strictEqual((yield* call({ url: running.url, method: 'GET' })).status, 401, 'a configured read token closes reads')
            assert.strictEqual((yield* call({ url: running.url, method: 'GET', token: readToken })).status, 200)
            assert.strictEqual((yield* call({ url: running.url, method: 'GET', token: writeToken })).status, 200, 'a writer reads back what it wrote')
          }).pipe(Effect.provide(server({ project: null, pluginLoad: 'off' }).pipe(Layer.provide(environment({ NOTRECODE_HOME: dirs.home, ...secrets })))))
        }).pipe(Effect.scoped),
      60_000,
    )

    it.effect(
      'mounts no cache route when the entry is off',
      () =>
        Effect.gen(function* () {
          const dirs = yield* scratch
          yield* dirs.writeJson(dirs.installationFile, alice)
          yield* Effect.gen(function* () {
            const runtime = yield* Runtime
            const running = Option.getOrThrow(runtime.server)
            // With the entry off no mount answers this path, so the request falls through to the transport and the web
            // page as any other GET does: what matters is that it is not a cache answer.
            const answer = yield* call({ url: running.url, method: 'GET' })
            assert.notInclude(answer.body, 'no cached entry', 'the entry off mounts no cache route')
          }).pipe(Effect.provide(server({ project: null, pluginLoad: 'off' }).pipe(Layer.provide(environment({ NOTRECODE_HOME: dirs.home, ...secrets })))))
        }).pipe(Effect.scoped),
      60_000,
    )
  })
})
