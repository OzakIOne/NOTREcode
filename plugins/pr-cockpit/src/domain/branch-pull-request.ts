import { Schema } from 'effect'
import { PullRequestListEntry } from './pull-request.ts'

export const BranchPullRequest = Schema.Struct({
  entry: PullRequestListEntry,
  closedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
})
export type BranchPullRequest = typeof BranchPullRequest.Type

const newestFirst = (left: BranchPullRequest, right: BranchPullRequest) => right.entry.createdAt.epochMilliseconds - left.entry.createdAt.epochMilliseconds

export const preferredBranchPullRequest = (candidates: ReadonlyArray<BranchPullRequest>): BranchPullRequest | null => {
  const [newestOpen] = candidates.filter(candidate => candidate.entry.state === 'open').toSorted(newestFirst)
  return newestOpen ?? candidates.toSorted(newestFirst)[0] ?? null
}

export const closedBeforeThreadStarted = (candidate: BranchPullRequest, threadCreatedAtMillis: number): boolean =>
  candidate.entry.state !== 'open' && candidate.closedAt !== null && candidate.closedAt.epochMilliseconds < threadCreatedAtMillis
