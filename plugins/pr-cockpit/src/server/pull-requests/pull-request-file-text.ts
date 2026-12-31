import { Effect, Option } from 'effect'
import type { PullRequestFileTextInput, PullRequestFileTextOutput } from '../../contracts/pull-request-file-text-contract.ts'
import { ForgeStrategies, type ForgeRegistryShape } from '../forge/forge-registry.ts'
import { pullRequestReadFailureOf, unsupportedHost } from './pull-request-details.ts'

export const readPullRequestFileText = Effect.fn('pull request file text read')(function* (registry: ForgeRegistryShape, input: PullRequestFileTextInput) {
  const { pullRequest, shownDiff, path } = input
  const strategies = yield* registry.strategies
  const strategy = ForgeStrategies.forHost(strategies, pullRequest.host)
  if (Option.isNone(strategy)) {
    return yield* unsupportedHost(registry, pullRequest.host, strategies)
  }
  const read = yield* Effect.result(strategy.value.pullRequestFileText(pullRequest, { shownDiff, path }))

  const output: PullRequestFileTextOutput =
    read._tag === 'Failure'
      ? pullRequestReadFailureOf(strategy.value, read.failure)
      : read.success._tag === 'Found'
        ? { _tag: 'Found', text: read.success.text }
        : { _tag: 'Unavailable', reason: read.success.reason }
  return output
})
