import '@notrecode/pr-cockpit/testing/no-network'
import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { makePullRequestTarget } from '@notrecode/pr-cockpit/testing/pull-request-fixtures'
import { makeReplayingGitHubPort } from '../../support/replaying-github-port.ts'
import type { GraphqlReplay } from '../../support/replaying-github-port.ts'
import { gitHubReferenceSearchQuery, withoutGitHubSearchSyntax } from '../../../src/github-writing-completion.ts'
import { makeGitHubStrategy } from '../../../src/github-strategy.ts'

const target = makePullRequestTarget(7)
const pullRequest = { id: 'PR_7' }

const replaying = (answer: GraphqlReplay) => {
  const port = makeReplayingGitHubPort({ viewer: 'ada', answer: () => answer })
  return Effect.map(makeGitHubStrategy(port.port), strategy => ({ strategy, port }))
}

describe('GitHubStrategy.writingCompletion', () => {
  it.effect('searches mentionable users with the safe mention text and keeps names and truncation', () =>
    Effect.gen(function* () {
      const { strategy, port } = yield* replaying({
        _tag: 'Answer',
        data: {
          repository: {
            pullRequest,
            mentionableUsers: {
              pageInfo: { hasNextPage: true },
              nodes: [{ login: 'grace', name: 'Grace Hopper' }, null, { login: 'linus', name: null }],
            },
          },
        },
      })
      const found = yield* strategy.writingCompletion(target, { kind: 'mention', search: ' "grace" is:pr\\' })
      expect(found).toEqual({
        _tag: 'Mention',
        candidates: [
          { login: 'grace', name: 'Grace Hopper' },
          { login: 'linus', name: null },
        ],
        truncated: true,
      })
      expect(port.graphqlCalls().map(({ operationName, variables }) => ({ operationName, variables }))).toEqual([
        {
          operationName: 'PrCockpitWritingMentions',
          variables: { owner: 'octo-org', name: 'octo-repo', number: 7, search: 'grace is pr' },
        },
      ])
    }),
  )

  it.effect('searches issues and pull requests by safe title words and maps their states', () =>
    Effect.gen(function* () {
      const { strategy, port } = yield* replaying({
        _tag: 'Answer',
        data: {
          repository: { pullRequest },
          search: {
            pageInfo: { hasNextPage: false },
            nodes: [
              { number: 21, title: 'Retry storm', state: 'OPEN' },
              null,
              { number: 22, title: 'Retry cap', state: 'CLOSED' },
              { number: 23, title: 'Merged cleanup', state: 'MERGED' },
            ],
          },
        },
      })
      const found = yield* strategy.writingCompletion(target, { kind: 'reference', search: 'retry "cap" is:pr' })
      expect(found).toEqual({
        _tag: 'Reference',
        candidates: [
          { number: 21, title: 'Retry storm', state: 'open' },
          { number: 22, title: 'Retry cap', state: 'closed' },
          { number: 23, title: 'Merged cleanup', state: 'merged' },
        ],
        truncated: false,
      })
      expect(port.graphqlCalls().map(({ operationName, variables }) => ({ operationName, variables }))).toEqual([
        {
          operationName: 'PrCockpitWritingReferences',
          variables: {
            owner: 'octo-org',
            name: 'octo-repo',
            number: 7,
            query: 'repo:octo-org/octo-repo in:title "retry cap is pr"',
          },
        },
      ])
    }),
  )

  it.effect('asks for the recently updated issues and pull requests when the search is empty', () =>
    Effect.gen(function* () {
      const { strategy, port } = yield* replaying({
        _tag: 'Answer',
        data: {
          repository: { pullRequest },
          search: { pageInfo: { hasNextPage: false }, nodes: [{ number: 1, title: 'Recent', state: 'OPEN' }] },
        },
      })
      expect(yield* strategy.writingCompletion(target, { kind: 'reference', search: '   ' })).toEqual({
        _tag: 'Reference',
        candidates: [{ number: 1, title: 'Recent', state: 'open' }],
        truncated: false,
      })
      expect(port.graphqlCalls()[0]?.variables).toMatchObject({ query: 'repo:octo-org/octo-repo sort:updated-desc' })
    }),
  )

  it.effect('puts the exact issue or pull request number first, without repeating it from the search', () =>
    Effect.gen(function* () {
      const { strategy, port } = yield* replaying({
        _tag: 'Answer',
        data: {
          repository: {
            pullRequest,
            issueOrPullRequest: { number: 21, title: 'Retry storm', state: 'OPEN' },
          },
          search: {
            pageInfo: { hasNextPage: false },
            nodes: [
              { number: 21, title: 'Retry storm', state: 'OPEN' },
              { number: 22, title: 'Retry 21 notes', state: 'CLOSED' },
            ],
          },
        },
      })
      const found = yield* strategy.writingCompletion(target, { kind: 'reference', search: '21' })
      expect(found).toEqual({
        _tag: 'Reference',
        candidates: [
          { number: 21, title: 'Retry storm', state: 'open' },
          { number: 22, title: 'Retry 21 notes', state: 'closed' },
        ],
        truncated: false,
      })
      expect(port.graphqlCalls().map(({ operationName, variables }) => ({ operationName, variables }))).toEqual([
        {
          operationName: 'PrCockpitWritingReferenceNumber',
          variables: {
            owner: 'octo-org',
            name: 'octo-repo',
            number: 7,
            exact: 21,
            query: 'repo:octo-org/octo-repo in:title "21"',
          },
        },
      ])
    }),
  )

  it.effect('reports a missing pull request and an unreadable answer as forge errors', () =>
    Effect.gen(function* () {
      const missing = yield* replaying({
        _tag: 'Answer',
        data: { repository: null },
        errors: [{ type: 'NOT_FOUND', message: 'Could not resolve to a PullRequest' }],
      })
      expect((yield* Effect.flip(missing.strategy.writingCompletion(target, { kind: 'mention', search: '' })))._tag).toBe('ForgePullRequestNotFound')

      const malformed = yield* replaying({ _tag: 'Answer', data: { repository: { pullRequest, mentionableUsers: { pageInfo: {}, nodes: [] } } } })
      expect((yield* Effect.flip(malformed.strategy.writingCompletion(target, { kind: 'mention', search: '' })))._tag).toBe('ForgeRequestFailed')
    }),
  )
})

describe('withoutGitHubSearchSyntax and reference search queries', () => {
  it('removes quotes, backslashes, colons and control characters and collapses spaces', () => {
    expect(withoutGitHubSearchSyntax('  fix "retry" is:pr\\draft\nnow  ')).toBe('fix retry is pr draft now')
    expect(withoutGitHubSearchSyntax('"unclosed OR repo:evil/x')).toBe('unclosed OR repo evil/x')
    expect(withoutGitHubSearchSyntax('  \n\t ')).toBe('')
  })

  it('quotes a title search and never lets it add qualifiers', () => {
    expect(gitHubReferenceSearchQuery('acme/demo', '')).toBe('repo:acme/demo sort:updated-desc')
    expect(gitHubReferenceSearchQuery('acme/demo', '   ')).toBe('repo:acme/demo sort:updated-desc')
    expect(gitHubReferenceSearchQuery('acme/demo', 'retry cap')).toBe('repo:acme/demo in:title "retry cap"')
    expect(gitHubReferenceSearchQuery('acme/demo', 'Retry "cap": draft\\')).toBe('repo:acme/demo in:title "Retry cap draft"')
    expect(gitHubReferenceSearchQuery('acme/demo', '123')).toBe('repo:acme/demo in:title "123"')
  })
})
