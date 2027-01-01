import { pageSecurityHeaders } from '@notrecode/runtime-contracts/page-security-headers'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { FetchHttpClient, HttpClient } from 'effect/http'
import { serveBuiltPage } from '../src/server/built-page.ts'

const script = `export const text = '${'the same words again '.repeat(500)}'`

/** A build of three files behind the page server the browser tests and the load measurements run on. */
const served = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-built-page-' })
  yield* fs.makeDirectory(path.join(directory, 'assets'))
  yield* fs.writeFileString(path.join(directory, 'index.html'), '<html><head></head></html>')
  yield* fs.writeFileString(path.join(directory, 'assets', 'app-1a2b3c.js'), script)
  yield* fs.writeFileString(path.join(directory, 'views.json'), '{}')
  const url = yield* serveBuiltPage({
    directory,
    host: '127.0.0.1',
    port: 0,
    transport: 'http://127.0.0.1:1',
    metas: () => [{ name: 'token', content: 'here' }],
  })
  const client = yield* HttpClient.HttpClient

  return (name: string, headers: Record<string, string> = {}) => client.get(new URL(name, url).href, { headers })
})

const provided = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.scoped, Effect.provide([NodeServices.layer, FetchHttpClient.layer]))

describe('the page server of tests and measurements', () => {
  it.live('sends a built file compressed and kept by the browser, as the real server does', () =>
    provided(
      Effect.gen(function* () {
        const get = yield* served
        const answer = yield* get('/assets/app-1a2b3c.js', { 'accept-encoding': 'gzip' })
        assert.strictEqual(answer.headers['content-encoding'], 'gzip')
        assert.isBelow(Number(answer.headers['content-length']), script.length / 10)
        assert.strictEqual(answer.headers['cache-control'], 'public, max-age=31536000, immutable')
        assert.strictEqual(yield* answer.text, script)
        const plain = yield* get('/assets/app-1a2b3c.js', { 'accept-encoding': 'identity' })
        assert.isUndefined(plain.headers['content-encoding'])
        assert.strictEqual(yield* plain.text, script)
      }),
    ),
  )

  it.live('answers a file whose name stays the same with 304 while it is unchanged', () =>
    provided(
      Effect.gen(function* () {
        const get = yield* served
        const first = yield* get('/views.json')
        assert.strictEqual(first.headers['cache-control'], 'no-cache')
        assert.strictEqual((yield* get('/views.json', { 'if-none-match': first.headers['etag'] ?? '' })).status, 304)
      }),
    ),
  )

  it.live('serves the production policy on / with only the session transport added', () =>
    provided(
      Effect.gen(function* () {
        const get = yield* served
        const page = yield* get('/')
        assert.strictEqual(page.status, 200)
        assert.strictEqual(page.headers['cache-control'], 'no-store')
        assert.strictEqual(page.headers['referrer-policy'], pageSecurityHeaders['referrer-policy'])
        assert.strictEqual(page.headers['x-content-type-options'], pageSecurityHeaders['x-content-type-options'])
        const policy = page.headers['content-security-policy'] ?? ''
        assert.include(policy, "connect-src 'self' http://127.0.0.1:1 ws://127.0.0.1:1;")
        assert.include(policy, "img-src 'self' http://127.0.0.1:1 data: blob:;")
        assert.include(policy, "script-src 'self' data:", 'the runtime serves the page no script')
        assert.strictEqual(policy.replaceAll(/ (?:http|ws):\/\/127\.0\.0\.1:1/gu, ''), pageSecurityHeaders['content-security-policy'])
      }),
    ),
  )

  it.live('answers the page for a path that names no file and keeps the served asset policy', () =>
    provided(
      Effect.gen(function* () {
        const get = yield* served
        const page = yield* get('/pair')
        assert.include(yield* page.text, '<meta name="token" content="here">')
        assert.strictEqual(page.headers['cache-control'], 'no-store')
        const asset = yield* get('/assets/app-1a2b3c.js')
        assert.strictEqual(asset.headers['content-security-policy'], pageSecurityHeaders['content-security-policy'])
      }),
    ),
  )
})
