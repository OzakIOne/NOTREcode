import { assert, describe, it } from '@effect/vitest'
import { Effect, Layer, Redacted } from 'effect'
import { Secrets } from '@notrecode/runtime-contracts/secrets'
import { makeGitHubForge } from '../src/github-forge.ts'
import { type ForgePullRequest, PullRequestFetch } from '../src/pull-request-fetch.ts'
import { tokenForge } from '../src/pull-request-forge.ts'
import { fakeHttp } from './fake-forge.ts'

const { sidesOf, headMissing, isLeftover, leftoverIdOf } = PullRequestFetch

const pull: ForgePullRequest = {
  number: 7,
  title: 'feat: widgets',
  url: 'https://github.com/acme/widget/pull/7',
  repositoryUrl: 'https://github.com/acme/widget.git',
  state: 'open',
  author: 'mona',
  crossRepository: false,
  fork: null,
  headName: 'feature',
  baseName: 'release/1.x',
  headCommit: 'a'.repeat(40),
  baseCommit: 'b'.repeat(40),
}
const github = { headRef: (number: number) => `refs/pull/${number}/head` }

const secrets = Layer.succeed(Secrets, { resolve: ref => Effect.succeed(Redacted.make(`token-of-${ref}`)) })

interface GithubPull {
  readonly number: number
  readonly title: string
  readonly html_url: string
  readonly state: string
  readonly merged_at: string | null
  readonly user: { readonly login: string }
  readonly head: { readonly ref: string; readonly sha: string; readonly repo: { readonly full_name: string } | null }
  readonly base: { readonly ref: string; readonly sha: string; readonly repo: { readonly full_name: string } }
}

/** What GitHub REST answers for one pull request, cut to what is read. */
const githubPull: GithubPull = {
  number: 7,
  title: 'feat: widgets',
  html_url: 'https://github.com/acme/widget/pull/7',
  state: 'closed',
  merged_at: null,
  user: { login: 'mona' },
  head: { ref: 'feature', sha: 'a'.repeat(40), repo: { full_name: 'acme/widget' } },
  base: { ref: 'main', sha: 'b'.repeat(40), repo: { full_name: 'acme/widget' } },
}

describe('the pull request fetch, pure parts', () => {
  it("reads the forge's ref and the base branch first, and a merged pull request's base from its commit", () => {
    assert.deepStrictEqual(sidesOf(github, pull), {
      head: ['refs/pull/7/head', 'a'.repeat(40)],
      base: ['refs/heads/release/1.x', 'b'.repeat(40)],
    })
    assert.deepStrictEqual(sidesOf(github, { ...pull, state: 'merged' }).base, ['b'.repeat(40), 'refs/heads/release/1.x'])
    assert.deepStrictEqual(sidesOf(github, { ...pull, baseCommit: null }).base, ['refs/heads/release/1.x'])
  })

  it('names the fork to add when the head is gone, else the remote to pass', () => {
    const fromFork = headMissing(github, { ...pull, crossRepository: true, fork: 'someone/widget' }, 'origin')
    assert.strictEqual(fromFork.repository, 'someone/widget')
    assert.include(fromFork.hint, 'git remote add someone https://github.com/someone/widget.git')
    assert.include(headMissing(github, pull, 'origin').hint, 'git remote add upstream https://github.com/acme/widget.git')
  })

  it('lists refs as leftovers once their pull request closed or nobody fetched them for the grace period', () => {
    const now = 100 * 86_400_000
    assert.isTrue(isLeftover({ state: 'merged', fetchedAt: now }, now, 7))
    assert.isTrue(isLeftover({ state: 'closed', fetchedAt: now }, now, 7))
    assert.isFalse(isLeftover({ state: 'open', fetchedAt: now - 6 * 86_400_000 }, now, 7))
    assert.isTrue(isLeftover({ state: 'open', fetchedAt: now - 7 * 86_400_000 }, now, 7))
    assert.match(leftoverIdOf({ gitDir: '/r/.git', number: 7 }), /^[a-z][a-z0-9-]*:.+$/u, 'a leftover id the ledger accepts')
  })
})

describe('a GitHub pull request read with the token', () => {
  const read = (answer: typeof githubPull) => {
    const { client } = fakeHttp(() => ({ status: 200, body: answer }))
    return makeGitHubForge({ owner: 'acme', repo: 'widget', secret: 'secret:GITHUB', client }).pullRequestCommits(7).pipe(Effect.provide(secrets))
  }

  it.effect('tells merged from closed, a fork from a branch, and a deleted fork', () =>
    Effect.gen(function* () {
      const closed = yield* read(githubPull)
      assert.deepStrictEqual([closed.state, closed.crossRepository, closed.fork], ['closed', false, null])
      const merged = yield* read({ ...githubPull, merged_at: '2026-12-01T10:00:00Z' })
      assert.strictEqual(merged.state, 'merged')
      const fork = yield* read({ ...githubPull, head: { ...githubPull.head, repo: { full_name: 'someone/widget' } } })
      assert.deepStrictEqual([fork.crossRepository, fork.fork], [true, 'someone/widget'])
      const deleted = yield* read({ ...githubPull, head: { ...githubPull.head, repo: null } })
      assert.deepStrictEqual([deleted.crossRepository, deleted.fork], [true, null])
    }),
  )

  it.effect("git gets the token for github.com only, and none for a custom API origin's repositories", () =>
    Effect.gen(function* () {
      const { client } = fakeHttp(() => ({ status: 200, body: githubPull }))
      const forge = yield* tokenForge('git@github.com:acme/widget.git', { forges: { github: { secret: 'secret:GITHUB' } }, http: client })
      assert.isDefined(forge.access)
      if (forge.access === undefined) return
      const access = yield* forge.access.pipe(Effect.provide(secrets))
      assert.strictEqual(access.url, 'https://github.com/acme/widget.git')
      assert.strictEqual(access.environment['GIT_CONFIG_KEY_0'], 'http.https://github.com/.extraHeader')
      const custom = yield* tokenForge('git@github.com:acme/widget.git', {
        forges: { github: { secret: 'secret:GITHUB', apiBase: 'https://proxy.example/api' } },
        http: client,
      })
      assert.isUndefined(custom.access)
    }),
  )

  it.effect('without a token, a GitHub remote also names the GitHub pull requests plugin; a GitLab remote names only its token', () =>
    Effect.gen(function* () {
      const github = yield* tokenForge('git@github.com:acme/widget.git', undefined).pipe(Effect.flip)
      assert.strictEqual(github._tag, 'PullRequestProviderMissing')
      assert.include(github.hint, 'secret:GITHUB')
      assert.include(github.hint, '`notre plugins enable pull-requests-github`')
      const gitlab = yield* tokenForge('git@gitlab.com:acme/widget.git', undefined).pipe(Effect.flip)
      assert.include(gitlab.hint, 'workspace.pullRequests.gitlab.secret')
      assert.notInclude(gitlab.hint, 'pull-requests-github')
    }),
  )

  it.effect('a remote on another host is refused before any token is read', () =>
    Effect.gen(function* () {
      const { client, requests } = fakeHttp(() => ({ status: 200, body: githubPull }))
      const refused = yield* tokenForge('git@git.example.org:acme/widget.git', { forges: { github: { secret: 'secret:GITHUB' } }, http: client }).pipe(
        Effect.flip,
      )
      assert.strictEqual(refused._tag, 'PullRequestForgeFailed')
      assert.include(refused.hint, 'workspace.pullRequests.gitlab.apiBase')
      assert.deepStrictEqual(requests, [])
    }),
  )
})
