import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { definePlugin } from '@notrecode/kernel/plugin'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { leftoversReap, leftoversScan } from '@notrecode/leftovers/contracts'
import { type SecretsShape, Secrets } from '@notrecode/runtime-contracts/secrets'
import { ShellJobs, toolsCorePlugin, Workspace } from '@notrecode/tools-core'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Redacted } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { makeGit } from '../src/git.ts'
import { workspacePlugin } from '../src/index.ts'
import { pullRequestRefKind } from '../src/pull-request-fetch.ts'
import { vcsPullRequestRefs, vcsResolveSource } from '../src/vcs-source-contracts.ts'
import { executable, jjEnvironment } from './harness.ts'

/**
 * A GitLab pull request opened in the code viewer, with the real git: one loopback server is both the REST API and the
 * repository (git's plain-file HTTP protocol), and serves neither without the token. Nothing reaches the network.
 */

const token = 'fixture-token'
const secrets: SecretsShape = { resolve: () => Effect.succeed(Redacted.make(token)) }
const project = 'group/sub/widget'

/** No user config: a credential helper, an identity or a rewrite on the host must not change what git does here. */
const environment = {
  ...jjEnvironment,
  GIT_AUTHOR_NAME: 'Notrecode Test',
  GIT_AUTHOR_EMAIL: 'test@notrecode.local',
  GIT_COMMITTER_NAME: 'Notrecode Test',
  GIT_COMMITTER_EMAIL: 'test@notrecode.local',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
}

interface MergeRequest {
  readonly sha: string | null
  readonly base: string
  readonly state?: 'opened' | 'closed' | 'merged'
  readonly targetBranch?: string
  readonly fromFork?: boolean
}

const mergeRequestJson = (number: number, origin: string, pull: MergeRequest) => ({
  iid: number,
  title: `Merge request ${number}`,
  web_url: `${origin}/${project}/-/merge_requests/${number}`,
  state: pull.state ?? 'opened',
  source_branch: `feature-${number}`,
  target_branch: pull.targetBranch ?? 'main',
  source_project_id: pull.fromFork === true ? 2 : 1,
  target_project_id: 1,
  sha: pull.sha,
  diff_refs: { base_sha: pull.base },
  author: { username: 'mona' },
  updated_at: '2026-12-01T10:00:00Z',
})

const scene = (options: { readonly codeRefused?: boolean; readonly noToken?: boolean } = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-merge-request-' })
    const command = yield* executable('git')
    const runner = yield* makeGit({ command, environment })
    const git = (cwd: string, ...args: ReadonlyArray<string>) => runner.text(args, { cwd })

    const served = path.join(scratch, 'served')
    const bare = path.join(served, `${project}.git`)
    const seed = path.join(scratch, 'seed')
    yield* fs.makeDirectory(bare, { recursive: true })
    yield* git(scratch, 'init', '--bare', '-b', 'main', bare)
    yield* git(scratch, 'init', '-b', 'main', seed)
    const commit = Effect.fnUntraced(function* (file: string, body: string) {
      yield* fs.writeFileString(path.join(seed, file), body)
      yield* git(seed, 'add', '-A')
      yield* git(seed, '-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-m', `add ${file}`)
      return yield* git(seed, 'rev-parse', 'HEAD')
    })
    /** Pushes to the forge's repository; the plain-file protocol reads its refs from `info/refs`. */
    const push = (...specs: ReadonlyArray<string>) =>
      git(seed, 'push', '--quiet', bare, ...specs).pipe(Effect.andThen(git(bare, 'repack', '-adq')), Effect.andThen(git(bare, 'update-server-info')))
    const base = yield* commit('README.md', 'base\n')
    yield* git(seed, 'checkout', '-q', '-b', 'feature-7')
    const head = yield* commit('feature.txt', 'feature\n')
    yield* push('main:refs/heads/main', 'feature-7:refs/merge-requests/7/head')

    const pulls = new Map<number, MergeRequest>([[7, { sha: head, base }]])
    /** Every request for the repository's files: the Authorization header it carried. */
    const gitRequests: Array<string | undefined> = []
    const apiRequests: Array<string> = []
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    const basic = `Basic ${Buffer.from(`oauth2:${token}`).toString('base64')}`
    const origin = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const url = new URL(request.url, 'http://gitlab')
          const api = /^\/api\/v4\/projects\/([^/]+)\/merge_requests\/(\d+)$/u.exec(url.pathname)
          if (api !== null) {
            apiRequests.push(url.pathname)
            const pull = pulls.get(Number(api[2]))
            if (request.headers['private-token'] !== token || decodeURIComponent(api[1] ?? '') !== project || pull === undefined)
              return yield* HttpServerResponse.json({ message: '404 Not found' }, { status: 404 })
            return yield* HttpServerResponse.json(mergeRequestJson(Number(api[2]), `http://${request.headers['host']}`, pull))
          }
          gitRequests.push(request.headers['authorization'])
          if (request.headers['authorization'] !== basic || options.codeRefused === true)
            return HttpServerResponse.text('HTTP Basic: Access denied', { status: 401, headers: { 'www-authenticate': 'Basic realm="GitLab"' } })
          const file = path.join(served, url.pathname)
          if (!(yield* fs.exists(file))) return HttpServerResponse.text('', { status: 404 })
          const content = yield* fs.readFile(file)

          return HttpServerResponse.uint8Array(content)
        }).pipe(Effect.orDie),
      )
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))

    const checkout = path.join(scratch, 'checkout')
    yield* git(scratch, 'clone', '--quiet', bare, checkout)
    yield* git(checkout, 'remote', 'set-url', 'origin', `${origin}/${project}.git`)
    const home = path.join(scratch, 'home')
    const kernel = yield* makeKernelWithBus([
      definePlugin({ id: 'leftover-seams', version: '1.0.0', operations: [leftoversScan, leftoversReap], setup: Effect.succeed([]) }),
      workspacePlugin({
        command: yield* executable('jj'),
        git: { command, environment },
        environment,
        pullRequests: { gitlab: { apiBase: `${origin}/api/v4`, ...(options.noToken === true ? {} : { secret: 'secret:GITLAB' }) } },
      }),
      toolsCorePlugin(),
    ]).pipe(
      Effect.provide(
        Layer.mergeAll(
          temporaryDatabase('pull-request-fetch.db'),
          Workspace.layer(scratch),
          ShellJobs.layer,
          Layer.succeed(Secrets, secrets),
          ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } })),
        ).pipe(Layer.provideMerge(NodeServices.layer)),
      ),
    )
    /** This machine's git reaches the repository by itself: its own rewrite sends the forge's address to the folder. */
    const machineAccess = git(checkout, 'config', `url.${served}/.insteadOf`, `${origin}/`)
    const read = (number: number) => kernel.invoke(vcsPullRequestRefs, { root: checkout, number })

    return {
      fs,
      path,
      scratch,
      home,
      bare,
      seed,
      checkout,
      origin,
      git,
      commit,
      push,
      base,
      head,
      pulls,
      gitRequests,
      apiRequests,
      basic,
      kernel,
      read,
      machineAccess,
    }
  })

const scenario = <A, E>(
  body: (s: Effect.Success<ReturnType<typeof scene>>) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
  options: Parameters<typeof scene>[0] = {},
) => Effect.flatMap(scene(options), body).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, Layer.succeed(Secrets, secrets))))

describe('a GitLab pull request as a code source', () => {
  it.live('is fetched with the token when this machine has no git access, and the token is written nowhere', () =>
    scenario(s =>
      Effect.gen(function* () {
        const source = yield* s.kernel.invoke(vcsResolveSource, { source: { _tag: 'PullRequest', root: s.checkout, number: 7 } })
        assert.deepStrictEqual(
          source.files.map(file => file.path),
          ['feature.txt'],
        )
        const { pullRequest } = yield* s.read(7)
        assert.deepStrictEqual(
          [pullRequest.headCommitId, pullRequest.mergeBaseCommitId, pullRequest.state, pullRequest.author, pullRequest.crossRepository],
          [s.head, s.base, 'open', 'mona', false],
        )
        assert.strictEqual(yield* s.git(s.checkout, 'rev-parse', 'refs/pr/7/head'), s.head)
        assert.isUndefined(s.gitRequests[0], "this machine's own credentials are tried first")
        assert.include(s.gitRequests, s.basic)

        const config = yield* s.fs.readFileString(s.path.join(s.checkout, '.git', 'config'))
        const ledger = yield* s.fs.readFileString(s.path.join(s.home, 'vcs', 'pull-request-refs.json'))
        for (const secret of [token, s.basic.slice('Basic '.length)]) {
          assert.notInclude(config, secret)
          assert.notInclude(ledger, secret)
        }
      }),
    ),
  )

  it.live("never sends the token where this machine's own git access is enough", () =>
    scenario(s =>
      Effect.gen(function* () {
        yield* s.machineAccess
        assert.strictEqual((yield* s.read(7)).pullRequest.headCommitId, s.head)
        assert.deepStrictEqual(s.gitRequests, [])
      }),
    ),
  )

  it.live("a person's own rewrite of the forge's address does not send the token fetch elsewhere", () =>
    scenario(s =>
      Effect.gen(function* () {
        yield* s.git(s.checkout, 'config', `url.${s.scratch}/nowhere/.insteadOf`, `${s.origin}/`)
        assert.strictEqual((yield* s.read(7)).pullRequest.headCommitId, s.head)
      }),
    ),
  )

  it.live('names the missing scope when the token may list pull requests but not read the code', () =>
    scenario(
      s =>
        Effect.gen(function* () {
          const refused = yield* s.read(7).pipe(Effect.flip)
          assert.strictEqual(refused._tag, 'PullRequestForgeFailed')
          if (refused._tag === 'PullRequestForgeFailed') assert.include(refused.hint, 'read_repository')
          assert.notInclude(JSON.stringify(refused), token)
          assert.notInclude(JSON.stringify(refused), s.basic.slice('Basic '.length))
        }),
      { codeRefused: true },
    ),
  )

  it.live('without a token reference, names the setting and asks the forge nothing', () =>
    scenario(
      s =>
        Effect.gen(function* () {
          const refused = yield* s.read(7).pipe(Effect.flip)
          assert.strictEqual(refused._tag, 'PullRequestProviderMissing')
          if (refused._tag === 'PullRequestProviderMissing') assert.include(refused.hint, 'notre config set workspace.pullRequests.gitlab.secret secret:GITLAB')
          assert.deepStrictEqual([s.apiRequests, s.gitRequests], [[], []])
        }),
      { noToken: true },
    ),
  )

  it.live('says a pull request the forge does not have is not found, and one with no commit has none yet', () =>
    scenario(s =>
      Effect.gen(function* () {
        assert.strictEqual((yield* s.read(9).pipe(Effect.flip))._tag, 'PullRequestNotFound')
        s.pulls.set(8, { sha: null, base: s.base })
        const empty = yield* s.read(8).pipe(Effect.flip)
        assert.strictEqual(empty._tag, 'PullRequestForgeFailed')
        assert.include(JSON.stringify(empty), 'no commit yet')
      }),
    ),
  )

  it.live('a merged pull request still shows its own changes, after the forge dropped its ref', () =>
    scenario(s =>
      Effect.gen(function* () {
        yield* s.machineAccess
        yield* s.git(s.seed, 'checkout', '-q', 'main')
        yield* s.git(s.seed, 'merge', '--quiet', '--ff-only', 'feature-7')
        yield* s.push('main:refs/heads/main', ':refs/merge-requests/7/head')
        s.pulls.set(7, { sha: s.head, base: s.base, state: 'merged' })
        const { pullRequest } = yield* s.read(7)
        assert.deepStrictEqual([pullRequest.state, pullRequest.headCommitId, pullRequest.mergeBaseCommitId], ['merged', s.head, s.base])
      }),
    ),
  )

  it.live('reads a fork as untrusted, and a deleted base branch from the commit the forge recorded', () =>
    scenario(s =>
      Effect.gen(function* () {
        s.pulls.set(7, { sha: s.head, base: s.base, fromFork: true, targetBranch: 'gone' })
        const source = yield* s.kernel.invoke(vcsResolveSource, { source: { _tag: 'PullRequest', root: s.checkout, number: 7 } })
        assert.isFalse(source.trusted)
        const { pullRequest } = yield* s.read(7)
        assert.deepStrictEqual([pullRequest.crossRepository, pullRequest.baseCommitId], [true, s.base])
      }),
    ),
  )

  it.live('refuses a head the remote does not serve yet rather than showing another one', () =>
    scenario(s =>
      Effect.gen(function* () {
        s.pulls.set(7, { sha: 'c'.repeat(40), base: s.base })
        const stale = yield* s.read(7).pipe(Effect.flip)
        assert.strictEqual(stale._tag, 'PullRequestUnfetchable')
        assert.lengthOf(s.apiRequests, 2, 'the forge is asked once more before the refusal')
      }),
    ),
  )

  it.live("lists a closed pull request's refs as a leftover and deletes them on reap", () =>
    scenario(s =>
      Effect.gen(function* () {
        const criteria = { kind: pullRequestRefKind, olderThanDays: 7, project: null }
        yield* s.read(7)
        assert.deepStrictEqual((yield* s.kernel.invoke(leftoversScan, criteria)).items, [], 'an open pull request read today is no leftover')

        s.pulls.set(7, { sha: s.head, base: s.base, state: 'closed' })
        yield* s.read(7)
        const closed = (yield* s.kernel.invoke(leftoversScan, criteria)).items
        assert.deepStrictEqual(
          closed.map(row => [row.kind, row.removable, row.detail.startsWith('closed on GitLab')]),
          [[pullRequestRefKind, true, true]],
        )
        const outcomes = yield* s.kernel.invoke(leftoversReap, { ...criteria, ids: closed.map(row => row.id) })
        assert.deepStrictEqual(
          outcomes.map(outcome => outcome.removed),
          [true],
        )
        assert.strictEqual(yield* s.git(s.checkout, 'for-each-ref', 'refs/pr'), '')
        assert.deepStrictEqual((yield* s.kernel.invoke(leftoversScan, criteria)).items, [], 'the ledger forgot it')
      }),
    ),
  )
})
