import { Component } from '@effect/ui'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { ProjectThreadsIsland } from './thread-list.ts'

/**
 * A project page's Threads tab (`project.tabs`, `threads.project`): the same list as the sidebar, pinned to the folder
 * the slot passes in its `project` param. Its filters, sort and search stay its own and never write the shared list URL.
 */
export const ProjectThreadsNoDeps = ProjectThreadsIsland.make()

export const ProjectThreads = ProjectThreadsNoDeps.pipe(Component.provide([...ProjectThreadsIsland.layers], { local: true }))

export default { component: ProjectThreads, events: IslandEvents } satisfies IslandModule
