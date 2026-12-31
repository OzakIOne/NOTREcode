import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Path, Redacted } from 'effect'
import { HttpClient, HttpClientError, HttpClientResponse } from 'effect/http'
import { sharedClient } from '../src/client.ts'
import { SharedWorkFailure } from '../src/contracts.ts'

/** A kept connection read through `client`: the failure the Shared page and `notre shared-work list` show. */
const readWith = (client: HttpClient.HttpClient) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped()
    yield* fs.writeFileString(
      path.join(directory, 'shared-work.json'),
      JSON.stringify({ address: 'http://localhost:9000', workspace: 'sample', alias: 'secret:TEST' }),
    )
    const shared = sharedClient(directory, () => Effect.succeed(Redacted.make('invented-token')))

    return yield* Effect.flip(shared.list).pipe(Effect.provide(Layer.succeed(HttpClient.HttpClient, client)))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

it.effect('a service that does not answer is named as such, with no address, workspace or alias to check', () =>
  Effect.gen(function* () {
    const failure = yield* readWith(
      HttpClient.make(request =>
        Effect.fail(new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request, description: 'connection refused' }) })),
      ),
    )
    assert.instanceOf(failure, SharedWorkFailure)
    assert.strictEqual(failure.message, 'The shared work service did not answer.')
    assert.notInclude(failure.hint, 'secret alias')
  }),
)

it.effect('a service that answers with a refusal still points at the connection', () =>
  Effect.gen(function* () {
    const failure = yield* readWith(HttpClient.make(request => Effect.succeed(HttpClientResponse.fromWeb(request, new Response('{}', { status: 401 })))))
    assert.strictEqual(failure.message, 'Cannot read shared work.')
    assert.include(failure.hint, 'secret alias')
  }),
)
