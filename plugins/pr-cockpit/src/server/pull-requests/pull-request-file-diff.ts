import { Effect, Option } from 'effect'
import type { PullRequestFileDiffInput, PullRequestFileDiffOutput } from '../../contracts/pull-request-file-diff-contract.ts'
import { ForgeStrategies, type ForgeRegistryShape } from '../forge/forge-registry.ts'
import { pullRequestReadFailureOf, unsupportedHost } from './pull-request-details.ts'

export const readPullRequestFileDiff = Effect.fn('pull request file diff read')(function* (registry: ForgeRegistryShape, input: PullRequestFileDiffInput) {
  const { pullRequest, shownDiff, path, previousPath, status, additions, deletions } = input
  const strategies = yield* registry.strategies
  const strategy = ForgeStrategies.forHost(strategies, pullRequest.host)
  if (Option.isNone(strategy)) {
    return yield* unsupportedHost(registry, pullRequest.host, strategies)
  }
  const read = yield* Effect.result(strategy.value.pullRequestFileDiff(pullRequest, { shownDiff, path, previousPath, status, additions, deletions }))

  const output: PullRequestFileDiffOutput =
    read._tag === 'Failure'
      ? pullRequestReadFailureOf(strategy.value, read.failure)
      : read.success._tag === 'Found'
        ? { _tag: 'Found', patch: read.success.patch }
        : { _tag: 'Unavailable', reason: read.success.reason }
  return output
})
