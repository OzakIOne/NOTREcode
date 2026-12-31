import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeNodeHttpServer } from '@notrecode/transport'
import { Effect } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { nodeHttpClientLayer } from '../src/node.ts'

describe('the MCP forwarder HTTP client on Node', () => {
  it.live('answers through NodeHttpClient, never global fetch whose undici cuts a response with no headers after 300 s', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
        yield* server.serve(
          Effect.map(HttpServerRequest.HttpServerRequest, request => HttpServerResponse.text(request.headers['x-fetch-marker'] ?? 'ok')),
        )
        const url = HttpServer.formatAddress(server.address)
        const response = yield* Effect.gen(function* () {
          const client = yield* HttpClient.HttpClient
          return yield* client.execute(HttpClientRequest.get(url))
        }).pipe(
          Effect.provide(nodeHttpClientLayer),
          Effect.provideService(FetchHttpClient.RequestInit, { headers: { 'x-fetch-marker': 'fetch' } }),
        )
        assert.strictEqual(response.status, 200)
        assert.strictEqual(yield* response.text, 'ok')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )
})
