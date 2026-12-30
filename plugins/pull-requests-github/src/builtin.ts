import { PullRequestsGithubOptions } from './contracts.ts'

/**
 * The `pull-requests-github` built-in entry, as data. Off by default, like `workstream-github`: a person turns it on.
 * It reads pull requests only, so it needs the workspace plugin and no workstream. Its own switch is the only one that
 * turns it on: `workstream-github` does not.
 */
export const pullRequestsGithubBuiltin = {
  id: 'pull-requests-github',
  description: 'Reads GitHub pull requests through the official gh CLI: the code viewer’s pull request refs and the Pull requests page list.',
  enabledByDefault: false,
  config: PullRequestsGithubOptions,
  manifest: {
    tags: ['collaboration'] as const,
    area: 'general' as const,
    name: 'GitHub pull requests',
    requires: { plugins: ['workspace'] },
    capabilities: {
      operations: ['vcs.pullRequest.refs', 'vcs.pullRequest.list'],
      permissions: ['process', 'net'],
    },
  },
  load: async (config: PullRequestsGithubOptions) => {
    // Through the package name, not './plugin.ts': a core build leaves the package external, as for workstream-github.
    const { pullRequestsGithubPlugin } = await import('@notrecode/pull-requests-github')
    return [pullRequestsGithubPlugin(config)]
  },
}
