import { assert, describe, it } from '@effect/vitest'
import { Kernel, withInvocation } from '@maocode/kernel'
import { human } from '@maocode/kernel-test/invocation'
import { shareLinksCreate, shareLinksRevoke } from '@maocode/share-links/contracts'
import { messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { Effect, Layer, Option } from 'effect'
import { FetchHttpClient, HttpClient } from 'effect/http'
import { Runtime, server } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

const alice = human('alice')

const fetchPage = (url: string) =>
  Effect.gen(function* () {
    const response = yield* (yield* HttpClient.HttpClient).get(url)
    return { status: response.status, headers: response.headers, body: yield* response.text }
  }).pipe(Effect.orDie)

const fetchPut = (url: string) =>
  Effect.gen(function* () {
    const response = yield* (yield* HttpClient.HttpClient).put(url)
    return { status: response.status }
  }).pipe(Effect.orDie)

describe('share links on the server profile', () => {
  it.layer(Layer.mergeAll(FetchHttpClient.layer, platform), { excludeTestServices: true })(it => {
    it.effect(
      'GET /share/<token> serves the redacted page behind a strict CSP; revoke and unknown tokens are the same 404',
      () =>
        Effect.gen(function* () {
          const dirs = yield* scratch
          yield* dirs.writeJson(dirs.installationFile, {
            server: { port: 0, tokens: [{ token: 'secret:ALICE', participant: { id: 'alice', kind: 'human' } }] },
            plugins: { builtin: { 'share-links': { enabled: true } } },
          })
          yield* Effect.gen(function* () {
            const kernel = yield* Kernel
            const running = Option.getOrThrow((yield* Runtime).server)
            const thread = yield* kernel.invoke(threadsCreate, { title: '<script>alert(1)</script>' }).pipe(withInvocation(alice))
            yield* kernel
              .invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'the key sk-proj-abcdefghijklmnop1234 in /Users/alex/x' }] })
              .pipe(withInvocation(alice))
            const created = yield* kernel.invoke(shareLinksCreate, { thread: thread.id }).pipe(withInvocation(alice))

            const page = yield* fetchPage(`${running.url}${created.path}`)
            assert.strictEqual(page.status, 200)
            assert.strictEqual(page.headers['content-type'], 'text/html; charset=utf-8')
            assert.strictEqual(
              page.headers['content-security-policy'],
              "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
            )
            assert.strictEqual(page.headers['x-robots-tag'], 'noindex, nofollow, noarchive, nosnippet')
            assert.strictEqual(page.headers['cache-control'], 'no-store')
            assert.strictEqual(page.headers['referrer-policy'], 'no-referrer')
            assert.strictEqual(page.headers['x-frame-options'], 'DENY')
            assert.strictEqual(page.headers['x-content-type-options'], 'nosniff')
            assert.include(page.body, '[REDACTED:api-key]')
            assert.include(page.body, '~/x')
            assert.notInclude(page.body, '<script')
            assert.include(page.body, '&lt;script&gt;alert(1)&lt;/script&gt;')

            yield* kernel.invoke(shareLinksRevoke, { id: created.share.id, confirm: true }).pipe(withInvocation(alice))
            const revoked = yield* fetchPage(`${running.url}${created.path}`)
            assert.strictEqual(revoked.status, 404)
            assert.include(revoked.body, 'This link is not available')

            const unknown = yield* fetchPage(`${running.url}/share/msl_unknown`)
            assert.strictEqual(unknown.status, 404)
            assert.strictEqual(unknown.body, revoked.body, 'unknown and revoked share the same page')
            assert.strictEqual(unknown.headers['content-security-policy'], page.headers['content-security-policy'])
          }).pipe(
            withInvocation(alice),
            Effect.provide(
              server({ project: null, pluginLoad: 'off' }).pipe(
                Layer.provide(environment({ NOTRECODE_HOME: dirs.home, NOTRECODE_SECRET_ALICE: 'alice-token' })),
              ),
            ),
          )
        }).pipe(Effect.scoped),
      // Boots the runtime and binds a server; the share plugin's migrations run too.
      30_000,
    )

    it.effect(
      'with the plugin off, /share/ still answers the same 404 page',
      () =>
        Effect.gen(function* () {
          const dirs = yield* scratch
          yield* dirs.writeJson(dirs.installationFile, {
            server: { port: 0, tokens: [{ token: 'secret:ALICE', participant: { id: 'alice', kind: 'human' } }] },
          })
          yield* Effect.gen(function* () {
            const running = Option.getOrThrow((yield* Runtime).server)
            const page = yield* fetchPage(`${running.url}/share/msl_unknown`)
            assert.strictEqual(page.status, 404)
            assert.include(page.body, 'This link is not available')
            assert.strictEqual((yield* fetchPut(`${running.url}/share/msl_unknown`)).status, 405, 'GET and POST only')
            // The route is a page, not part of the token-authenticated transport.
            assert.strictEqual((yield* fetchPage(`${running.url}/share/`)).status, 404)
          }).pipe(
            Effect.provide(
              server({ project: null, pluginLoad: 'off' }).pipe(
                Layer.provide(environment({ NOTRECODE_HOME: dirs.home, NOTRECODE_SECRET_ALICE: 'alice-token' })),
              ),
            ),
          )
        }).pipe(Effect.scoped),
      // Boots the runtime and binds a server even though the plugin is off: the route is always mounted.
      30_000,
    )
  })
})
