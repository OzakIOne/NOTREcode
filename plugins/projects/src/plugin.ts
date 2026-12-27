import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { exposeTools, type ToolExposure } from '@notrecode/runtime-contracts/exposure'
import { contributeUi } from '@notrecode/runtime-contracts/ui'
import { Effect } from 'effect'
import { projectsSummary } from './contracts.ts'
import { readProjectsSummary } from './summary.ts'
import { projectsUi } from './ui-metadata.ts'

/** The one operation on every channel it is exposed on: generated `notre projects summary`, MCP, agent tool and palette. */
const projectsExposures: ReadonlyArray<ToolExposure> = [
  {
    _tag: 'Tool',
    operation: projectsSummary.id,
    title: 'Project summary',
    readOnly: true,
    cli: { path: ['projects', 'summary'] },
    render: {
      _tag: 'Text',
      lines: ['{part}: {rows|count} {rows|count|map:1=project,*=projects}', { each: 'rows', lines: ['{project}  {value._tag}'] }],
    },
  },
]

/**
 * `projects`: one bounded read of a project's work for the Projects page. The plugin keeps no state and starts no work;
 * its read calls the plugins that own each source as the caller, with one `Unknown` per unavailable source or failed
 * project.
 */
export const projectsPlugin = () =>
  definePlugin({
    id: 'projects',
    version: '0.1.0',
    operations: [projectsSummary],
    setup: Effect.sync(() => [
      contribute(projectsSummary).impl({ name: 'summary', run: readProjectsSummary }),
      whenLoaded(exposeTools({ name: 'projects', entries: projectsExposures })),
      contributeUi({ plugin: 'projects', entries: projectsUi }),
    ]),
  })
