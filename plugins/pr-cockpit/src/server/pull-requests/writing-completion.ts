import { Effect, Option } from 'effect'
import type { WritingCompletionInput, WritingCompletionOutput } from '../../contracts/writing-completion-contract.ts'
import { ForgeStrategies, type ForgeRegistryShape } from '../forge/forge-registry.ts'
import { pullRequestReadFailureOf, unsupportedHost } from './pull-request-details.ts'

export const readWritingCompletion = Effect.fn('writing completion read')(function* (registry: ForgeRegistryShape, input: WritingCompletionInput) {
  const { pullRequest, kind, search } = input
  const strategies = yield* registry.strategies
  const strategy = ForgeStrategies.forHost(strategies, pullRequest.host)
  if (Option.isNone(strategy)) {
    return yield* unsupportedHost(registry, pullRequest.host, strategies)
  }
  const read = yield* Effect.result(strategy.value.writingCompletion(pullRequest, { kind, search }))

  const output: WritingCompletionOutput =
    read._tag === 'Failure' ? pullRequestReadFailureOf(strategy.value, read.failure) : { _tag: 'Found', completion: read.success }
  return output
})
