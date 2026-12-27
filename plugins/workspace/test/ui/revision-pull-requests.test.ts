import { assert, describe, it } from '@effect/vitest'
import type { PullRequestRow } from '../../src/repository-pull-request-contracts.ts'
import { pullRequestNumberOf } from '../../src/ui/revision-pull-requests.ts'

/**
 * The pull request number of a revision row, from the repository's pull requests: the row whose head or merge commit is
 * the revision, else the open pull request whose head branch is the revision's bookmark. No match says none.
 */

const row = (fields: Partial<PullRequestRow> & Pick<PullRequestRow, 'number' | 'state'>): PullRequestRow => ({
  title: `Pull request ${fields.number}`,
  url: `https://github.com/example/app/pull/${fields.number}`,
  draft: false,
  author: 'Ada',
  head: 'topic',
  base: 'main',
  headCommit: 'head-commit',
  mergeCommit: null,
  additions: 1,
  deletions: 1,
  checks: 'passing',
  failingChecks: [],
  reviewDecision: null,
  updatedAt: 1_800_000_000_000,
  mergedAt: null,
  ...fields,
})

const revision = (commitId: string, bookmarks: ReadonlyArray<string> = []) => ({
  commitId,
  bookmarks: bookmarks.map(name => ({ name, remote: name === 'main' ? 'origin' : null })),
})

describe('pullRequestNumberOf', () => {
  it('names the pull request whose head commit is the revision', () => {
    const rows = [row({ number: 42, state: 'open', headCommit: 'c-head' })]
    assert.strictEqual(pullRequestNumberOf(revision('c-head'), rows), 42)
  })

  it('names the merged pull request whose merge commit is the revision', () => {
    const rows = [row({ number: 38, state: 'merged', headCommit: 'c-head', mergeCommit: 'c-merge' })]
    assert.strictEqual(pullRequestNumberOf(revision('c-merge'), rows), 38)
  })

  it('names the open pull request whose head branch is the revision bookmark', () => {
    const rows = [row({ number: 41, state: 'open', head: 'calendar-fr', headCommit: 'other' })]
    assert.strictEqual(pullRequestNumberOf(revision('c-bookmark', ['calendar-fr']), rows), 41)
  })

  it('leaves a closed branch bookmark without a number, since only an open pull request names it', () => {
    const rows = [row({ number: 41, state: 'closed', head: 'calendar-fr', headCommit: 'other' })]
    assert.strictEqual(pullRequestNumberOf(revision('c-bookmark', ['calendar-fr']), rows), undefined)
  })

  it('says none when no commit or branch names one', () => {
    const rows = [row({ number: 42, state: 'open', head: 'cart-tax', headCommit: 'c-head' })]
    assert.strictEqual(pullRequestNumberOf(revision('c-other', ['main']), rows), undefined)
    assert.strictEqual(pullRequestNumberOf(revision('c-other', ['main']), []), undefined)
  })
})
