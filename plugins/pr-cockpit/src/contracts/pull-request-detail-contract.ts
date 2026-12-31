import { defineOperation } from '@notrecode/kernel/operation'
import { Schema } from 'effect'
import { ForgeCapabilities } from '../domain/forge-capabilities.ts'
import { ForgeLinks } from '../domain/forge-links.ts'
import { PullRequestDetail } from '../domain/pull-request-detail.ts'
import { PullRequestTarget } from '../domain/pull-request-target.ts'
import { pullRequestReadFailures } from './pull-request-read-outcomes.ts'

export const PullRequestDetailOutput = Schema.TaggedUnion({
  Found: {
    detail: PullRequestDetail,
    forgeName: Schema.String,
    capabilities: ForgeCapabilities,
    fileListLimit: Schema.Int,
    links: ForgeLinks,
    fetchedAt: Schema.DateTimeUtcFromString,
  },
  ...pullRequestReadFailures,
})
export type PullRequestDetailOutput = typeof PullRequestDetailOutput.Type

export const prCockpitPullRequestsDetail = defineOperation({
  id: 'prCockpit.pullRequests.detail',
  kind: 'query',
  exposure: ['ui'],
  description:
    'One pull request in full for the PR Cockpit Pull request panel: its state, description, reviewers, labels, counts, branches, head commit and merge facts, with the forge’s capabilities; or a sign-in, not-found or forge failure outcome. Answers are shared for 60 seconds (10 minutes once merged). Read-only.',
  input: PullRequestTarget,
  output: PullRequestDetailOutput,
})
