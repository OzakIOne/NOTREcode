import { devPageSecurityHeaders, pageSecurityHeaders } from '@notrecode/runtime-contracts/page-security-headers'
import { Host } from '@notrecode/host/host'
import { makeNodeHttpServer } from '@notrecode/transport'
import { BuiltFile } from '@notrecode/transport/built-file'
import { Effect, FileSystem, Path } from 'effect'
import { HttpClient, HttpClientRequest, FetchHttpClient, HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { PageStore } from '../page-store.ts'

/** One tag the dev entry adds to the page's head: the transport's address and the token the page signs in with. */
export interface PageMeta {
  readonly name: string
  readonly content: string
}

const withMeta = (html: string, metas: ReadonlyArray<PageMeta>) =>
  html.replace('<head>', `<head>${metas.map(meta => `<meta name="${meta.name}" content="${meta.content}">`).join('')}`)

/**
 * The page from a finished build (`page-build.ts`), answered as the Vite dev server answers it: the same meta tags, the
 * app's index for a path that names no file (the pairing page's), and a plugin frame from the transport. Nothing is
 * compiled, and any number of sessions share the directory: each server only notes there that it reads it, so the store
 * keeps the build while the server, and any browser on it, still runs.
 *
 * The build's files are answered by the served route's own code: compressed, and cached by the browser as there. Its
 * assets carry the served policy unchanged. Only the document connects to the separate runtime.
 */
export const serveBuiltPage = Effect.fn('built page serve')(function* (options: {
  readonly directory: string
  readonly host: string
  readonly port: number
  /** The transport's `http://host:port`, which answers `/ui/frame/*`. */
  readonly transport: string
  readonly metas: (as: string) => ReadonlyArray<PageMeta>
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* PageStore.hold({ directory: options.directory, pid: (yield* Host).pid })
  const headers = { ...devPageSecurityHeaders(options.transport), 'cache-control': 'no-store' }
  const index = yield* fs.readFileString(path.join(options.directory, 'index.html'))
  const listed = yield* fs.readDirectory(options.directory, { recursive: true })
  // Compressed on its first request and kept: a session loads a part of the build, and pays for that part only.
  const files = new Map(
    yield* Effect.forEach(
      listed.map(file => ({ file, name: `/${file.split(path.sep).join('/')}` })).filter(({ name }) => name !== '/index.html'),
      ({ file, name }) =>
        Effect.map(
          Effect.cached(Effect.flatMap(fs.readFile(path.join(options.directory, file)), bytes => BuiltFile.compressed(name, bytes))),
          read => [name, read] as const,
        ),
    ),
  )
  const server = yield* makeNodeHttpServer({ port: options.port, host: options.host })

  yield* server.serve(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const url = new URL(request.url, 'http://page')
      if (url.pathname.startsWith('/ui/frame/')) {
        const client = yield* HttpClient.HttpClient
        return HttpServerResponse.fromClientResponse(yield* client.execute(HttpClientRequest.get(`${options.transport}${request.url}`)))
      }
      const file = files.get(url.pathname)
      if (file !== undefined) return yield* BuiltFile.answer(request, url.pathname, yield* file, pageSecurityHeaders)

      return HttpServerResponse.text(withMeta(index, options.metas(url.searchParams.get('as') ?? '')), {
        contentType: 'text/html; charset=utf-8',
        headers,
      })
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  )

  return HttpServer.formatAddress(server.address)
})
