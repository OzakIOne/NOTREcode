import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { Deferred, Effect, Layer } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'

const sha256 = (text: string) =>
  Effect.flatMap(Digest.Digest, digest => digest.digestHex(Digest.sha256, new TextEncoder().encode(text))).pipe(Effect.provide(Digest.layerWebCrypto))

export interface AppOptions {
  readonly files: Readonly<Record<string, string>>
  /** Stated in the list of files instead of the real checksum. */
  readonly wrongChecksum?: string
  readonly data?: string
  /** Names of the description to change; `null` takes one away. */
  readonly description?: Readonly<Record<string, string | null>>
  /** This path never answers while the test runs. */
  readonly hangs?: string
  /** Answers instead of the app for one path. */
  readonly answers?: Readonly<Record<string, () => HttpServerResponse.HttpServerResponse>>
}

/** A small app on 127.0.0.1 at `/notes/`, written from the protocol page. `seen` keeps what reached it. */
export const fabricApp = Effect.fn('test app')(function* (options: AppOptions) {
  const seen: Array<{ readonly path: string; readonly headers: Readonly<Record<string, string | undefined>> }> = []
  const stated: Record<string, string> = {}
  for (const [path, text] of Object.entries(options.files)) stated[path] = path === options.wrongChecksum ? '0'.repeat(64) : yield* sha256(text)
  const ended = yield* Deferred.make<HttpServerResponse.HttpServerResponse>()
  const context = yield* Layer.build(NodeHttpServer.layerTest)
  const base = yield* Effect.gen(function* () {
    const address = yield* HttpServer.addressFormattedWith(each => Effect.succeed(each))
    yield* HttpServer.serveEffect(
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const { pathname, search } = new URL(request.url, 'http://fixture')
        seen.push({ path: pathname + search, headers: request.headers })
        const own = options.answers?.[pathname]
        if (own !== undefined) return own()
        if (pathname === options.hangs) return yield* Deferred.await(ended)

        if (pathname === '/notes/')
          return HttpServerResponse.text('<h1>Notes</h1>', { contentType: 'text/html', headers: { link: '</a>; rel="next", </notes/_fabric>; rel="fabric"' } })
        if (pathname === '/plain') return HttpServerResponse.text('<!-- <link rel="fabric" href="/no"> --><p>hello</p>', { contentType: 'text/html' })
        if (pathname === '/in-page') return HttpServerResponse.text("<link href='/notes/_fabric' rel=fabric>", { contentType: 'text/html' })
        if (pathname === '/notes/_fabric') {
          if (request.headers['accept'] !== 'application/json') return HttpServerResponse.text('In plain words.')
          const description = {
            app: `${address}/notes/`,
            version: '12',
            source: '/notes/_fabric/source/12',
            data: options.data === undefined ? null : '/notes/_fabric/data/12',
            inbox: '/notes/_fabric/inbox',
            somethingNew: { of: 'tomorrow' },
            ...options.description,
          }
          return HttpServerResponse.text(JSON.stringify(description), { contentType: 'application/json' })
        }
        if (/^\/notes\/_fabric\/source\/1[12]$/u.test(pathname)) return HttpServerResponse.text(JSON.stringify(stated), { contentType: 'application/json' })
        const wanted = /^\/notes\/_fabric\/source\/1[12]\/(.+)$/u.exec(pathname)?.[1]
        const text = wanted === undefined ? undefined : options.files[decodeURIComponent(wanted)]
        if (text !== undefined) return HttpServerResponse.text(text)
        if (pathname === '/notes/_fabric/data/12' && options.data !== undefined)
          return HttpServerResponse.text(options.data, { contentType: 'application/json' })
        return HttpServerResponse.text('{"error":"not here"}', { status: 404, contentType: 'application/json' })
      }),
    )

    return address
  }).pipe(Effect.provideContext(context))
  // Runs before the server's own end, which waits for every open answer.
  yield* Effect.addFinalizer(() => Deferred.succeed(ended, HttpServerResponse.empty()))

  return { base, address: `${base}/notes/`, seen }
})
