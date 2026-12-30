import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { Deferred, Effect, Layer, Stream } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'

/** The bearer key every test resolves: the fixture asserts it arrives, and no ledger record may hold it. */
export const testKey = 'sk-jev-test'

export interface RecordedRequest {
  readonly path: string
  readonly authorization: string | undefined
  /** The `TypeSafe-Danger-Zone-Images` header, which Jev requires before it reads an asset. */
  readonly imagesHeader: string | undefined
  readonly body: unknown
}

/** One Jev answer in the endpoint's own shape, with the tokens it reports. */
const answer = (probability: number) => ({
  model: 'jev-latest',
  answers: { verdict: { type: 'noul', noul: probability } },
  usage: { input_tokens: 120, output_tokens: 8 },
})

/**
 * A real HTTP server on 127.0.0.1 answering like Jev: a confident pass, a confident fail, a rejected key, an
 * unreadable body and one that only answers when a test releases it. It records every request, so a test can assert
 * what reached the network (a cache hit sends nothing) and what it carried.
 */
export const jevSite = Effect.gen(function* () {
  const requests: Array<RecordedRequest> = []
  /** `/jev/slow` answers only once this completes, so a test can assert the timeout first. */
  const release = yield* Deferred.make<void>()
  const context = yield* Layer.build(NodeHttpServer.layerTest)
  const baseUrl = yield* Effect.gen(function* () {
    yield* HttpServer.serveEffect(
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const url = new URL(request.url, 'http://fixture')
        requests.push({
          path: url.pathname,
          authorization: request.headers['authorization'],
          imagesHeader: request.headers['typesafe-danger-zone-images'],
          body: yield* request.json,
        })
        switch (url.pathname) {
          case '/jev/pass':
            return HttpServerResponse.text(JSON.stringify(answer(0.92)), { contentType: 'application/json' })
          case '/jev/fail':
            return HttpServerResponse.text(JSON.stringify(answer(0.08)), { contentType: 'application/json' })
          case '/jev/refused':
            return HttpServerResponse.text('{"error":"bad key"}', { status: 401, contentType: 'application/json' })
          case '/jev/bad-request':
            return HttpServerResponse.text('{"error":"image too small"}', { status: 400, contentType: 'application/json' })
          case '/jev/garbage':
            return HttpServerResponse.text('{"answers":{}}', { contentType: 'application/json' })
          case '/jev/slow-body':
            return HttpServerResponse.stream(
              Stream.encodeText(Stream.concat(Stream.succeed('{'), Stream.fromEffect(Deferred.await(release)).pipe(Stream.map(() => '}')))),
              { contentType: 'application/json' },
            )
          case '/jev/slow':
            yield* Deferred.await(release)
            return HttpServerResponse.text(JSON.stringify(answer(0.92)), { contentType: 'application/json' })
          default:
            return HttpServerResponse.text('not found', { status: 404 })
        }
      }),
    )
    return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
  }).pipe(Effect.provideContext(context))

  return { baseUrl, requests, release: Deferred.succeed(release, undefined) }
})
