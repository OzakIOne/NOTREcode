import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { assert, describe, it } from '@effect/vitest'
import { SecretNotFound, type SecretsShape, Secrets } from '@notrecode/runtime-contracts/secrets'
import { Effect, Layer, Redacted } from 'effect'
import { FetchHttpClient, HttpClient, HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { makeGitLabForge } from '../src/gitlab-forge.ts'
import { ForgeSelection } from '../src/pull-requests.ts'

/**
 * One merge request exactly as GitLab REST v4 records it, sanitized to a placeholder group and project and no token:
 * `opened` is what v4 calls an open merge request, and `iid` is the number a project shows. Replayed by an in-process
 * server, so no test reaches the network.
 */
const recordedMergeRequest = {
  id: 901,
  iid: 12,
  project_id: 42,
  title: 'Publish the thread change',
  description: 'Recorded merge request body that the operation must not return.',
  state: 'opened',
  source_branch: 'topic',
  target_branch: 'main',
  web_url: 'https://gitlab.example/grp/proj/-/merge_requests/12',
  author: { username: 'someone' },
}

/** One request a fake GitLab received: its method, its encoded path and query, the token header, and the body. */
interface RecordedRequest {
  readonly method: string
  readonly path: string
  readonly token: string | undefined
  readonly body: string
}

/**
 * A local GitLab: records every request, answers the recorded v4 shapes, and reports the created merge request
 * afterwards, which is what makes a second list see the first one. `merged` answers the same shape in the state GitLab
 * reports for a merged merge request.
 */
const fakeGitLab = (options: { readonly merged?: boolean } = {}) =>
  Effect.gen(function* () {
    const requests: Array<RecordedRequest> = []
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    const baseUrl = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const url = new URL(request.url, 'http://gitlab')
          requests.push({ method: request.method, path: url.pathname + url.search, token: request.headers['private-token'], body: yield* request.text })
          if (request.method === 'POST') return yield* HttpServerResponse.json(recordedMergeRequest, { status: 201 })
          const state = options.merged === true ? 'merged' : 'opened'
          const seen = options.merged === true || requests.some(recorded => recorded.method === 'POST')
          return yield* HttpServerResponse.json(seen ? [{ ...recordedMergeRequest, state }] : [])
        }).pipe(Effect.orDie),
      )
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))

    return { baseUrl, requests }
  })

const token: SecretsShape = { resolve: () => Effect.succeed(Redacted.make('fixture-token-never-printed')) }
const missingToken: SecretsShape = {
  resolve: ref => Effect.fail(new SecretNotFound({ ref, variable: 'NOTRECODE_SECRET_GITLAB', message: 'not set', hint: 'notre secrets set GITLAB' })),
}

describe('GitLab forge adapter', () => {
  it.effect('lists and opens a merge request for a self-hosted remote, with the token header and the encoded project path', () =>
    Effect.gen(function* () {
      const gitlab = yield* fakeGitLab()
      const client = yield* HttpClient.HttpClient
      const target = yield* ForgeSelection.of({ remote: 'git@gitlab.example:grp/proj.git', settings: { gitlab: { apiBase: `${gitlab.baseUrl}/api/v4` } } })
      if (target.forge !== 'gitlab') assert.fail('a self-hosted host in the setting must pick GitLab')
      assert.strictEqual(target.project, 'grp/proj')
      const forge = makeGitLabForge({ project: target.project, secret: 'secret:GITLAB', client, apiBase: target.apiBase })

      assert.deepStrictEqual(yield* forge.list({ head: 'topic' }), [])
      const created = yield* forge.create({ title: 'Publish the thread change', body: '', head: 'topic', base: 'main' })
      assert.deepStrictEqual(created, {
        number: 12,
        title: 'Publish the thread change',
        url: 'https://gitlab.example/grp/proj/-/merge_requests/12',
        state: 'open',
        head: 'topic',
        base: 'main',
      })
      assert.deepStrictEqual(
        gitlab.requests.map(request => `${request.method} ${request.path}`),
        ['GET /api/v4/projects/grp%2Fproj/merge_requests?state=all&per_page=50&source_branch=topic', 'POST /api/v4/projects/grp%2Fproj/merge_requests'],
      )
      // The token arrives in GitLab's own header and never comes back out.
      assert.deepStrictEqual(
        gitlab.requests.map(request => request.token),
        ['fixture-token-never-printed', 'fixture-token-never-printed'],
      )
      assert.deepStrictEqual(JSON.parse(gitlab.requests[1]?.body ?? '{}'), {
        source_branch: 'topic',
        target_branch: 'main',
        title: 'Publish the thread change',
        description: '',
      })
      assert.notInclude(JSON.stringify(created), 'fixture-token-never-printed')
      assert.strictEqual((yield* forge.list({})).length, 1)
    }).pipe(Effect.provide(FetchHttpClient.layer), Effect.provideService(Secrets, token)),
  )

  it.effect('picks GitLab by the remote host: gitlab.com needs no setting, GitHub stays GitHub, a subgroup is one path', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* ForgeSelection.of({ remote: 'https://gitlab.com/grp/proj.git', settings: {} }), {
        forge: 'gitlab',
        apiBase: 'https://gitlab.com/api/v4',
        project: 'grp/proj',
      })
      assert.deepStrictEqual(yield* ForgeSelection.of({ remote: 'git@github.com:example/project.git', settings: {} }), {
        forge: 'github',
        apiBase: undefined,
        owner: 'example',
        repo: 'project',
      })

      const gitlab = yield* fakeGitLab()
      const client = yield* HttpClient.HttpClient
      const target = yield* ForgeSelection.of({
        remote: 'https://gitlab.example/grp/sub/proj.git',
        settings: { gitlab: { apiBase: `${gitlab.baseUrl}/api/v4` } },
      })
      if (target.forge !== 'gitlab') assert.fail('a self-hosted host in the setting must pick GitLab')
      const forge = makeGitLabForge({ project: target.project, secret: 'secret:GITLAB', client, apiBase: target.apiBase })
      yield* forge.list({})
      assert.deepStrictEqual(
        gitlab.requests.map(request => request.path),
        ['/api/v4/projects/grp%2Fsub%2Fproj/merge_requests?state=all&per_page=50'],
      )
    }).pipe(Effect.provide(FetchHttpClient.layer), Effect.provideService(Secrets, token)),
  )

  it.effect('reports a merged merge request as closed, because a thread shows two states', () =>
    Effect.gen(function* () {
      const gitlab = yield* fakeGitLab({ merged: true })
      const client = yield* HttpClient.HttpClient
      const target = yield* ForgeSelection.of({ remote: 'git@gitlab.example:grp/proj.git', settings: { gitlab: { apiBase: `${gitlab.baseUrl}/api/v4` } } })
      if (target.forge !== 'gitlab') assert.fail('a self-hosted host in the setting must pick GitLab')
      const forge = makeGitLabForge({ project: target.project, secret: 'secret:GITLAB', client, apiBase: target.apiBase })
      assert.deepStrictEqual(
        (yield* forge.list({})).map(pullRequest => pullRequest.state),
        ['closed'],
      )
    }).pipe(Effect.provide(FetchHttpClient.layer), Effect.provideService(Secrets, token)),
  )

  it.effect('refuses a host that is neither a public forge nor in the setting, and names the setting', () =>
    Effect.gen(function* () {
      const refused = yield* Effect.result(ForgeSelection.of({ remote: 'git@code.example:grp/proj.git', settings: {} }))
      if (refused._tag !== 'Failure') assert.fail('an unknown host must refuse')
      assert.include(refused.failure.message, 'code.example')
      assert.include(refused.failure.hint, 'notre config set workspace.pullRequests.gitlab.apiBase')
      assert.include(refused.failure.hint, 'https://code.example/api/v4')
    }),
  )

  it.effect('refuses a missing token before any request and names the secrets command', () =>
    Effect.gen(function* () {
      const gitlab = yield* fakeGitLab()
      const client = yield* HttpClient.HttpClient
      const target = yield* ForgeSelection.of({ remote: 'git@gitlab.example:grp/proj.git', settings: { gitlab: { apiBase: `${gitlab.baseUrl}/api/v4` } } })
      if (target.forge !== 'gitlab') assert.fail('a self-hosted host in the setting must pick GitLab')
      const forge = makeGitLabForge({ project: target.project, secret: 'secret:GITLAB', client, apiBase: target.apiBase })
      const result = yield* Effect.result(forge.list({}))
      if (result._tag !== 'Failure') assert.fail('a missing token must refuse')
      assert.include(result.failure.message, 'secret:GITLAB is not set')
      assert.include(result.failure.hint, 'notre secrets set GITLAB')
      assert.deepStrictEqual(gitlab.requests, [])
    }).pipe(Effect.provide(FetchHttpClient.layer), Effect.provideService(Secrets, missingToken)),
  )
})
