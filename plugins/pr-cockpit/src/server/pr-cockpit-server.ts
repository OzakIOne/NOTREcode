import { Layer } from 'effect'
import { layerForgeRateLimits } from './forge/forge-rate-limits.ts'
import { layerPullRequestActions } from './pull-requests/pull-request-actions.ts'
import { layerPullRequestDetails } from './pull-requests/pull-request-details.ts'
import { layerPullRequestFilterChoices } from './pull-requests/pull-request-filter-choices.ts'
import { layerPullRequestLabels } from './pull-requests/pull-request-labels.ts'
import { layerPullRequestList } from './pull-requests/pull-request-list.ts'
import { layerPullRequestReviews } from './pull-requests/pull-request-reviews.ts'
import { layerPullRequestTextEdits } from './pull-requests/pull-request-text-edits.ts'
import { layerPullRequestThreadStart } from './pull-requests/pull-request-thread-start.ts'
import { layerPullRequestViewedFiles } from './pull-requests/pull-request-viewed-files.ts'
import { layerRefetchSignals } from './pull-requests/refetch-signals.ts'
import { layerGitRepositories } from './repositories/repositories.ts'
import { layerThreadLinkSweep } from './thread-links/thread-link-sweep.ts'
import { layerThreadPullRequestBadges } from './thread-links/thread-pull-request-badges.ts'
import { layerSqlThreadPullRequestLinkStore } from './thread-links/thread-pull-request-link-store.ts'
import { layerThreadPullRequests } from './thread-links/thread-pull-requests.ts'

export const layerThreadLinks = Layer.mergeAll(layerThreadPullRequests, layerThreadLinkSweep).pipe(
  Layer.provideMerge(layerThreadPullRequestBadges),
  Layer.provideMerge(layerSqlThreadPullRequestLinkStore),
)

export const layerPrCockpitServer = Layer.mergeAll(
  layerPullRequestActions,
  layerPullRequestFilterChoices,
  layerPullRequestLabels,
  layerPullRequestReviews,
  layerPullRequestTextEdits,
  layerPullRequestThreadStart,
  layerPullRequestViewedFiles,
).pipe(
  Layer.provideMerge(layerThreadLinks),
  Layer.provideMerge(layerPullRequestDetails),
  Layer.provideMerge(layerPullRequestList),
  Layer.provideMerge(layerGitRepositories),
  Layer.provideMerge(Layer.mergeAll(layerRefetchSignals, layerForgeRateLimits)),
)
