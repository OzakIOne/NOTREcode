import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { layerStaticTokens } from '@notrecode/transport'
import type { HttpMountEntry } from '@notrecode/transport/http-mount'
import { makeNodeHttpServer } from '@notrecode/transport/node-server'
import { Effect } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpServer } from 'effect/http'
import { httpMount } from '../src/http-mount.ts'

/** The prefix the server mounts for one `plugins.builtin.triggers` entry, or `undefined` when it mounts none. */
const prefixFor = (entry: HttpMountEntry | undefined) =>
  Effect.gen(function* () {
    const kernel = yield* makeKernel([])
    const route = yield* httpMount({
      kernel,
      prefix: '/hooks/',
      entry,
      participant: { id: 'owner', kind: 'human' },
      authenticate: layerStaticTokens(new Map()),
      resolveSecret: () => Effect.succeed(undefined),
    })

    return route?.prefix
  }).pipe(Effect.scoped)

/** The webhook route comes from the triggers plugin's own settings, not from a runtime that reads them by id. */
describe('the triggers webhook mount', () => {
  it.effect('serves the manifest prefix by default and the configured path when one is set', () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* prefixFor(undefined), '/hooks/', 'no settings: the manifest prefix')
      assert.strictEqual(yield* prefixFor({ config: { webhooks: { enabled: true, path: '/in/' } } }), '/in/', 'webhooks.path moves it')
    }),
  )

  it.effect('mounts nothing when the entry or its webhooks are off', () =>
    Effect.gen(function* () {
      assert.isUndefined(yield* prefixFor({ enabled: false }), 'the plugin off')
      assert.isUndefined(yield* prefixFor({ config: { webhooks: { enabled: false } } }), 'its webhooks off')
    }),
  )
})

/** The route served as the runtime serves it, with a kernel that has no triggers plugin: an answer naming it got that far. */
const deliver = (bytes: number) =>
  Effect.gen(function* () {
    const kernel = yield* makeKernel([])
    const route = yield* httpMount({
      kernel,
      prefix: '/hooks/',
      entry: undefined,
      participant: { id: 'owner', kind: 'human' },
      authenticate: layerStaticTokens(new Map()),
      resolveSecret: () => Effect.succeed(undefined),
    })
    if (route === undefined) return assert.fail('the default entry mounts the webhook route')
    const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
    yield* server.serve(route.app)
    const client = yield* HttpClient.HttpClient
    const response = yield* client.execute(
      HttpClientRequest.post(`${HttpServer.formatAddress(server.address)}/hooks/deploy`).pipe(HttpClientRequest.bodyText('x'.repeat(bytes))),
    )

    return { status: response.status, text: yield* response.text }
  }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer))

describe('a webhook delivery body', () => {
  it.live('over 25 MiB is refused 413 before the kernel sees it', () =>
    Effect.gen(function* () {
      const response = yield* deliver(26 * 1024 * 1024)

      assert.strictEqual(response.status, 413)
      assert.notInclude(response.text, 'triggers plugin')
    }),
  )

  it.live('over the server default reaches the kernel', () =>
    Effect.gen(function* () {
      const response = yield* deliver(2 * 1024 * 1024)

      assert.strictEqual(response.status, 404)
      assert.include(response.text, 'the triggers plugin is not loaded')
    }),
  )
})
