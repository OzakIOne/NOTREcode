import { Effect } from 'effect'
import type { ForgeSummary, ForgeViewerStatus } from '../../contracts/forges-list-contract.ts'
import type { ForgeRegistryShape } from './forge-registry.ts'
import type { ForgeStrategy } from '../../forge/forge.ts'

const viewerStatusOf = (strategy: ForgeStrategy): Effect.Effect<ForgeViewerStatus> =>
  strategy.viewer.pipe(
    Effect.map((viewer): ForgeViewerStatus => ({ _tag: 'SignedIn', login: viewer.login })),
    Effect.catchTags({
      ForgeSignInRequired: (error): Effect.Effect<ForgeViewerStatus> =>
        Effect.succeed({ _tag: 'SignInRequired', reason: error.reason, message: error.message, hint: error.hint }),
      ForgeRequestFailed: (error): Effect.Effect<ForgeViewerStatus> => Effect.succeed({ _tag: 'Unavailable', message: error.message }),
    }),
  )

export const listForgeSummaries = (registry: ForgeRegistryShape): Effect.Effect<{ readonly forges: ReadonlyArray<ForgeSummary> }> =>
  Effect.gen(function* () {
    const strategies = yield* registry.strategies
    const forges = yield* Effect.forEach(
      strategies,
      strategy =>
        Effect.map(viewerStatusOf(strategy), (viewer): ForgeSummary => ({
          host: strategy.host,
          forgeName: strategy.forgeName,
          capabilities: strategy.capabilities,
          viewer,
        })),
      { concurrency: 'unbounded' },
    )

    return { forges }
  }).pipe(Effect.withSpan('forge summaries list'))
