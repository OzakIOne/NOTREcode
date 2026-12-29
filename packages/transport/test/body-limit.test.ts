import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { ByteSize, Effect, Ref } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { bodyText, withBodyLimit } from '../src/body-limit.ts'
import { type Authenticated, layerStaticTokens, serve } from '../src/index.ts'
import { makeNodeHttpServer } from '../src/node-server.ts'
import { makeFixtures } from './fixtures.ts'

const mebibyte = 1024 * 1024

const post = (url: string, bytes: number) =>
  Effect.flatMap(HttpClient.HttpClient, client => client.execute(HttpClientRequest.post(url).pipe(HttpClientRequest.bodyText('x'.repeat(bytes)))))

/** A server whose app records when its handler got past the body read. */
const serving = Effect.fn(function* (
  route: (app: Effect.Effect<HttpServerResponse.HttpServerResponse, unknown, HttpServerRequest.HttpServerRequest>) => typeof app,
) {
  const handled = yield* Ref.make(0)
  const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
  const app = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const body = yield* bodyText(request)
    yield* Ref.update(handled, count => count + 1)

    return HttpServerResponse.text(String(body.length))
  })
  yield* server.serve(route(app))

  return { url: HttpServer.formatAddress(server.address), handled }
})

describe('a request body on a Node server', () => {
  it.live('over the default limit is answered 413 without the handler running', () =>
    Effect.gen(function* () {
      const { url, handled } = yield* serving(app => app)

      const response = yield* post(url, 2 * mebibyte)

      assert.strictEqual(response.status, 413)
      assert.strictEqual(yield* Ref.get(handled), 0, 'the handler never saw the body')
    }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer)),
  )

  it.live('under the default limit reaches the handler whole', () =>
    Effect.gen(function* () {
      const { url, handled } = yield* serving(app => app)

      const response = yield* post(url, 1000)

      assert.strictEqual(response.status, 200)
      assert.strictEqual(yield* response.text, '1000')
      assert.strictEqual(yield* Ref.get(handled), 1)
    }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer)),
  )

  it.live('over the default limit reaches a route that raised its own', () =>
    Effect.gen(function* () {
      const { url } = yield* serving(withBodyLimit(ByteSize.mebibytes(4)))

      const response = yield* post(url, 2 * mebibyte)

      assert.strictEqual(response.status, 200)
      assert.strictEqual(yield* response.text, String(2 * mebibyte))
    }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer)),
  )
})

describe('POST /invoke on the transport', () => {
  const alice: Authenticated = { participant: { id: 'alice', kind: 'human' }, scope: {} }
  const invoke = (url: string, text: string) =>
    Effect.flatMap(HttpClient.HttpClient, http =>
      http.execute(
        HttpClientRequest.post(`${url}/invoke/log.append`).pipe(
          HttpClientRequest.bodyText(JSON.stringify({ text }), 'application/json'),
          HttpClientRequest.setHeader('authorization', 'Bearer alice-token'),
        ),
      ),
    )
  const start = (limits: { readonly maxFrameBytes?: number }) =>
    Effect.gen(function* () {
      const fixtures = yield* makeFixtures
      const kernel = yield* makeKernel([fixtures.plugin])
      return yield* serve({ expose: ['log.append'], ...limits }).pipe(
        Effect.provideService(Kernel, kernel),
        Effect.provide(layerStaticTokens(new Map([['alice-token', alice]]))),
      )
    })

  it.live('takes a body over the server default and under server.maxFrameBytes', () =>
    Effect.gen(function* () {
      const server = yield* start({})

      const response = yield* invoke(server.url, 'x'.repeat(2 * mebibyte))

      assert.strictEqual(response.status, 200)
    }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer)),
  )

  it.live('refuses a body over server.maxFrameBytes with its hint', () =>
    Effect.gen(function* () {
      const server = yield* start({ maxFrameBytes: 2_048 })

      const response = yield* invoke(server.url, 'x'.repeat(4_096))

      assert.strictEqual(response.status, 400)
      assert.include(JSON.stringify(yield* response.json), 'server.maxFrameBytes')
    }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer)),
  )
})
