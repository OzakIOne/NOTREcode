import { issuesPage, issuesPlugin, issuesVersions } from '../issues.ts'
import { pluginObject } from '../plugin-object.ts'

export const PluginObject = pluginObject({
  plugins: [issuesPlugin(issuesVersions.first)],
  expose: ['issues.list', 'issues.add'],
  migrations: { issues: issuesVersions.first.migrations.map(step => step.id) },
  page: issuesPage,
})
