import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeNodeHttpServer } from '@maocode/transport'
import { Effect } from 'effect'
import { HttpServer, HttpServerResponse } from 'effect/http'
import { setupLink } from '../src/setup-link.ts'
import { served } from '../src/served.ts'
import { runCliIn, scratch } from './harness.ts'

/**
 * `mao setup --web` is a link to the web UI's own setup page (`<server>/?setup`), never a second setup app: the running
 * `mao serve` of this home answers it, and the link carries a one-use login code so a browser that never signed in lands
 * on the setup page instead of the sign-in screen.
 */
describe('mao setup --web', () => {
  it('puts ?setup before the login fragment, so the code still never reaches a server log', () => {
    assert.strictEqual(setupLink.url('http://127.0.0.1:7340/#login=abc'), 'http://127.0.0.1:7340/?setup#login=abc')
    assert.strictEqual(setupLink.url('http://127.0.0.1:7340'), 'http://127.0.0.1:7340/?setup')
    assert.strictEqual(setupLink.url('https://box.tail.ts.net:3000/?thread=t1#login=x'), 'https://box.tail.ts.net:3000/?setup#login=x')
  })

  it('names the one action left, opened or not', () => {
    const url = 'http://127.0.0.1:7340/?setup#login=abc'
    assert.deepStrictEqual(setupLink.lines({ url, opened: false, serving: false }), [`setup: ${url}`, 'next: open that link in a browser to finish setup'])
    assert.deepStrictEqual(setupLink.lines({ url, opened: true, serving: true }), [
      `setup: ${url}`,
      'next: finish setup in the browser tab that opened (NOTRECODE_OPEN=0 skips opening it); Ctrl+C stops the server',
    ])
  })

  it.live(
    'prints the running server’s setup page with a one-use login code, and exits',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        // A `mao serve` of this home, as `served` reads one: an address recorded by a live pid that answers /health.
        const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
        yield* Effect.forkScoped(server.serve(Effect.succeed(HttpServerResponse.text('ok'))))
        const origin = HttpServer.formatAddress(server.address)
        yield* served.record({ home: dirs.home, url: origin })
        const result = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['setup', '--web'], env: { NOTRECODE_OPEN: '0' } })
        assert.isTrue(result.success, result.output)
        assert.match(result.stdout.trim(), new RegExp(`^setup: ${origin.replaceAll('.', String.raw`\.`)}/\\?setup#login=\\S+$`, 'u'))
        assert.include(result.stderr, 'next: open that link in a browser to finish setup')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie),
    30_000,
  )

  it.live(
    'has no page to pick: the page it opens is the web UI’s own',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const refused = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['setup', '--web', '--page', 'app'] })
        assert.isFalse(refused.success, refused.output)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie),
    30_000,
  )
})
