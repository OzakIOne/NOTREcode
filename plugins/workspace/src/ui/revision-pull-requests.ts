import type { PullRequestRow } from '../repository-pull-request-contracts.ts'
import type { VcsRevision } from '../vcs-contracts.ts'

/**
 * The pull request a revision row belongs to: the row whose head or merge commit is the revision, else the open pull
 * request whose head branch is one of the revision's bookmarks. No match says none.
 */
export const pullRequestNumberOf = (revision: Pick<VcsRevision, 'commitId' | 'bookmarks'>, rows: ReadonlyArray<PullRequestRow>): number | undefined => {
  const byCommit = rows.find(row => row.headCommit === revision.commitId || row.mergeCommit === revision.commitId)
  if (byCommit !== undefined) return byCommit.number
  const branches = new Set(revision.bookmarks.map(bookmark => bookmark.name))
  const byBranch = rows.find(row => row.state === 'open' && branches.has(row.head))
  return byBranch?.number
}
