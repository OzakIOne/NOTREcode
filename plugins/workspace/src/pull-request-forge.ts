import { Effect } from 'effect'
import type { HttpClient } from 'effect/http'
import { makeGitHubForge } from './github-forge.ts'
import { makeGitLabForge } from './gitlab-forge.ts'
import type { PullRequestRefused } from './pull-request-contracts.ts'
import type { PullRequestForge } from './pull-request-fetch.ts'
import { ForgeSelection, type ForgeSettings } from './pull-requests.ts'
import { PullRequestForgeFailed, PullRequestNotFound, PullRequestProviderMissing } from './vcs-source-contracts.ts'

/** The forges an installation reads pull requests from: a token reference per forge, and the transport. */
export interface ForgeReads {
  readonly forges: ForgeSettings
  readonly http: HttpClient.HttpClient
}

const failed = (error: PullRequestRefused) => new PullRequestForgeFailed({ message: error.message, hint: error.hint })

/** The forge a remote names, read with the installation's token for it. */
export const tokenForge = Effect.fn('pull-request forge')(function* (remote: string, reads: ForgeReads | undefined) {
  const target = yield* ForgeSelection.of({ remote, settings: reads?.forges ?? {} }).pipe(Effect.mapError(failed))
  const secret = reads?.forges[target.forge]?.secret
  if (reads === undefined || secret === undefined || secret.length === 0) {
    const off = ForgeSelection.off(target.forge)
    // A GitHub remote also has the other way in: the GitHub pull requests plugin reads it through `gh`, with no token here.
    const hint = target.forge === 'github' ? `${off.hint} Or enable the GitHub pull requests plugin: \`notre plugins enable pull-requests-github\`.` : off.hint
    return yield* new PullRequestProviderMissing({
      message: `This installation configures no ${off.name} token reference, so the pull request cannot be read.`,
      hint,
    })
  }
  const client = reads.http
  const forge =
    target.forge === 'github'
      ? makeGitHubForge({ owner: target.owner, repo: target.repo, secret, client, apiBase: target.apiBase })
      : makeGitLabForge({ project: target.project, secret, client, apiBase: target.apiBase })
  const { name } = ForgeSelection.off(target.forge)

  return {
    name,
    headRef: number => (target.forge === 'github' ? `refs/pull/${number}/head` : `refs/merge-requests/${number}/head`),
    read: number =>
      forge.pullRequestCommits(number).pipe(
        Effect.mapError(error =>
          error.reason === 'notFound'
            ? new PullRequestNotFound({
                number,
                message: `${name} has no pull request #${number} here, or the token cannot see it.`,
                hint: error.hint,
              })
            : failed(error),
        ),
      ),
    access: forge.gitAccess?.pipe(Effect.mapError(failed)),
  } satisfies PullRequestForge
})
