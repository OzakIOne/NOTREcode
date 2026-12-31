import { Schema } from 'effect'

/**
 * The `pr-cockpit-github` built-in entry, as data: connects PR Cockpit to GitHub on github.com through the signed-in gh
 * CLI. Off by default, because it reads GitHub on its own; turning it on needs PR Cockpit, which loads with it.
 */
export const prCockpitGithubBuiltin = {
  id: 'pr-cockpit-github',
  description: 'Connects PR Cockpit to GitHub: its pull requests, reviews and actions, through your signed-in gh CLI. Needs PR Cockpit.',
  enabledByDefault: false,
  config: Schema.Struct({}),
  manifest: {
    name: 'PR Cockpit for GitHub',
    tags: ['ui', 'vcs', 'integrations'] as const,
    area: 'general' as const,
    requires: { plugins: ['pr-cockpit'] },
    capabilities: {
      operations: ['prCockpit.forge.*'],
      permissions: ['process', 'net'] as const,
    },
  },
  load: async () => {
    // Through the package name, not './plugin.ts': a core build leaves the package external, as for workstream-github.
    const { prCockpitGitHubPlugin } = await import('@notrecode/pr-cockpit-github')
    return [prCockpitGitHubPlugin()]
  },
}
