import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path } from 'effect'
import { Base64 } from 'effect/encoding'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'
import { embeddedWebAssets, loadAssetsFrom } from '../src/assets-source.ts'
import { webAppRoute } from '../src/route.ts'

const encode = (text: string) => new TextEncoder().encode(text)
const page = encode('<html><head></head><body>café</body></html>')
const marked = encode('<html><head><meta name="notrecode-served" content="1"></head><body>café</body></html>')
const binary = Uint8Array.of(0, 255, 128, 13, 10, 0)
const asset = '/assets/font-Ab12.woff2'

const pack = (bytes: Uint8Array) =>
  Effect.promise(async () => {
    const stream = new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new CompressionStream('brotli'))
    return Base64.encode(new Uint8Array(await new Response(stream).arrayBuffer()))
  })

describe('the same build on disk and embedded in a binary', () => {
  for (const source of ['disk', 'embedded'] as const) {
    it.effect(`${source} preserves the marked page and binary asset across encoding fallbacks`, () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const disk = Effect.gen(function* () {
          const root = yield* fs.makeTempDirectoryScoped({ prefix: 'web-asset-equivalence-' })
          yield* fs.makeDirectory(path.join(root, 'assets'))
          yield* fs.writeFile(path.join(root, 'index.html'), page)
          yield* fs.writeFile(path.join(root, asset.slice(1)), binary)

          return Option.getOrThrow(yield* loadAssetsFrom(root))
        })
        const assets = source === 'disk' ? yield* disk : embeddedWebAssets({ '/index.html': yield* pack(page), [asset]: yield* pack(binary) })
        const route = webAppRoute({ assets: Effect.succeed(Option.some(assets)) })
        const read = Effect.fnUntraced(function* (key: string, offer: string, coding: 'br' | 'gzip' | null, expected: Uint8Array) {
          const request = HttpServerRequest.fromWeb(new Request(`http://localhost${key}`, { headers: { 'accept-encoding': offer } }))
          const response = HttpServerResponse.toWeb(yield* route.pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, request)))
          assert.strictEqual(response.status, 200)
          assert.strictEqual(response.headers.get('vary'), 'accept-encoding')
          assert.strictEqual(response.headers.get('content-encoding'), coding)
          const body = yield* Effect.promise(() => response.arrayBuffer())
          const decoded =
            coding === null
              ? body
              : yield* Effect.promise(() => {
                  const stream = new Blob([body]).stream().pipeThrough(new DecompressionStream(coding === 'br' ? 'brotli' : 'gzip'))
                  return new Response(stream).arrayBuffer()
                })
          assert.deepStrictEqual(new Uint8Array(decoded), expected, `${key} with ${offer}`)
        })

        yield* read('/', 'gzip', 'gzip', marked)
        yield* read('/join', 'gzip;q=0, identity', null, marked)
        yield* read(asset, 'br', source === 'embedded' ? 'br' : null, binary)
        yield* read(asset, 'br;q=0.0, gzip', 'gzip', binary)
        yield* read(asset, 'br;q=0, gzip;q=0', null, binary)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    )
  }
})
