import { Effect, Option } from 'effect'
import type { PullRequestImageInput, PullRequestImageOutput } from '../../contracts/pull-request-image-contract.ts'
import { ForgeStrategies, type ForgeRegistryShape } from '../forge/forge-registry.ts'
import { pullRequestReadFailureOf, unsupportedHost } from './pull-request-details.ts'

export const readPullRequestImage = Effect.fn('pull request image read')(function* (registry: ForgeRegistryShape, input: PullRequestImageInput) {
  const { pullRequest, text, address } = input
  const strategies = yield* registry.strategies
  const strategy = ForgeStrategies.forHost(strategies, pullRequest.host)
  if (Option.isNone(strategy)) {
    return yield* unsupportedHost(registry, pullRequest.host, strategies)
  }
  const read = yield* Effect.result(strategy.value.pullRequestImage(pullRequest, { text, address }))

  const output: PullRequestImageOutput =
    read._tag === 'Failure'
      ? pullRequestReadFailureOf(strategy.value, read.failure)
      : read.success._tag === 'Found'
        ? { _tag: 'Found', ...read.success.image }
        : { _tag: 'Unavailable', reason: read.success.reason }
  return output
})
