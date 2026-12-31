import type { PullRequestTextEdit } from '@notrecode/pr-cockpit/domain/pull-request-text-edit'
import type { PullRequestTarget } from '@notrecode/pr-cockpit/domain/pull-request-target'
import type { GitHubRestRequest } from './github-port.ts'

export const gitHubPullRequestTextEditRequest = (pullRequest: PullRequestTarget, edit: PullRequestTextEdit): GitHubRestRequest => ({
  method: 'PATCH',
  path: `/repos/${pullRequest.repository}/pulls/${pullRequest.number}`,
  body: edit._tag === 'Title' ? { title: edit.title } : { body: edit.body },
})
