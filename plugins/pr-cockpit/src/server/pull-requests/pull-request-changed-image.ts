import { Effect, Option } from 'effect'
import type { PullRequestChangedImageInput, PullRequestChangedImageOutput } from '../../contracts/pull-request-image-contract.ts'
import { ForgeStrategies, type ForgeRegistryShape } from '../forge/forge-registry.ts'
import { pullRequestReadFailureOf, unsupportedHost } from './pull-request-details.ts'

export const readPullRequestChangedImage = Effect.fn('pull request changed image read')(function* (
  registry: ForgeRegistryShape,
  input: PullRequestChangedImageInput,
) {
  const { pullRequest, shownDiff, path, previousPath, status } = input
  const strategies = yield* registry.strategies
  const strategy = ForgeStrategies.forHost(strategies, pullRequest.host)
  if (Option.isNone(strategy)) {
    return yield* unsupportedHost(registry, pullRequest.host, strategies)
  }
  const read = yield* Effect.result(strategy.value.pullRequestChangedImage(pullRequest, { shownDiff, path, previousPath, status }))

  const output: PullRequestChangedImageOutput =
    read._tag === 'Failure' ? pullRequestReadFailureOf(strategy.value, read.failure) : { _tag: 'Found', before: read.success.before, after: read.success.after }
  return output
})
