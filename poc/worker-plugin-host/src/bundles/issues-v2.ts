import { issuesPage, issuesPlugin, issuesVersions } from '../issues.ts'
import { pluginObject } from '../plugin-object.ts'

export const PluginObject = pluginObject({
  plugins: [issuesPlugin(issuesVersions.second)],
  expose: ['issues.list', 'issues.add'],
  migrations: { issues: issuesVersions.second.migrations.map(step => step.id) },
  page: issuesPage,
})
