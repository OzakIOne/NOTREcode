import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { SecretNotFound, Secrets } from '@maocode/runtime-contracts/secrets'
import { Effect, FileSystem, Path, Redacted } from 'effect'
import { makeGitHubForge } from '../src/github-forge.ts'
import { decodeGitHubPulls, replayGitHub } from './github-replay.ts'

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return decodeGitHubPulls(yield* fs.readFileString(path.join(import.meta.dirname, 'fixtures', 'github-pulls.json')))
})

const token = { resolve: () => Effect.succeed(Redacted.make('fixture-token-never-printed')) }

describe('GitHub forge adapter', () => {
  it.effect('lists and creates pull requests against the recorded fixture, never the network', () =>
    Effect.gen(function* () {
      const replay = replayGitHub(yield* fixture)
      const forge = makeGitHubForge({ owner: 'example', repo: 'project', secret: 'secret:GITHUB', client: replay.client })
      assert.deepStrictEqual(yield* forge.list({ head: 'topic' }), [])
      const created = yield* forge.create({ title: 'Publish the thread change', body: '', head: 'topic', base: 'main' })
      assert.deepStrictEqual(created, {
        number: 7,
        title: 'Publish the thread change',
        url: 'https://github.com/example/project/pull/7',
        state: 'open',
        head: 'topic',
        base: 'main',
      })
      assert.deepStrictEqual(replay.requests, [
        'GET https://api.github.com/repos/example/project/pulls?state=all&per_page=50&head=example%3Atopic',
        'POST https://api.github.com/repos/example/project/pulls',
      ])
      assert.strictEqual((yield* forge.list({})).length, 1)
      // Every request carries the redirect policy that keeps the Authorization header on api.github.com.
      assert.deepStrictEqual(replay.redirects, ['error', 'error', 'error'])
    }).pipe(Effect.provide(NodeServices.layer), Effect.provideService(Secrets, token)),
  )

  it.effect('refuses a redirect instead of following it, so the token stays on the fixed origin', () =>
    Effect.gen(function* () {
      const replay = replayGitHub(yield* fixture, { redirected: true })
      const forge = makeGitHubForge({ owner: 'example', repo: 'project', secret: 'secret:GITHUB', client: replay.client })
      const result = yield* Effect.result(forge.list({}))
      if (result._tag !== 'Failure') assert.fail('a redirect must refuse')
      assert.include(result.failure.message, 'GitHub request failed (302')
      assert.include(result.failure.hint, 'check the GitHub status page')
      assert.notInclude(JSON.stringify(result), 'evil.example')
      assert.deepStrictEqual(replay.requests, ['GET https://api.github.com/repos/example/project/pulls?state=all&per_page=50'])
      assert.deepStrictEqual(replay.redirects, ['error'])
    }).pipe(Effect.provide(NodeServices.layer), Effect.provideService(Secrets, token)),
  )

  it.effect('refuses a missing token before any request and names the command', () =>
    Effect.gen(function* () {
      const replay = replayGitHub(yield* fixture)
      const forge = makeGitHubForge({ owner: 'example', repo: 'project', secret: 'secret:GITHUB', client: replay.client })
      const result = yield* Effect.result(forge.list({}))
      if (result._tag !== 'Failure') assert.fail('a missing token must refuse')
      assert.include(result.failure.message, 'secret:GITHUB is not set')
      assert.include(result.failure.hint, 'mao secrets set GITHUB')
      assert.deepStrictEqual(replay.requests, [])
    }).pipe(
      Effect.provide(NodeServices.layer),
      Effect.provideService(Secrets, {
        resolve: ref => Effect.fail(new SecretNotFound({ ref, variable: 'NOTRECODE_SECRET_GITHUB', message: 'not set', hint: 'mao secrets set GITHUB' })),
      }),
    ),
  )

  it.effect('refuses a rate limit with one next step and without echoing the token', () =>
    Effect.gen(function* () {
      const replay = replayGitHub(yield* fixture, { rateLimited: true })
      const forge = makeGitHubForge({ owner: 'example', repo: 'project', secret: 'secret:GITHUB', client: replay.client })
      const result = yield* Effect.result(forge.list({}))
      if (result._tag !== 'Failure') assert.fail('a rate limit must refuse')
      assert.strictEqual(result.failure.message, 'GitHub rate limit reached.')
      assert.include(result.failure.hint, 'Wait for the rate limit to reset')
      assert.notInclude(JSON.stringify(result), 'fixture-token-never-printed')
    }).pipe(Effect.provide(NodeServices.layer), Effect.provideService(Secrets, token)),
  )

  it.effect('refuses when no secret store is loaded, so a token is never looked up by accident', () =>
    Effect.gen(function* () {
      const replay = replayGitHub(yield* fixture)
      const forge = makeGitHubForge({ owner: 'example', repo: 'project', secret: 'secret:GITHUB', client: replay.client })
      const result = yield* Effect.result(forge.list({}))
      if (result._tag !== 'Failure') assert.fail('a missing secret store must refuse')
      assert.include(result.failure.hint, 'mao plugins enable secrets')
      assert.deepStrictEqual(replay.requests, [])
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
