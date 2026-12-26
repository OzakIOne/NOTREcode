import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { iconMasks, isMask } from '@notrecode/web-plugin/icons'
import { pageRegistry } from '@notrecode/web-plugin/page-registry'
import { pageSlots } from '@notrecode/web-plugin/page-sources'
import { registryVersions } from '@notrecode/web-plugin/slot-items'
import { PageTheme, modeLabels } from '@notrecode/web-plugin/theme'
import { Effect, Option, Schema, Stream } from 'effect'
import { zenStyles } from './zen-styles.ts'
import { formatRelativeTime, projectLabel, ZenProject } from './zen-state.ts'

const SearchScope = Schema.Literals(['all', 'threads', 'features', 'projects'])
type SearchScope = typeof SearchScope.Type

const ThemeMode = Schema.Literals(['system', 'light', 'dark'])
type ThemeMode = typeof ThemeMode.Type

const ProjectRead = Schema.Struct({
  path: Schema.String,
  name: Schema.String,
  threads: Schema.Int,
  lastUsedAt: Schema.Int,
})

const ProjectsAnswer = Schema.Struct({ projects: Schema.Array(ProjectRead) })
const decodeProjects = Schema.decodeUnknownOption(ProjectsAnswer)

const SearchThreadRead = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  project: Schema.NullOr(Schema.String),
})

const SearchHitRead = Schema.Struct({
  thread: SearchThreadRead,
  snippet: Schema.String,
  matches: Schema.Int,
})

const SearchAnswer = Schema.Struct({ hits: Schema.Array(SearchHitRead) })
const decodeSearch = Schema.decodeUnknownOption(SearchAnswer)

const SearchResult = Schema.Struct({
  threadId: Schema.String,
  title: Schema.String,
  project: Schema.NullOr(Schema.String),
  snippet: Schema.String,
  matches: Schema.Int,
})

const pinsStorageKey = 'notrecode.zen.pins'
const PinsJson = Schema.Array(Schema.String)
const decodePins = Schema.decodeUnknownOption(Schema.fromJsonString(PinsJson))

const readPins = (): ReadonlyArray<string> => {
  try {
    const raw = globalThis.localStorage?.getItem(pinsStorageKey) ?? ''
    const decoded = decodePins(raw)
    if (decoded._tag === 'None') return []
    return [...decoded.value]
  } catch {
    return []
  }
}

const writePins = (pins: ReadonlyArray<string>): void => {
  try {
    globalThis.localStorage?.setItem(pinsStorageKey, JSON.stringify(pins))
  } catch {
    return
  }
}

const togglePin = (pins: ReadonlyArray<string>, id: string): ReadonlyArray<string> => (pins.includes(id) ? pins.filter(entry => entry !== id) : [...pins, id])

const nextThemeMode = (mode: ThemeMode): ThemeMode => {
  if (mode === 'system') return 'light'
  if (mode === 'light') return 'dark'
  return 'system'
}

const normalizeQuery = (query: string): string => query.trim().slice(0, 200)

const themeIcon = (mode: ThemeMode): string => {
  if (mode === 'light') return iconMasks.sun
  if (mode === 'dark') return iconMasks.moon
  return iconMasks.monitor
}

type ZenCategory = 'Work' | 'Agents' | 'Code' | 'System' | 'People' | 'App'

const zenCategories: ReadonlyArray<ZenCategory> = ['Work', 'Agents', 'Code', 'System', 'People', 'App']

const categoryOfPanel = (category: string | undefined): ZenCategory => {
  if (category === 'work') return 'Work'
  if (category === 'agents') return 'Agents'
  if (category === 'code') return 'Code'
  if (category === 'system') return 'System'
  if (category === 'people') return 'People'
  return 'App'
}

const categoryOfTab = (entry: {
  readonly id: string
  readonly title?: string | undefined
  readonly plugin?: string | undefined
  readonly icon?: string | undefined
}): ZenCategory => {
  const text = [entry.id, entry.title ?? '', entry.plugin ?? '', entry.icon ?? ''].join(' ').toLowerCase()
  if (/\b(?:prs?|pull|reviews?|diffs?|code|git|vcs|branch|branches|commits?|repos?|terminals?)\b/u.test(text)) return 'Code'
  if (/\b(?:people|members?|persons?|participants?|invites?|profiles?|shares?|sharing|users?)\b/u.test(text)) return 'People'
  if (/\b(?:settings?|system|usage|storage|disk|updates?|health|config|hosts?|machines?)\b/u.test(text)) return 'System'
  if (/\b(?:projects?|work|tasks?|plans?|threads?|inbox|issues?|backlog)\b/u.test(text)) return 'Work'
  if (/\b(?:agents?|fleet|models?)\b/u.test(text)) return 'Agents'
  return 'App'
}

interface ZenFeature {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly icon: string | undefined
  readonly category: ZenCategory
  readonly keywords: string
  readonly source: 'tab' | 'panel'
}

const discoverFeatures = (): ReadonlyArray<ZenFeature> => {
  const tabFeatures: ReadonlyArray<ZenFeature> = pageSlots.ordered('zen.tabs', {}).map(entry => {
    const title = entry.title !== undefined && entry.title !== '' ? entry.title : entry.id
    return {
      id: entry.id,
      title,
      description: `Switch to the ${title} tab in Zen`,
      icon: entry.icon,
      category: categoryOfTab(entry),
      keywords: [entry.id, entry.plugin ?? '', title].join(' '),
      source: 'tab',
    }
  })
  const panelFeatures: ReadonlyArray<ZenFeature> = pageRegistry
    .of()
    .kinds()
    .map(kind => ({
      id: kind.id,
      title: kind.title,
      description: kind.description !== undefined && kind.description.trim() !== '' ? kind.description : `Open ${kind.title} in the Full workspace`,
      icon: kind.icon,
      category: categoryOfPanel(kind.category),
      keywords: [kind.id, kind.plugin, kind.keywords ?? ''].join(' '),
      source: 'panel',
    }))
  return [...tabFeatures, ...panelFeatures]
}

const iconClassFor = (icon: string | undefined, fallback: keyof typeof iconMasks): string => {
  if (icon === undefined || icon === '') return iconMasks[fallback]
  return isMask(icon) ? iconMasks[icon] : icon
}

const matchesFeature = (feature: ZenFeature, query: string): boolean => {
  if (query === '') return true
  const haystack = [feature.title, feature.description, feature.keywords, feature.id, feature.category].join(' ').toLowerCase()
  return query
    .split(/\s+/u)
    .filter(word => word !== '')
    .every(word => haystack.includes(word))
}

const matchesProject = (project: typeof ZenProject.Type, query: string): boolean => {
  if (query === '') return true
  const haystack = [project.name, project.path, projectLabel(project.path)].join(' ').toLowerCase()
  return query
    .split(/\s+/u)
    .filter(word => word !== '')
    .every(word => haystack.includes(word))
}

const scopeFilters: ReadonlyArray<{ readonly value: SearchScope; readonly label: string }> = [
  { value: 'all', label: 'Everything' },
  { value: 'threads', label: 'Threads' },
  { value: 'features', label: 'Features' },
  { value: 'projects', label: 'Projects' },
]

const SearchTabModel = Schema.Struct({
  query: Schema.String,
  scope: SearchScope,
  activeCategory: Schema.NullOr(Schema.String),
  projectFilter: Schema.NullOr(Schema.String),
  pins: Schema.Array(Schema.String),
  projects: Schema.Array(ZenProject),
  projectsLoaded: Schema.Boolean,
  hits: Schema.Array(SearchResult),
  searching: Schema.Boolean,
  themeMode: ThemeMode,
  registry: Schema.Int,
})

const SearchTabMessage = UiSchema.TaggedEnum({
  ProjectsLoaded: { projects: Schema.Array(ZenProject) },
  SearchLoaded: { query: Schema.String, hits: Schema.Array(SearchResult) },
  QueryTyped: { query: Schema.String },
  ScopePicked: { scope: SearchScope },
  CategoryPicked: { category: Schema.NullOr(Schema.String) },
  ProjectFilterPicked: { project: Schema.NullOr(Schema.String) },
  PinToggled: { id: Schema.String },
  RegistryChanged: { version: Schema.Int },
  ThemeCycled: {},
  TabSelected: { tab: Schema.String },
  ThreadOpened: { threadId: Schema.String, title: Schema.String, project: Schema.String },
  ProjectStarted: { project: Schema.String },
  NewThreadStarted: {},
  DraftStarted: { draft: Schema.String },
  FullOpened: {},
})

class LoadProjects extends Command.Service<LoadProjects>()('zen-search/LoadProjects', {
  args: {},
  success: SearchTabMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invokeById('projects.list', { images: false }, { readOnly: true }).pipe(
          Effect.map(raw =>
            Option.match(decodeProjects(raw), {
              onNone: () => SearchTabMessage.ProjectsLoaded({ projects: [] }),
              onSome: answer =>
                SearchTabMessage.ProjectsLoaded({
                  projects: answer.projects.map(project => ({
                    path: project.path,
                    name: project.name,
                    threads: project.threads,
                    lastUsedAt: project.lastUsedAt,
                  })),
                }),
            }),
          ),
          Effect.orElseSucceed(() => SearchTabMessage.ProjectsLoaded({ projects: [] })),
        )
    }),
  )
}

class LoadSearch extends Command.Service<LoadSearch>()('zen-search/LoadSearch', {
  args: { query: Schema.String },
  success: SearchTabMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ query }: { readonly query: string }) =>
        client.invokeById('threads.search', { query, limit: 15 }, { readOnly: true }).pipe(
          Effect.map(raw =>
            Option.match(decodeSearch(raw), {
              onNone: () => SearchTabMessage.SearchLoaded({ query, hits: [] }),
              onSome: answer =>
                SearchTabMessage.SearchLoaded({
                  query,
                  hits: answer.hits.map(hit => ({
                    threadId: hit.thread.id,
                    title: hit.thread.title,
                    project: hit.thread.project,
                    snippet: hit.snippet,
                    matches: hit.matches,
                  })),
                }),
            }),
          ),
          Effect.orElseSucceed(() => SearchTabMessage.SearchLoaded({ query, hits: [] })),
        )
    }),
  )
}

const SearchTabDef = Html.component({
  name: 'SearchTab',
  model: SearchTabModel,
  message: SearchTabMessage,
  events: IslandEvents,
})

const SearchTabNoDeps = SearchTabDef.make({
  init: $ =>
    $.set({
      query: '',
      scope: 'all',
      activeCategory: null,
      projectFilter: null,
      pins: readPins(),
      projects: [],
      projectsLoaded: false,
      hits: [],
      searching: false,
      themeMode: PageTheme.stored().mode,
      registry: 0,
    }).run(LoadProjects.make()),
  subscriptions: () => [Subscription.make('registry', registryVersions.pipe(Stream.map(version => SearchTabMessage.RegistryChanged({ version }))))],
  update: {
    ProjectsLoaded: ($, { projects }) => $.evolve({ projects: [...projects], projectsLoaded: true }),
    SearchLoaded: ($, { query, hits }) => {
      if (normalizeQuery($.model.query) !== query) return $
      return $.evolve({ hits: [...hits], searching: false })
    },
    QueryTyped: ($, { query }) => {
      const normalized = normalizeQuery(query)
      if (normalized === '') return $.evolve({ query, hits: [], searching: false })
      return $.evolve({ query, hits: [], searching: true }).run(LoadSearch.make({ query: normalized }))
    },
    ScopePicked: ($, { scope }) => $.evolve({ scope }),
    CategoryPicked: ($, { category }) => $.evolve({ activeCategory: category }),
    ProjectFilterPicked: ($, { project }) => $.evolve({ projectFilter: project }),
    PinToggled: ($, { id }) => {
      const pins = togglePin($.model.pins, id)
      writePins(pins)
      return $.evolve({ pins })
    },
    RegistryChanged: ($, { version }) => $.evolve({ registry: version }),
    ThemeCycled: $ => {
      const mode = nextThemeMode($.model.themeMode)
      return $.evolve({ themeMode: mode }).emit(IslandEvents.Answered({ value: { _zen: 'theme', mode } }))
    },
    TabSelected: ($, { tab }) => $.emit(IslandEvents.Answered({ value: { _zen: 'selectTab', tab } })),
    ThreadOpened: ($, { threadId, title, project }) => $.emit(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId, title, project } })),
    ProjectStarted: ($, { project }) => $.emit(IslandEvents.RunCommand({ command: 'page.thread.new', input: { project } })),
    NewThreadStarted: $ => $.emit(IslandEvents.RunCommand({ command: 'page.thread.new', input: {} })),
    DraftStarted: ($, { draft }) => $.emit(IslandEvents.RunCommand({ command: 'page.thread.new', input: { draft } })),
    FullOpened: $ => $.emit(IslandEvents.Answered({ value: { _zen: 'openFull' } })),
  },
  view: (h, model) => {
    const glyph = (mask: string) => h.span.attr('aria-hidden', 'true').class(mask)
    const features = discoverFeatures()
    const pinnedFeatures = model.pins.flatMap(id => {
      const feature = features.find(entry => entry.id === id)
      return feature === undefined ? [] : [feature]
    })
    const trimmedQuery = model.query.trim()
    const queryLower = trimmedQuery.toLowerCase()
    const liveSearch = trimmedQuery !== ''
    const showsThreads = model.scope === 'all' || model.scope === 'threads'
    const showsFeatures = model.scope === 'all' || model.scope === 'features'
    const showsProjects = model.scope === 'all' || model.scope === 'projects'

    const featureRow = (feature: ZenFeature, pinnedSection = false) => {
      const pinned = model.pins.includes(feature.id)
      return h.div
        .key(`${feature.source}:${feature.id}`)
        .attr(pinnedSection ? 'data-zen-pinned-feature' : 'data-zen-feature', feature.id)
        .attr('data-zen-feature-source', feature.source)
        .class(zenStyles.row)
        .children(
          h.button
            .key('open')
            .attr('type', 'button')
            .class(zenStyles.rowBody)
            .style({
              borderWidth: '0',
              backgroundColor: 'transparent',
              color: 'inherit',
              font: 'inherit',
              padding: '0',
              cursor: 'pointer',
            })
            .on('click', () => (feature.source === 'tab' ? SearchTabMessage.TabSelected({ tab: feature.id }) : SearchTabMessage.FullOpened()))
            .children(
              h.span
                .class(zenStyles.rowTop)
                .children(
                  h.span.attr('aria-hidden', 'true').class(iconClassFor(feature.icon, feature.source === 'tab' ? 'tab' : 'expand')),
                  h.span.class(zenStyles.rowTitle).children(feature.title),
                ),
              h.span.class(zenStyles.rowMeta).children(feature.description),
            ),
          h.button
            .key('pin')
            .attr('type', 'button')
            .attr(pinnedSection ? 'data-zen-unpin' : 'data-zen-pin', feature.id)
            .attr('data-zen-pinned', pinned ? 'true' : 'false')
            .attr('aria-pressed', pinned ? 'true' : 'false')
            .attr('aria-label', pinned ? `Unpin ${feature.title}` : `Pin ${feature.title}`)
            .class(zenStyles.iconButton)
            .on('click', () => SearchTabMessage.PinToggled({ id: feature.id }))
            .children(glyph(iconMasks.pin)),
        )
    }

    const threadHitRow = (hit: typeof SearchResult.Type) => {
      const title = hit.title === '' ? 'Untitled thread' : hit.title
      const projectText = hit.project === null ? '' : projectLabel(hit.project)
      const snippetText = hit.snippet.trim()
      const metaParts = [projectText, snippetText].filter(part => part !== '')
      const meta = metaParts.join(' · ')
      return h.button
        .key(hit.threadId)
        .attr('type', 'button')
        .attr('data-zen-search-thread', hit.threadId)
        .class(zenStyles.row)
        .on('click', () => SearchTabMessage.ThreadOpened({ threadId: hit.threadId, title: hit.title, project: hit.project ?? '' }))
        .children(
          h.span
            .class(zenStyles.rowBody)
            .children(
              h.span.class(zenStyles.rowTop).children(h.span.class(zenStyles.rowTitle).children(title)),
              meta !== '' && h.span.class(zenStyles.rowMeta).children(meta),
            ),
          hit.matches > 1 && h.span.class(zenStyles.badge).children(`${String(hit.matches)} matches`),
        )
    }

    const projectRow = (project: typeof ZenProject.Type) => {
      const name = project.name === '' ? projectLabel(project.path) : project.name
      const threadsText = `${String(project.threads)} ${project.threads === 1 ? 'thread' : 'threads'}`
      const meta = `${threadsText} · ${formatRelativeTime(project.lastUsedAt)}`
      return h.div
        .key(project.path)
        .attr('data-zen-search-project', project.path)
        .class(zenStyles.row)
        .children(
          h.button
            .attr('type', 'button')
            .class(zenStyles.rowBody)
            .style({ borderWidth: '0', backgroundColor: 'transparent', color: 'inherit', font: 'inherit', padding: '0', cursor: 'pointer' })
            .on('click', () => SearchTabMessage.ProjectStarted({ project: project.path }))
            .children(
              h.span.class(zenStyles.rowTop).children(glyph(iconMasks.folder), h.span.class(zenStyles.rowTitle).children(name)),
              h.span.class(zenStyles.rowMeta).children(meta),
            ),
          h.button
            .attr('type', 'button')
            .attr('data-zen-search-in-project', project.path)
            .class(zenStyles.ghostControl)
            .on('click', () => SearchTabMessage.ProjectFilterPicked({ project: project.path }))
            .children('Search in'),
        )
    }

    const scopeChip = (value: SearchScope, label: string) =>
      h.button
        .key(value)
        .attr('type', 'button')
        .attr('data-zen-search-scope', value)
        .attr('aria-pressed', model.scope === value ? 'true' : 'false')
        .class(zenStyles.chip)
        .on('click', () => SearchTabMessage.ScopePicked({ scope: value }))
        .children(label)

    const header = h.header.class(zenStyles.tabHeader).children(h.h1.class(zenStyles.tabHeading).children('Search'))

    const searchBar = h.div.class(zenStyles.searchBar).children(
      h.div.class(zenStyles.searchWrap).children(
        h.span.attr('aria-hidden', 'true').class(`${iconMasks.search} ${zenStyles.searchIcon}`),
        model.projectFilter !== null &&
          h.button
            .attr('type', 'button')
            .attr('data-zen-search-project-chip', model.projectFilter)
            .class(zenStyles.chip)
            .on('click', () => SearchTabMessage.ProjectFilterPicked({ project: null }))
            .children(`${projectLabel(model.projectFilter)} ×`),
        h.input
          .attr('id', 'zen-search-tab-input')
          .attr('type', 'search')
          .attr('aria-label', 'Search everything')
          .attr('placeholder', model.projectFilter === null ? 'Search everything...' : `Search in ${projectLabel(model.projectFilter)}...`)
          .class(zenStyles.searchInput)
          .value(model.query)
          .on('input', ({ value }) => SearchTabMessage.QueryTyped({ query: value })),
      ),
    )

    const categoryChip = (value: string | null, label: string) =>
      h.button
        .key(value ?? 'all')
        .attr('type', 'button')
        .attr('data-zen-category-jump', value ?? 'all')
        .attr('aria-pressed', model.activeCategory === value ? 'true' : 'false')
        .class(zenStyles.chip)
        .on('click', () => SearchTabMessage.CategoryPicked({ category: value }))
        .children(label)

    const scopeStrip = liveSearch
      ? h.div
          .class(zenStyles.filterStrip)
          .attr('role', 'group')
          .attr('aria-label', 'Search scope')
          .children(...scopeFilters.map(entry => scopeChip(entry.value, entry.label)))
      : h.div
          .class(zenStyles.filterStrip)
          .attr('role', 'group')
          .attr('aria-label', 'Categories')
          .children(
            categoryChip(null, 'All'),
            ...(pinnedFeatures.length > 0 ? [categoryChip('Pinned', 'Pinned')] : []),
            ...zenCategories.map(category => categoryChip(category, category)),
          )

    const pinnedSection =
      pinnedFeatures.length === 0
        ? []
        : [
            h.section
              .key('pinned')
              .attr('data-zen-pinned', '')
              .class(zenStyles.section)
              .children(
                h.h2.class(zenStyles.sectionTitle).children('Pinned'),
                h.div.class(zenStyles.sectionList).children(...pinnedFeatures.map(feature => featureRow(feature, true))),
              ),
          ]

    const visibleCategories =
      model.activeCategory === null
        ? zenCategories
        : model.activeCategory === 'Pinned'
          ? []
          : zenCategories.filter(category => category === model.activeCategory)

    const featureSections = visibleCategories.flatMap(category => {
      const items = features.filter(feature => feature.category === category)
      if (items.length === 0) return []
      return [
        h.section
          .key(`category-${category}`)
          .attr('data-zen-category', category)
          .class(zenStyles.section)
          .children(
            h.h2.class(zenStyles.sectionTitle).children(category),
            h.div.class(zenStyles.sectionList).children(...items.map(feature => featureRow(feature))),
          ),
      ]
    })

    const directoryProjectSections = () => {
      if (!showsProjects || model.scope !== 'projects') return []
      if (model.projects.length > 0) {
        return [
          h.section
            .key('directory-projects')
            .class(zenStyles.section)
            .children(h.h2.class(zenStyles.sectionTitle).children('Projects'), h.div.class(zenStyles.sectionList).children(...model.projects.map(projectRow))),
        ]
      }
      if (!model.projectsLoaded) return [h.p.key('projects-loading').class(zenStyles.loadingLine).children('Loading projects…')]
      return [h.p.key('projects-empty').class(zenStyles.emptyNote).children('No projects yet.')]
    }

    const quickActions = h.section
      .key('quick-actions')
      .class(zenStyles.section)
      .children(
        h.h2.class(zenStyles.sectionTitle).children('Quick actions'),
        h.div.class(zenStyles.sectionList).children(
          h.button
            .key('new-thread')
            .attr('type', 'button')
            .attr('data-zen-quick', 'new-thread')
            .class(zenStyles.row)
            .on('click', () => SearchTabMessage.NewThreadStarted())
            .children(glyph(iconMasks.plus), h.span.class(zenStyles.rowBody).children(h.span.class(zenStyles.rowTitle).children('New thread'))),
          h.button
            .key('switch-theme')
            .attr('type', 'button')
            .attr('data-zen-quick', 'switch-theme')
            .class(zenStyles.row)
            .on('click', () => SearchTabMessage.ThemeCycled())
            .children(
              glyph(themeIcon(model.themeMode)),
              h.span
                .class(zenStyles.rowBody)
                .children(
                  h.span.class(zenStyles.rowTitle).children('Switch theme'),
                  h.span.class(zenStyles.rowMeta).children(`Currently ${modeLabels[model.themeMode]}`),
                ),
            ),
          h.button
            .key('open-settings')
            .attr('type', 'button')
            .attr('data-zen-quick', 'open-settings')
            .class(zenStyles.row)
            .on('click', () => SearchTabMessage.TabSelected({ tab: 'zen.tab.settings' }))
            .children(glyph(iconMasks.settings), h.span.class(zenStyles.rowBody).children(h.span.class(zenStyles.rowTitle).children('Open settings'))),
          h.button
            .key('open-full')
            .attr('type', 'button')
            .attr('data-zen-quick', 'open-full')
            .class(zenStyles.row)
            .on('click', () => SearchTabMessage.FullOpened())
            .children(glyph(iconMasks.expand), h.span.class(zenStyles.rowBody).children(h.span.class(zenStyles.rowTitle).children('Open Full workspace'))),
        ),
      )

    const directorySections = [
      ...(showsFeatures && (model.activeCategory === null || model.activeCategory === 'Pinned') ? pinnedSection : []),
      ...(showsFeatures && model.activeCategory === null && featureSections.length === 0
        ? [h.p.key('features-empty').class(zenStyles.emptyNote).children('No features available yet.')]
        : []),
      ...(showsFeatures ? featureSections : []),
      ...directoryProjectSections(),
      quickActions,
    ]

    const featureMatches = showsFeatures && model.projectFilter === null ? features.filter(feature => matchesFeature(feature, queryLower)) : []
    const projectMatches = showsProjects && model.projectFilter === null ? model.projects.filter(project => matchesProject(project, queryLower)) : []
    const threadMatches = showsThreads
      ? model.projectFilter === null
        ? model.hits
        : model.hits.filter(hit => (hit.project ?? '') === model.projectFilter)
      : []
    const hasMatches = threadMatches.length > 0 || featureMatches.length > 0 || projectMatches.length > 0

    const searchThreadsSection =
      threadMatches.length === 0
        ? []
        : [
            h.section
              .key('search-threads')
              .attr('data-zen-search-section', 'threads')
              .class(zenStyles.section)
              .children(
                h.h2.class(zenStyles.sectionTitle).children('Threads'),
                h.div.class(zenStyles.sectionList).children(...threadMatches.map(threadHitRow)),
              ),
          ]

    const searchFeaturesSection =
      featureMatches.length === 0
        ? []
        : [
            h.section
              .key('search-features')
              .attr('data-zen-search-section', 'features')
              .class(zenStyles.section)
              .children(
                h.h2.class(zenStyles.sectionTitle).children('Features'),
                h.div.class(zenStyles.sectionList).children(...featureMatches.map(feature => featureRow(feature))),
              ),
          ]

    const searchProjectsSection =
      projectMatches.length === 0
        ? []
        : [
            h.section
              .key('search-projects')
              .attr('data-zen-search-section', 'projects')
              .class(zenStyles.section)
              .children(
                h.h2.class(zenStyles.sectionTitle).children('Projects'),
                h.div.class(zenStyles.sectionList).children(...projectMatches.map(projectRow)),
              ),
          ]

    const fallbackSection =
      hasMatches === false
        ? [
            h.section
              .key('search-fallback')
              .attr('data-zen-search-fallback', '')
              .class(zenStyles.section)
              .children(
                h.h2.class(zenStyles.sectionTitle).children(`Nothing matches "${trimmedQuery}" — Take it from here`),
                h.div.class(zenStyles.inlineChipRow).children(
                  h.button
                    .key('draft')
                    .attr('type', 'button')
                    .attr('data-zen-search-action', 'draft')
                    .class(zenStyles.actionPrimary)
                    .on('click', () => SearchTabMessage.DraftStarted({ draft: trimmedQuery }))
                    .children('Draft new thread'),
                  h.button
                    .key('ask-agent')
                    .attr('type', 'button')
                    .attr('data-zen-search-action', 'ask')
                    .class(zenStyles.actionSecondary)
                    .on('click', () => SearchTabMessage.DraftStarted({ draft: `Help me find or work on: ${trimmedQuery}` }))
                    .children('Ask the agent'),
                  h.button
                    .key('full')
                    .attr('type', 'button')
                    .attr('data-zen-search-action', 'full')
                    .class(zenStyles.ghostControl)
                    .on('click', () => SearchTabMessage.FullOpened())
                    .children('Open Full workspace'),
                ),
              ),
          ]
        : [
            h.button
              .key('ask-agent-live')
              .attr('type', 'button')
              .attr('data-zen-search-ask-agent', '')
              .class(zenStyles.row)
              .on('click', () => SearchTabMessage.DraftStarted({ draft: `Ask about "${trimmedQuery}"` }))
              .children(
                glyph(iconMasks.chat),
                h.span.class(zenStyles.rowBody).children(h.span.class(zenStyles.rowTitle).children(`Ask the agent about "${trimmedQuery}"`)),
              ),
          ]

    const liveSections = [
      ...(model.searching && hasMatches === false && showsThreads
        ? [h.p.key('searching-loading').class(zenStyles.loadingLine).children('Searching threads…')]
        : []),
      ...searchThreadsSection,
      ...searchFeaturesSection,
      ...searchProjectsSection,
      ...fallbackSection,
    ]

    const body = h.div.class(zenStyles.tabBody).children(...(liveSearch ? liveSections : directorySections))

    return h.div.attr('data-zen-registry', String(model.registry)).class(zenStyles.tabsScreen).children(header, searchBar, scopeStrip, body)
  },
})

const component = SearchTabNoDeps.pipe(Component.provide([LoadProjects.layer, LoadSearch.layer], { local: true }))

export default { component, events: IslandEvents } satisfies IslandModule
