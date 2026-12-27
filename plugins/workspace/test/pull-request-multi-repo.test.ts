import { assert, describe, it } from '@effect/vitest'
import { Secrets, type SecretsShape } from '@notrecode/runtime-contracts/secrets'
import { Effect, FileSystem, Layer, Path, Redacted } from 'effect'
import { workspacesCreate } from '../src/contracts.ts'
import { threadPullRequestOpen } from '../src/pull-request-contracts.ts'
import { decodeGitHubPulls, replayGitHub } from './github-replay.ts'
import { initRepoAt, services, workspaceKernel } from './harness.ts'

const token: SecretsShape = { resolve: () => Effect.succeed(Redacted.make('fixture-token-never-printed')) }

describe('multi-repository pull requests', () => {
  it.live(
    'opens on the selected member repository',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-pr-multi-' })
        const project = path.join(root, 'project')
        yield* fs.makeDirectory(project, { recursive: true })
        const a = yield* initRepoAt(path.join(project, 'repo-a'))
        const b = yield* initRepoAt(path.join(project, 'repo-b'))
        yield* a.jj.text(['git', 'remote', 'add', 'origin', 'git@github.com:owner-a/repo-a.git'], { cwd: path.join(project, 'repo-a') })
        yield* b.jj.text(['git', 'remote', 'add', 'origin', 'git@github.com:owner-b/repo-b.git'], { cwd: path.join(project, 'repo-b') })
        const fixture = decodeGitHubPulls(yield* fs.readFileString(path.join(import.meta.dirname, 'fixtures', 'github-pulls.json')))
        const recording = replayGitHub(fixture)
        const kernel = yield* workspaceKernel({
          pullRequests: { github: { secret: 'secret:GITHUB', apiBase: 'https://api.github.com' }, http: recording.client },
        })
        const workspace = yield* kernel.invoke(workspacesCreate, { thread: 'pr', project })
        for (const repo of workspace.repos) {
          yield* fs.writeFileString(path.join(repo.path, 'work.txt'), 'work\n')
          yield* a.jj.text(['describe', '-m', 'Work'], { cwd: repo.path })
          yield* a.jj.text(['new'], { cwd: repo.path })
          yield* a.jj.text(['bookmark', 'create', 'topic', '-r', '@-'], { cwd: repo.path })
        }
        const refusal = yield* Effect.result(kernel.invoke(threadPullRequestOpen, { thread: 'pr', title: 'Work', confirm: true }))
        if (refusal._tag !== 'Failure') assert.fail('missing repository must refuse')
        assert.include(refusal.failure.message, 'repo-a, repo-b')
        assert.include(refusal.failure.hint, "notre workspaces pr open 'pr' --repository 'repo-a' --title 'Work' --confirm")
        const input = { thread: 'pr', repository: 'repo-b', title: 'Work', confirm: true as const }
        const result = yield* Effect.result(kernel.invoke(threadPullRequestOpen, input))
        assert.strictEqual(result._tag, 'Success')
        assert.deepStrictEqual(recording.requests, [
          'GET https://api.github.com/repos/owner-b/repo-b/pulls?state=open&per_page=50&head=owner-b%3Atopic',
          'POST https://api.github.com/repos/owner-b/repo-b/pulls',
        ])
      }).pipe(Effect.provide(Layer.merge(services, Layer.succeed(Secrets, token)))),
    30_000,
  )
})
