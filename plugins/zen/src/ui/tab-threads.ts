import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes } from '@notrecode/web-plugin/design'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { pageSlots } from '@notrecode/web-plugin/page-sources'
import { threadsList } from '@notrecode/threads/contracts'
import { threadsFacts } from '@notrecode/threads/facts'
import { projectsList } from '@notrecode/threads/projects'
import { Effect, Schema } from 'effect'
import { zenStyles } from './zen-styles.ts'
import { filterThreads, formatRelativeTime, groupThreads, mergeThreadFacts, projectLabel, type ZenThreadFact, ZenThreadItem } from './zen-state.ts'

const ZenProject = Schema.Struct({
  path: Schema.String,
  name: Schema.String,
  threads: Schema.Int,
  lastUsedAt: Schema.Int,
})

const ThreadStatusFilter = Schema.Literals(['all', 'working', 'waiting', 'settled'])
type ThreadStatusFilter = typeof ThreadStatusFilter.Type

const ThreadGroupBy = Schema.Literals(['state', 'project', 'none'])
type ThreadGroupBy = typeof ThreadGroupBy.Type

const ThreadSortBy = Schema.Literals(['needs-you', 'recent', 'name'])
type ThreadSortBy = typeof ThreadSortBy.Type

const statusFilters: ReadonlyArray<{ readonly value: ThreadStatusFilter; readonly label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'working', label: 'Working' },
  { value: 'waiting', label: 'Needs answer' },
  { value: 'settled', label: 'Settled' },
]

const ThreadsMenu = Schema.Literals(['none', 'project', 'status', 'sort'])
type ThreadsMenu = typeof ThreadsMenu.Type

const groupByOptions: ReadonlyArray<{ readonly value: ThreadGroupBy; readonly label: string }> = [
  { value: 'project', label: 'Project' },
  { value: 'state', label: 'State' },
  { value: 'none', label: 'None' },
]

const sortByOptions: ReadonlyArray<{ readonly value: ThreadSortBy; readonly label: string }> = [
  { value: 'recent', label: 'Recent' },
  { value: 'needs-you', label: 'Needs you first' },
  { value: 'name', label: 'Name' },
]

const ThreadsTabModel = Schema.Struct({
  projects: Schema.Array(ZenProject),
  threads: Schema.Array(ZenThreadItem),
  loading: Schema.Boolean,
  searchOpen: Schema.Boolean,
  menu: ThreadsMenu,
  groupBy: ThreadGroupBy,
  sortBy: ThreadSortBy,
  collapsedProjects: Schema.Array(Schema.String),
  query: Schema.String,
  selectedProject: Schema.String,
  statusFilter: ThreadStatusFilter,
})
type ThreadsTabModelValue = typeof ThreadsTabModel.Type
type ThreadItem = typeof ZenThreadItem.Type
interface ThreadSection {
  readonly key: string
  readonly title: string
  readonly items: ReadonlyArray<ThreadItem>
}

const ThreadsTabMessage = UiSchema.TaggedEnum({
  ProjectsLoaded: { projects: Schema.Array(ZenProject) },
  ThreadsLoaded: { threads: Schema.Array(ZenThreadItem) },
  SearchToggled: { open: Schema.Boolean },
  MenuOpened: { menu: ThreadsMenu },
  GroupByPicked: { groupBy: ThreadGroupBy },
  SortByPicked: { sortBy: ThreadSortBy },
  ProjectGroupToggled: { key: Schema.String },
  QuotaPressed: {},
  QueryTyped: { query: Schema.String },
  ProjectPicked: { project: Schema.String },
  StatusPicked: { status: ThreadStatusFilter },
  ThreadPressed: { threadId: Schema.String, title: Schema.String, project: Schema.String },
})

type ThreadsTabMessageValue = typeof ThreadsTabMessage.Type

const toThreadItem = (thread: { readonly id: string; readonly title: string; readonly project: string | null; readonly updatedAt: number }): ThreadItem => ({
  id: thread.id,
  title: thread.title,
  project: thread.project,
  updatedAt: thread.updatedAt,
  state: 'idle',
  waitingOn: '',
  activity: '',
  settled: false,
  unread: false,
  host: '',
})

class LoadProjects extends Command.Service<LoadProjects>()('zen-threads/LoadProjects', {
  args: {},
  success: ThreadsTabMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invoke(projectsList, { images: false }).pipe(
          Effect.map(({ projects }) =>
            ThreadsTabMessage.ProjectsLoaded({
              projects: projects.map(project => ({
                path: project.path,
                name: project.name,
                threads: project.threads,
                lastUsedAt: project.lastUsedAt,
              })),
            }),
          ),
          Effect.orElseSucceed(() => ThreadsTabMessage.ProjectsLoaded({ projects: [] })),
        )
    }),
  )
}

class LoadThreads extends Command.Service<LoadThreads>()('zen-threads/LoadThreads', {
  args: { project: Schema.String },
  success: ThreadsTabMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ project }: { readonly project: string }) =>
        client.invoke(threadsList, project === '' ? { roots: true, limit: 40 } : { project, roots: true, limit: 40 }).pipe(
          Effect.flatMap(({ threads }) => {
            const items = threads.map(toThreadItem)
            if (items.length === 0) return Effect.succeed(ThreadsTabMessage.ThreadsLoaded({ threads: [] }))
            return client.invoke(threadsFacts, { threads: items.map(item => item.id) }).pipe(
              Effect.map(({ facts }) => {
                const byThread: Record<string, typeof ZenThreadFact.Type> = {}
                for (const fact of facts) {
                  byThread[fact.thread] = {
                    state: fact.state,
                    waitingOn: fact.waitingOn,
                    activity: fact.activity,
                    settled: fact.settled,
                    unread: fact.unread,
                    host: fact.host,
                  }
                }
                return ThreadsTabMessage.ThreadsLoaded({ threads: mergeThreadFacts(items, byThread) })
              }),
              Effect.orElseSucceed(() => ThreadsTabMessage.ThreadsLoaded({ threads: items })),
            )
          }),
          Effect.orElseSucceed(() => ThreadsTabMessage.ThreadsLoaded({ threads: [] })),
        )
    }),
  )
}

const ThreadsTabDef = Html.component({
  name: 'ThreadsTab',
  model: ThreadsTabModel,
  message: ThreadsTabMessage,
  events: IslandEvents,
})

const threadMeta = (thread: ThreadItem): string => {
  const parts: Array<string> = [projectLabel(thread.project)]
  if (thread.state === 'waiting' && thread.waitingOn !== '') parts.push(thread.waitingOn)
  else if (thread.activity !== '') parts.push(thread.activity)
  return parts.join(' · ')
}

const showsStateDot = (thread: ThreadItem): boolean => thread.state === 'working' || thread.state === 'waiting' || thread.state === 'failed'

const threadNeedsYou = (thread: ThreadItem): boolean => thread.state === 'waiting' || thread.waitingOn !== ''

const needsYouRank = (thread: ThreadItem): number => {
  if (threadNeedsYou(thread)) return 0
  if (thread.state === 'working') return 1
  return 2
}

const sortThreads = (threads: ReadonlyArray<ThreadItem>, sortBy: ThreadSortBy): ReadonlyArray<ThreadItem> => {
  const list = [...threads]
  if (sortBy === 'recent') return list.toSorted((left, right) => right.updatedAt - left.updatedAt)
  if (sortBy === 'name') return list.toSorted((left, right) => left.title.localeCompare(right.title))
  return list.toSorted((left, right) => {
    const rank = needsYouRank(left) - needsYouRank(right)
    if (rank !== 0) return rank
    return right.updatedAt - left.updatedAt
  })
}

const projectSections = (threads: ReadonlyArray<ThreadItem>): ReadonlyArray<ThreadSection> => {
  const byProject = new Map<string, Array<ThreadItem>>()
  for (const thread of threads) {
    const key = thread.project ?? ''
    const existing = byProject.get(key)
    if (existing === undefined) byProject.set(key, [thread])
    else existing.push(thread)
  }
  return [...byProject.entries()]
    .map(([path, items]) => ({ key: `project-${path}`, title: projectLabel(path === '' ? null : path), items }))
    .toSorted((left, right) => left.title.localeCompare(right.title))
}

const ThreadsTabNoDeps = ThreadsTabDef.make({
  init: $ =>
    $.set({
      projects: [],
      threads: [],
      loading: true,
      searchOpen: false,
      menu: 'none',
      groupBy: 'project',
      sortBy: 'recent',
      collapsedProjects: [],
      query: '',
      selectedProject: '',
      statusFilter: 'all',
    }).run(LoadProjects.make(), LoadThreads.make({ project: '' })),
  update: {
    ProjectsLoaded: ($, { projects }) => $.evolve({ projects }),
    ThreadsLoaded: ($, { threads }) => $.evolve({ threads, loading: false }),
    SearchToggled: ($, { open }) => $.evolve({ searchOpen: open }),
    MenuOpened: ($, { menu }) => $.evolve({ menu }),
    GroupByPicked: ($, { groupBy }) => $.evolve({ groupBy }),
    SortByPicked: ($, { sortBy }) => $.evolve({ sortBy }),
    ProjectGroupToggled: ($, { key }) =>
      $.evolve({
        collapsedProjects: $.model.collapsedProjects.includes(key)
          ? $.model.collapsedProjects.filter(entry => entry !== key)
          : [...$.model.collapsedProjects, key],
      }),
    QuotaPressed: $ => $.emit(IslandEvents.Answered({ value: { _zen: 'selectTab', tab: 'zen.tab.usage' } })),
    QueryTyped: ($, { query }) => $.evolve({ query }),
    ProjectPicked: ($, { project }) => $.evolve({ selectedProject: project, menu: 'none', loading: true }).run(LoadThreads.make({ project })),
    StatusPicked: ($, { status }) => $.evolve({ statusFilter: status, menu: 'none' }),
    ThreadPressed: ($, { threadId, title, project }) => $.emit(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId, title, project } })),
  },
  view: (h, model: ThreadsTabModelValue) => {
    const glyph = (mask: string) => h.span.attr('aria-hidden', 'true').class(mask)

    const threadRow = (thread: ThreadItem) =>
      h.button
        .key(thread.id)
        .attr('type', 'button')
        .attr('data-zen-thread-row', thread.id)
        .class(zenStyles.row)
        .on('click', () => ThreadsTabMessage.ThreadPressed({ threadId: thread.id, title: thread.title, project: thread.project ?? '' }))
        .children(
          showsStateDot(thread) && h.span.attr('data-state', thread.state).class(zenStyles.stateDot).attr('aria-hidden', 'true'),
          h.span
            .class(zenStyles.rowBody)
            .children(
              h.span.class(zenStyles.rowTop).children(h.span.class(zenStyles.rowTitle).children(thread.title)),
              h.span.class(zenStyles.rowMeta).children(threadMeta(thread)),
            ),
          h.span
            .class(zenStyles.rowTrail)
            .children(
              h.span.class(zenStyles.rowTime).children(formatRelativeTime(thread.updatedAt)),
              thread.unread && h.span.class(zenStyles.unreadDot).attr('aria-hidden', 'true'),
            ),
        )

    const scopedThreads = model.selectedProject === '' ? model.threads : model.threads.filter(thread => (thread.project ?? '') === model.selectedProject)
    const visibleThreads = filterThreads(scopedThreads, { query: model.query, status: model.statusFilter })
    const sortedThreads = sortThreads(visibleThreads, model.sortBy)
    const groups = groupThreads(sortedThreads)
    const stateSections: ReadonlyArray<ThreadSection> = [
      { key: 'needs-answer', title: 'Needs answer', items: groups.needsAnswer },
      { key: 'working', title: 'Working', items: groups.working },
      { key: 'active', title: 'Active', items: groups.active },
      { key: 'settled', title: 'Settled', items: groups.settled },
    ]
    const pinnedReview = model.groupBy === 'project' ? sortedThreads.filter(threadNeedsYou) : []
    const nonPinned = model.groupBy === 'project' ? sortedThreads.filter(thread => !threadNeedsYou(thread)) : sortedThreads
    const sections: ReadonlyArray<ThreadSection> =
      model.groupBy === 'project'
        ? [...(pinnedReview.length > 0 ? [{ key: 'ready-review', title: 'Ready for your review', items: pinnedReview }] : []), ...projectSections(nonPinned)]
        : model.groupBy === 'none'
          ? [{ key: 'all', title: '', items: sortedThreads }]
          : stateSections

    const activeCount = visibleThreads.filter(thread => !thread.settled).length

    const quotaAvailable = pageSlots.ordered('zen.tabs', {}).some(entry => entry.id === 'zen.tab.usage')

    const header = h.header.class(zenStyles.tabHeader).children(
      h.span.class(zenStyles.brand).children(h.span.class(zenStyles.brandDot).attr('aria-hidden', 'true'), 'NOTREcode'),
      h.button
        .attr('type', 'button')
        .attr('id', 'zen-search-toggle')
        .attr('aria-label', 'Search threads')
        .attr('aria-pressed', model.searchOpen ? 'true' : 'false')
        .class(zenStyles.iconButton)
        .on('click', () => ThreadsTabMessage.SearchToggled({ open: !model.searchOpen }))
        .children(glyph(iconMasks.search)),
      h.button
        .attr('type', 'button')
        .attr('id', 'zen-sort-toggle')
        .attr('aria-label', 'Sort and group')
        .attr('aria-haspopup', 'dialog')
        .attr('aria-expanded', model.menu === 'sort' ? 'true' : 'false')
        .class(zenStyles.iconButton)
        .on('click', () => ThreadsTabMessage.MenuOpened({ menu: 'sort' }))
        .children(glyph(iconMasks.sliders)),
      ...(quotaAvailable
        ? [
            h.button
              .attr('type', 'button')
              .attr('id', 'zen-quota-btn')
              .attr('aria-label', 'Usage & quota')
              .class(zenStyles.iconButton)
              .on('click', () => ThreadsTabMessage.QuotaPressed())
              .children(glyph(iconMasks.gauge)),
          ]
        : []),
    )

    const searchBar = model.searchOpen
      ? h.div.class(zenStyles.searchBar).children(
          h.div.class(zenStyles.searchWrap).children(
            h.span.attr('aria-hidden', 'true').class(`${iconMasks.search} ${zenStyles.searchIcon}`),
            h.input
              .attr('id', 'zen-search')
              .attr('type', 'search')
              .attr('aria-label', 'Search threads')
              .attr('placeholder', 'Search threads…')
              .class(zenStyles.searchInput)
              .value(model.query)
              .on('input', ({ value }) => ThreadsTabMessage.QueryTyped({ query: value })),
          ),
        )
      : null

    const projectName = (path: string) => {
      const project = model.projects.find(entry => entry.path === path)
      if (project === undefined) return projectLabel(path)
      return project.name === '' ? projectLabel(project.path) : project.name
    }
    const statusName = statusFilters.find(entry => entry.value === model.statusFilter)?.label ?? 'All'
    const sortName = sortByOptions.find(entry => entry.value === model.sortBy)?.label ?? 'Recent'

    const menuChip = (options: { readonly menu: ThreadsMenu; readonly label: string; readonly active: boolean }) =>
      h.button
        .key(`menu-${options.menu}`)
        .attr('type', 'button')
        .attr('data-zen-menu', options.menu)
        .attr('aria-haspopup', 'dialog')
        .attr('aria-expanded', model.menu === options.menu ? 'true' : 'false')
        .attr('aria-pressed', options.active ? 'true' : 'false')
        .class(classes(zenStyles.chip, zenStyles.menuChip))
        .on('click', () => ThreadsTabMessage.MenuOpened({ menu: options.menu }))
        .children(
          h.span.attr('data-menu-label', '').children(options.label),
          h.span.attr('aria-hidden', 'true').class(classes(iconMasks.chevronDown, zenStyles.menuChevron)),
        )

    const filterBar = h.div
      .class(zenStyles.filterBar)
      .attr('role', 'group')
      .attr('aria-label', 'Filters')
      .children(
        menuChip({
          menu: 'project',
          label: model.selectedProject === '' ? 'All projects' : projectName(model.selectedProject),
          active: model.selectedProject !== '',
        }),
        menuChip({ menu: 'status', label: model.statusFilter === 'all' ? 'Any status' : statusName, active: model.statusFilter !== 'all' }),
        menuChip({ menu: 'sort', label: sortName, active: false }),
        h.span.class(zenStyles.filterCount).children(`${String(activeCount)} active`),
      )

    const sheetOption = (options: { readonly id: string; readonly label: string; readonly checked: boolean; readonly onPick: ThreadsTabMessageValue }) =>
      h.button
        .key(options.id)
        .attr('type', 'button')
        .attr('role', 'menuitemradio')
        .attr('data-zen-option', options.id)
        .attr('aria-checked', options.checked ? 'true' : 'false')
        .class(zenStyles.sheetOption)
        .on('click', () => options.onPick)
        .children(
          h.span.attr('data-option-label', '').children(options.label),
          h.span.attr('data-option-check', '').attr('aria-hidden', 'true').class(iconMasks.check),
        )

    const sheetGroup = (label: string, children: ReadonlyArray<ReturnType<typeof sheetOption>>) =>
      h.div
        .attr('role', 'group')
        .attr('aria-label', label)
        .children(h.p.class(zenStyles.sheetGroupLabel).attr('aria-hidden', 'true').children(label), ...children)

    const sheetContent = () => {
      if (model.menu === 'project')
        return {
          title: 'Project',
          children: [
            sheetOption({
              id: 'project:all',
              label: 'All projects',
              checked: model.selectedProject === '',
              onPick: ThreadsTabMessage.ProjectPicked({ project: '' }),
            }),
            ...model.projects.map(project =>
              sheetOption({
                id: `project:${project.path}`,
                label: projectName(project.path),
                checked: model.selectedProject === project.path,
                onPick: ThreadsTabMessage.ProjectPicked({ project: project.path }),
              }),
            ),
          ],
        }
      if (model.menu === 'status')
        return {
          title: 'Status',
          children: statusFilters.map(entry =>
            sheetOption({
              id: `status:${entry.value}`,
              label: entry.value === 'all' ? 'Any status' : entry.label,
              checked: model.statusFilter === entry.value,
              onPick: ThreadsTabMessage.StatusPicked({ status: entry.value }),
            }),
          ),
        }
      return {
        title: 'Sort and group',
        children: [
          sheetGroup(
            'Group by',
            groupByOptions.map(entry =>
              sheetOption({
                id: `group:${entry.value}`,
                label: entry.label,
                checked: model.groupBy === entry.value,
                onPick: ThreadsTabMessage.GroupByPicked({ groupBy: entry.value }),
              }),
            ),
          ),
          sheetGroup(
            'Sort',
            sortByOptions.map(entry =>
              sheetOption({
                id: `sort:${entry.value}`,
                label: entry.label,
                checked: model.sortBy === entry.value,
                onPick: ThreadsTabMessage.SortByPicked({ sortBy: entry.value }),
              }),
            ),
          ),
        ],
      }
    }

    const closeMenu = ThreadsTabMessage.MenuOpened({ menu: 'none' })
    const menuSheet =
      model.menu === 'none'
        ? []
        : (() => {
            const content = sheetContent()
            return [
              h.button
                .key('zen-sheet-backdrop')
                .attr('type', 'button')
                .attr('aria-label', 'Close')
                .attr('tabindex', '-1')
                .class(zenStyles.sheetBackdrop)
                .on('click', () => closeMenu),
              h.div
                .key('zen-sheet')
                .attr('id', 'zen-threads-sheet')
                .attr('role', 'dialog')
                .attr('aria-modal', 'true')
                .attr('aria-label', content.title)
                .class(zenStyles.sheet)
                .on('keydown', ({ key }) => (key === 'Escape' ? closeMenu : undefined))
                .children(
                  h.div.class(zenStyles.sheetHead).children(
                    h.h2.class(zenStyles.sheetTitle).children(content.title),
                    h.button
                      .attr('type', 'button')
                      .attr('id', 'zen-sheet-close')
                      .attr('aria-label', 'Close')
                      .class(zenStyles.iconButton)
                      .on('click', () => closeMenu)
                      .children(glyph(iconMasks.close)),
                  ),
                  h.div
                    .attr('role', 'menu')
                    .attr('aria-label', content.title)
                    .children(...content.children),
                ),
            ]
          })()

    const emptyOrLoading =
      model.loading && model.threads.length === 0
        ? h.p.class(zenStyles.loadingLine).children('Loading threads…')
        : visibleThreads.length === 0
          ? h.p.class(zenStyles.emptyNote).children(model.threads.length === 0 ? 'No threads yet.' : 'No threads match these filters.')
          : null

    const body = h.div.class(zenStyles.tabBody).children(
      emptyOrLoading,
      ...sections.flatMap(section => {
        if (section.items.length === 0) return []
        const isCollapsible = section.key.startsWith('project-')
        const collapsed = isCollapsible && model.collapsedProjects.includes(section.key)
        return [
          h.section
            .key(section.key)
            .class(zenStyles.section)
            .children(
              ...(section.title === ''
                ? []
                : isCollapsible
                  ? [
                      h.button
                        .attr('type', 'button')
                        .attr('data-zen-project-group', section.key)
                        .attr('aria-expanded', collapsed ? 'false' : 'true')
                        .class(zenStyles.ghostControl)
                        .on('click', () => ThreadsTabMessage.ProjectGroupToggled({ key: section.key }))
                        .children(
                          h.span.class(zenStyles.sectionTitle).children(section.title),
                          h.span.class(zenStyles.chipCount).children(String(section.items.length)),
                        ),
                    ]
                  : [h.h2.class(zenStyles.sectionTitle).children(section.title)]),
              ...(collapsed ? [] : [h.div.class(zenStyles.sectionList).children(...section.items.map(threadRow))]),
            ),
        ]
      }),
    )

    return h.div.class(zenStyles.tabsScreen).children(header, searchBar, filterBar, body, ...menuSheet)
  },
})

const component = ThreadsTabNoDeps.pipe(Component.provide([LoadProjects.layer, LoadThreads.layer], { local: true }))

export default { component, events: IslandEvents } satisfies IslandModule
