import '@notrecode/pr-cockpit/testing/no-network'
import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { ForgeHost } from '@notrecode/pr-cockpit/domain/forge-repository'
import { ForgeRequestFailed } from '@notrecode/pr-cockpit/forge'
import { githubForgeLinks } from '@notrecode/pr-cockpit/testing/forge-links-fixtures'
import { GitHubRequestFailed } from '../../../src/github-port.ts'
import { makeGitHubStrategy } from '../../../src/github-strategy.ts'
import { makeReplayingGitHubPort } from '../../support/replaying-github-port.ts'

describe('the GitHub forge strategy', () => {
  it.effect('gives GitHub its file list limit, link patterns and request-failure hint', () =>
    Effect.gen(function* () {
      const host = ForgeHost.make('github.com')
      const oldHint = 'Check that the forge is reachable and your sign-in is still valid (run `gh auth status`), then refresh.'
      expect(new ForgeRequestFailed({ host, message: 'x' }).hint).toBe('Check that the forge is reachable and your sign-in is still valid, then refresh.')

      const port = makeReplayingGitHubPort({
        viewer: new GitHubRequestFailed({ host, status: null, message: 'GitHub is down' }),
      }).port
      const github = yield* makeGitHubStrategy(port)
      expect(github.fileListLimit).toBe(3000)
      expect(github.links).toEqual(githubForgeLinks)
      expect(github.links.pullRequestAddress).toEqual({
        pattern: '^\\/([^/\\s]+)\\/([^/\\s]+)\\/pull\\/([1-9]\\d*)\\/?$',
        flags: 'u',
      })
      expect(github.links.pullRequestFilesAddress).toEqual({
        pattern: '^\\/([^/\\s]+)\\/([^/\\s]+)\\/pull\\/([1-9]\\d*)\\/(files|changes)\\/?$',
        flags: 'u',
      })
      expect(github.links.remarkAnchors).toEqual([
        { pattern: '^issuecomment-([1-9]\\d*)$', flags: 'iu', prefix: 'issuecomment-', use: 'anchor', remark: 'comment' },
        { pattern: '^pullrequestreview-([1-9]\\d*)$', flags: 'iu', prefix: 'pullrequestreview-', use: 'anchor', remark: 'review' },
        { pattern: '^discussion_r([1-9]\\d*)$', flags: 'iu', prefix: 'discussion_r', use: 'anchor', remark: 'line' },
        { pattern: '^r([1-9]\\d*)$', flags: 'iu', prefix: 'discussion_r', use: 'line', remark: 'line' },
      ])
      const refusal = yield* Effect.flip(github.viewer)
      expect(refusal).toMatchObject({ _tag: 'ForgeRequestFailed', host, hint: oldHint })
    }),
  )
})
