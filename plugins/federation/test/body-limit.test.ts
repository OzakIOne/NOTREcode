import { assert, describe, it } from '@effect/vitest'
import { WireError } from '@notrecode/kernel/errors'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { HttpClient, HttpClientRequest } from 'effect/http'
import { nodeFederationLayer } from '../src/platform.ts'
import { startInstallation } from './harness.ts'

const mebibyte = 1_048_576

const started = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-federation-body-' })
  return yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite') })
})

const send = (options: { readonly request: HttpClientRequest.HttpClientRequest; readonly bytes: number }) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const response = yield* client.execute(options.request.pipe(HttpClientRequest.bodyText('x'.repeat(options.bytes))))

    return { status: response.status, text: yield* response.text }
  }).pipe(Effect.orDie)

describe('a federation request body', () => {
  it.live('over the call limit is refused 413 with a hint before any decoding', () =>
    Effect.gen(function* () {
      const installation = yield* started
      const response = yield* send({ request: HttpClientRequest.post(`${installation.url}/federation/call`), bytes: 33 * mebibyte })

      assert.strictEqual(response.status, 413)
      const error = Schema.decodeUnknownSync(WireError)(JSON.parse(response.text))
      assert.strictEqual(error._tag, 'InvalidInput')
      assert.include(response.text, '32 MiB')
    }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
  )

  it.live('on a method other than POST is refused 405 whatever its size', () =>
    Effect.gen(function* () {
      const installation = yield* started
      const response = yield* send({ request: HttpClientRequest.put(`${installation.url}/federation/call`), bytes: 33 * mebibyte })

      assert.strictEqual(response.status, 405)
    }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
  )

  it.live('under the call limit still reaches the signed-request check', () =>
    Effect.gen(function* () {
      const installation = yield* started
      const response = yield* send({ request: HttpClientRequest.post(`${installation.url}/federation/call`), bytes: 2 * mebibyte })

      assert.strictEqual(response.status, 400)
      assert.notInclude(response.text, 'limit')
    }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
  )
})
