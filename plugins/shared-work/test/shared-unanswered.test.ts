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

/** The list a read gets: nothing shared yet, so the read is about who the person is. */
const answeredList = { _tag: 'List', tag: 't-1', version: 1, epoch: 'e1', now: 1_000, items: [] } as const
/** The people of the workspace: the one answer only a maintainer reads. */
const people = { _tag: 'People', people: [{ name: 'main', role: 'maintainer', computers: 1, invitedBy: null }] } as const

/**
 * One kept connection read twice through the same client: the first read asks who the person is and gets no answer, the
 * second one gets the `People` answer. What `shared-work.json` keeps between them is the whole question.
 */
it.effect('a read the service did not answer for keeps no role, so the next read asks again', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped()
    const kept = path.join(directory, 'shared-work.json')
    yield* fs.writeFileString(kept, JSON.stringify({ address: 'http://localhost:9000', workspace: 'sample', alias: 'secret:TEST' }))
    let asked = 0
    const client = HttpClient.make(request => {
      if (request.method === 'GET') return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(answeredList)))
      asked += 1

      return asked === 1
        ? Effect.fail(new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request, description: 'connection refused' }) }))
        : Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(people)))
    })
    const shared = sharedClient(directory, () => Effect.succeed(Redacted.make('invented-token')))
    const read = shared.list.pipe(Effect.provide(Layer.succeed(HttpClient.HttpClient, client)))
    // Nothing came back for `People`: this read says contributor, and writes no role down.
    assert.strictEqual((yield* read).me.role, 'contributor')
    assert.notInclude(yield* fs.readFileString(kept), 'role', 'a read that got no answer keeps no role')
    // The service answers the next read, so the maintainer's verbs are known for the life of the connection.
    assert.strictEqual((yield* read).me.role, 'maintainer')
    assert.include(yield* fs.readFileString(kept), '"role":"maintainer"')
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)

/**
 * The service client sets a status on every reply but 200, so an outage (503) has one too: only the refusal a contributor
 * gets for `People` (403) is the service's own answer about who the person is.
 */
it.effect('a People request the service failed on (503) keeps no role, so the next read asks again', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped()
    const kept = path.join(directory, 'shared-work.json')
    yield* fs.writeFileString(kept, JSON.stringify({ address: 'http://localhost:9000', workspace: 'sample', alias: 'secret:TEST' }))
    let asked = 0
    const client = HttpClient.make(request => {
      if (request.method === 'GET') return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(answeredList)))
      asked += 1

      return Effect.succeed(HttpClientResponse.fromWeb(request, asked === 1 ? new Response('{}', { status: 503 }) : Response.json(people)))
    })
    const shared = sharedClient(directory, () => Effect.succeed(Redacted.make('invented-token')))
    const read = shared.list.pipe(Effect.provide(Layer.succeed(HttpClient.HttpClient, client)))
    assert.strictEqual((yield* read).me.role, 'contributor')
    assert.notInclude(yield* fs.readFileString(kept), 'role', 'a read the service failed on keeps no role')
    assert.strictEqual((yield* read).me.role, 'maintainer')
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)

/** A contributor asking for `People` is refused with 403: that refusal is an answer, and kept. */
it.effect('the refusal a contributor gets for People (403) is kept as contributor', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped()
    const kept = path.join(directory, 'shared-work.json')
    yield* fs.writeFileString(kept, JSON.stringify({ address: 'http://localhost:9000', workspace: 'sample', alias: 'secret:TEST' }))
    const client = HttpClient.make(request =>
      Effect.succeed(HttpClientResponse.fromWeb(request, request.method === 'GET' ? Response.json(answeredList) : new Response('{}', { status: 403 }))),
    )
    const shared = sharedClient(directory, () => Effect.succeed(Redacted.make('invented-token')))
    assert.strictEqual((yield* shared.list.pipe(Effect.provide(Layer.succeed(HttpClient.HttpClient, client)))).me.role, 'contributor')
    assert.include(yield* fs.readFileString(kept), '"role":"contributor"')
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)

it.effect('a service that answers with a refusal still points at the connection', () =>
  Effect.gen(function* () {
    const failure = yield* readWith(HttpClient.make(request => Effect.succeed(HttpClientResponse.fromWeb(request, new Response('{}', { status: 401 })))))
    assert.strictEqual(failure.message, 'Cannot read shared work.')
    assert.include(failure.hint, 'secret alias')
  }),
)
