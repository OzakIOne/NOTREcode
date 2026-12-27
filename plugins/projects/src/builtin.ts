import { Schema } from 'effect'

/** What `plugins.builtin.projects.config` holds: no setting yet. */
const ProjectsConfig = Schema.Struct({})
type ProjectsConfig = typeof ProjectsConfig.Type

/**
 * The `projects` built-in entry, as data. On by default: nothing runs until `projects.summary` is called, and a boot
 * without the projects plugin still reads every source it would have joined.
 */
export const projectsBuiltin = {
  id: 'projects',
  description:
    "One bounded read of a project's work for the Projects page: its threads, waiting reviews, open pull requests and last revision with fetch age for up to 50 projects at once, each unavailable source named as Unknown with the next step.",
  enabledByDefault: true,
  config: ProjectsConfig,
  manifest: {
    tags: ['ui', 'vcs'] as const,
    area: 'general' as const,
    name: 'Projects',
    capabilities: { operations: ['projects.summary'] },
  },
  load: async (_config: ProjectsConfig) => {
    const { projectsPlugin } = await import('./plugin.ts')
    return [projectsPlugin()]
  },
}
