import { makeGithubGh } from '@notrecode/host/github-cli'
import { definePlugin } from '@notrecode/kernel/plugin'
import { makeGit } from '@notrecode/workspace/git'
import { pullRequestLedger } from '@notrecode/workspace/pull-request-fetch'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { PullRequestsGithubOptions } from './contracts.ts'
import { pullRequestRefsContributions } from './pull-request-refs.ts'

/**
 * The GitHub pull requests plugin (plans/work/code-viewer.md slice 5): it answers `vcs.pullRequest.refs` and
 * `vcs.pullRequest.list` for GitHub remotes through `gh`, so the code viewer and the Pull requests page read without a token.
 * It needs no workstream: reading a pull request does not write to GitHub. Off by default, like every built-in that spends
 * a person's GitHub account on its own: a person turns it on.
 */
export const pullRequestsGithubPlugin = (options: PullRequestsGithubOptions = {}) =>
  definePlugin({
    id: 'pull-requests-github',
    version: '0.1.0',
    operations: [],
    setup: Effect.gen(function* () {
      const settings = yield* Schema.decodeUnknownEffect(PullRequestsGithubOptions)(options)
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path

      return [
        ...(yield* pullRequestRefsContributions({
          fs,
          path,
          git: yield* makeGit(),
          ledgerFile: yield* pullRequestLedger,
          gh: yield* makeGithubGh(),
          source: {
            ...(settings.command === undefined ? {} : { command: settings.command }),
            ...(settings.args === undefined ? {} : { args: settings.args }),
          },
        })),
      ]
    }),
  })
