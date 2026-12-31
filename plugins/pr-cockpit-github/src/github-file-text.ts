import { Effect } from 'effect'
import { decodeFileText, FILE_TEXT_BYTE_LIMIT, fileTextRevisionOf } from '@notrecode/pr-cockpit/domain/pull-request-file-text'
import type { FileTextUnavailableReason, PullRequestFileText, PullRequestFileTextRequest } from '@notrecode/pr-cockpit/domain/pull-request-file-text'
import { isRepositoryFilePath } from '@notrecode/pr-cockpit/domain/pull-request-files'
import type { PullRequestTarget } from '@notrecode/pr-cockpit/domain/pull-request-target'
import { gitHubRequestFailed } from './github-forge-error.ts'
import type { ForgeError } from '@notrecode/pr-cockpit/forge'
import type { CommitContentRead, GitHubCommitContentRequest } from './github-commit-content.ts'

export interface GitHubFileTextDependencies {
  readonly readBytes: (pullRequest: PullRequestTarget, request: GitHubCommitContentRequest) => Effect.Effect<CommitContentRead, ForgeError>
}

const fileTextReasonOf = (reason: Extract<CommitContentRead, { readonly _tag: 'Unavailable' }>['reason']): FileTextUnavailableReason => {
  switch (reason) {
    case 'size':
      return 'too-large'
    case 'missing':
      return 'missing'
    case 'time':
      return 'time'
    default:
      return 'failed'
  }
}

export const makeGitHubFileTextReader = (dependencies: GitHubFileTextDependencies) => {
  return (pullRequest: PullRequestTarget, request: PullRequestFileTextRequest): Effect.Effect<PullRequestFileText, ForgeError> =>
    Effect.gen(function* () {
      const revision = fileTextRevisionOf(request.shownDiff)
      if (revision === null || !isRepositoryFilePath(request.path)) {
        return yield* gitHubRequestFailed({
          host: pullRequest.host,
          message: 'GitHub file text request refused: the path or revision is not valid',
        })
      }
      const read = yield* dependencies.readBytes(pullRequest, {
        revision,
        path: request.path,
        maxBytes: FILE_TEXT_BYTE_LIMIT,
      })

      if (read._tag === 'Unavailable') {
        return { _tag: 'Unavailable', reason: fileTextReasonOf(read.reason) } as const
      }
      return decodeFileText(read.bytes)
    })
}
