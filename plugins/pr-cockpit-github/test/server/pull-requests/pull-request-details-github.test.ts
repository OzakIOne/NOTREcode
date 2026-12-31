import '@notrecode/pr-cockpit/testing/no-network'
import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { makePullRequestTarget } from '@notrecode/pr-cockpit/testing/pull-request-fixtures'
import { GitHubRequestFailed } from '../../../src/github-port.ts'
import { makeGitHubStrategy } from '../../../src/github-strategy.ts'
import { makeReplayingGitHubPort } from '../../support/replaying-github-port.ts'

const target = makePullRequestTarget(7)

describe('GitHub pull request details outcomes', () => {
  it.effect('answers a missing commit, an unreachable pull request and a too-large diff from GitHub as their own outcomes', () =>
    Effect.gen(function* () {
      const noCommitSha = '1111111111111111111111111111111111111111'
      const goneSha = '2222222222222222222222222222222222222222'
      const tooLargeSha = '3333333333333333333333333333333333333333'
      const restFailure = (status: number, refusal?: string) => ({
        _tag: 'Failure' as const,
        error: new GitHubRequestFailed({ host: target.host, status, message: `answered ${status}`, ...(refusal === undefined ? null : { refusal }) }),
      })
      const replaying = makeReplayingGitHubPort({
        viewer: 'ada',
        answer: () => ({ _tag: 'Failure', error: new GitHubRequestFailed({ host: target.host, status: null, message: 'unexpected query' }) }),
        answerRest: request => {
          if (request.path.includes(goneSha) || request.path.includes('/pulls/7/files')) {
            return restFailure(404)
          }
          if (request.path.includes(noCommitSha)) {
            return restFailure(422, `No commit found for SHA: ${noCommitSha}`)
          }
          if (request.path.includes(tooLargeSha)) {
            return restFailure(422, 'The diff is too large')
          }
          return restFailure(500)
        },
      })
      const strategy = yield* makeGitHubStrategy(replaying.port)

      const noCommit = yield* Effect.flip(strategy.pullRequestCommitFiles(target, noCommitSha))
      expect(noCommit).toMatchObject({ _tag: 'ForgeCommitNotFound', message: expect.stringContaining('no longer shows') })
      const tooLarge = yield* Effect.flip(strategy.pullRequestCommitFiles(target, tooLargeSha))
      expect(tooLarge).toMatchObject({
        _tag: 'ForgeRequestFailed',
        host: 'github.com',
        message: expect.stringContaining('answered 422'),
      })
      const goneCommit = yield* Effect.flip(strategy.pullRequestCommitFiles(target, goneSha))
      const goneFiles = yield* Effect.flip(strategy.pullRequestFiles(target))
      expect(goneCommit).toMatchObject({ _tag: 'ForgePullRequestNotFound', message: 'GitHub shows no pull request github.com/octo-org/octo-repo#7' })
      expect(goneFiles).toEqual(goneCommit)
    }),
  )
})
